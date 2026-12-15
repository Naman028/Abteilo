"""Messages: chats between people, team channels, files shared in them, and a personal encrypted vault.

- `core.chats`: a direct chat between two people (`dm`, one per pair, keyed by `dm_key`), a group chat (`group`), or a
  channel (`channel`): a department's General channel, or a Work Hub project's channel. Who may read a channel follows
  the department membership or the project's visibility (checked in queries); dm and group members are listed in
  `core.chat_members`.
- `core.chat_reads`: how far each person has read a chat, for the unread counts.
- `core.chat_messages`, `core.chat_files`: what was said and shared. Never deleted (DATA-01).
- `core.vault_keys`, `core.vault_items`: the vault. Files are encrypted in the browser (AES-GCM, key derived from a
  passphrase the server never sees); the server stores ciphertext, the IV and a check value only. A vault file is
  removed by wiping its ciphertext and marking it deleted, so it cannot be recovered, without a runtime DELETE.

Revision ID: 0027
Revises: 0026
"""

import os

from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")
TABLES = ("chats", "chat_members", "chat_reads", "chat_messages", "chat_files", "vault_keys", "vault_items")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE core.chats (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        kind text NOT NULL CHECK (kind IN ('dm', 'group', 'channel')),
        name text CHECK (name IS NULL OR length(btrim(name)) BETWEEN 1 AND 80),
        department_id uuid,
        project_id uuid,
        dm_key text,
        created_by uuid REFERENCES core.users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        last_message_at timestamptz,
        FOREIGN KEY (company_id, department_id) REFERENCES core.departments(company_id, id),
        FOREIGN KEY (company_id, project_id) REFERENCES core.projects(company_id, id),
        CHECK ((kind = 'dm') = (dm_key IS NOT NULL)),
        CHECK ((kind = 'channel') = (department_id IS NOT NULL)),
        CHECK (project_id IS NULL OR kind = 'channel')
    );
    CREATE UNIQUE INDEX chats_dm_key ON core.chats (company_id, dm_key) WHERE kind = 'dm';
    CREATE UNIQUE INDEX chats_department_channel_key ON core.chats (company_id, department_id)
        WHERE kind = 'channel' AND project_id IS NULL;
    CREATE UNIQUE INDEX chats_project_channel_key ON core.chats (company_id, project_id) WHERE project_id IS NOT NULL;

    CREATE TABLE core.chat_members (
        company_id uuid NOT NULL REFERENCES core.companies(id),
        chat_id uuid NOT NULL REFERENCES core.chats(id),
        user_id uuid NOT NULL,
        joined_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (chat_id, user_id),
        FOREIGN KEY (company_id, user_id) REFERENCES core.memberships(company_id, user_id)
    );
    CREATE INDEX chat_members_user_idx ON core.chat_members (user_id);

    CREATE TABLE core.chat_reads (
        company_id uuid NOT NULL REFERENCES core.companies(id),
        chat_id uuid NOT NULL REFERENCES core.chats(id),
        user_id uuid NOT NULL REFERENCES core.users(id),
        last_read_at timestamptz NOT NULL,
        PRIMARY KEY (chat_id, user_id)
    );

    CREATE TABLE core.chat_messages (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        chat_id uuid NOT NULL REFERENCES core.chats(id),
        author_id uuid NOT NULL REFERENCES core.users(id),
        body text NOT NULL CHECK (length(body) <= 4000),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX chat_messages_chat_idx ON core.chat_messages (chat_id, created_at);

    CREATE TABLE core.chat_files (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        chat_id uuid NOT NULL REFERENCES core.chats(id),
        message_id uuid NOT NULL REFERENCES core.chat_messages(id),
        name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        media_type text NOT NULL CHECK (length(media_type) <= 120),
        size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 10485760),
        data bytea NOT NULL CHECK (length(data) = size_bytes),
        created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX chat_files_chat_idx ON core.chat_files (chat_id);

    CREATE TABLE core.vault_keys (
        company_id uuid NOT NULL REFERENCES core.companies(id),
        user_id uuid NOT NULL REFERENCES core.users(id),
        salt bytea NOT NULL CHECK (length(salt) = 16),
        check_iv bytea NOT NULL CHECK (length(check_iv) = 12),
        check_data bytea NOT NULL CHECK (length(check_data) BETWEEN 16 AND 64),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, user_id)
    );

    CREATE TABLE core.vault_items (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        owner_id uuid NOT NULL REFERENCES core.users(id),
        name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        label text NOT NULL CHECK (label IN ('Confidential', 'Restricted', 'Personal data', 'Contract')),
        media_type text NOT NULL CHECK (length(media_type) <= 120),
        size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 10485760),
        iv bytea NOT NULL CHECK (length(iv) = 12),
        ciphertext bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        CHECK (deleted_at IS NULL OR length(ciphertext) = 0)
    );
    CREATE INDEX vault_items_owner_idx ON core.vault_items (owner_id) WHERE deleted_at IS NULL;
    """)
    for table in TABLES:
        op.execute(f"ALTER TABLE core.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE core.{table} FORCE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY tenant_scope ON core.{table} USING (company_id = core.current_company_id())"
                   f" WITH CHECK (company_id = core.current_company_id())")
    # A vault belongs to one person: not even an administrator's session reads another person's ciphertext.
    for table, column in (("vault_keys", "user_id"), ("vault_items", "owner_id")):
        op.execute(f"CREATE POLICY owner_only ON core.{table} AS RESTRICTIVE"
                   f" USING ({column} = NULLIF(current_setting('app.user_id', true), '')::uuid)"
                   f" WITH CHECK ({column} = NULLIF(current_setting('app.user_id', true), '')::uuid)")
    op.execute(f"GRANT SELECT, INSERT ON {', '.join('core.' + t for t in TABLES)} TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (last_message_at, name) ON core.chats TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (last_read_at) ON core.chat_reads TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (ciphertext, deleted_at) ON core.vault_items TO {RUNTIME_ROLE}")


def downgrade() -> None:
    bind = op.get_bind()
    # Messages, shared files and vault files are people's data: refuse instead of dropping them.
    for table in ("chat_messages", "vault_items"):
        # FORCE RLS binds the owner too (and owner-only rows need the person's context): lift it to count. A refusal
        # rolls the downgrade back, FORCE included.
        bind.exec_driver_sql(f"ALTER TABLE core.{table} NO FORCE ROW LEVEL SECURITY")
        if bind.exec_driver_sql(f"SELECT count(*) FROM core.{table}").scalar():
            raise RuntimeError(f"Downgrade of 0027 stopped: core.{table} has rows. Export them first.")
    op.execute("DROP TABLE core.vault_items, core.vault_keys, core.chat_files, core.chat_messages, core.chat_reads,"
               " core.chat_members, core.chats")
