"""Assistant: pinned and renamed chats, assistant projects and files.

- `conv.conversations` gains `pinned` and `project_id`. Renaming changes the existing `title`.
- `conv.projects`: a person's own groups of chats with a description, instructions for every answer in the project
  and, optionally, a linked Work Hub project. The link is only a pointer: every answer re-checks that the person may
  still see that Work Hub project.
- `conv.files`: text the assistant may read, from a file a person attached to a message or added to one of their
  projects. Only the extracted text is kept, never the uploaded bytes. A file belongs to a project or to a message,
  never both; one that was uploaded but never sent has neither and is removed by the retention job after a day.

Like chats, all three tables are private to their owner (owner_scope RLS, FORCE). Not even the company owner can read
another person's projects or files. They are the person's own data, so the application may delete them.

Revision ID: 0024
Revises: 0023
"""

import os

from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
        CREATE TABLE conv.projects (
            id uuid PRIMARY KEY,
            company_id uuid NOT NULL REFERENCES core.companies(id),
            user_id uuid NOT NULL REFERENCES core.users(id),
            name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60 AND name = btrim(name)),
            description text NOT NULL DEFAULT '' CHECK (length(description) <= 160),
            instructions text NOT NULL DEFAULT '' CHECK (length(instructions) <= 2000),
            hub_project_id uuid REFERENCES core.projects(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX projects_owner_name_key ON conv.projects (company_id, user_id, lower(name));

        ALTER TABLE conv.conversations
            ADD COLUMN pinned boolean NOT NULL DEFAULT false,
            ADD COLUMN project_id uuid REFERENCES conv.projects(id) ON DELETE SET NULL;
        CREATE INDEX conversations_project_idx ON conv.conversations (project_id) WHERE project_id IS NOT NULL;

        CREATE TABLE conv.files (
            id uuid PRIMARY KEY,
            company_id uuid NOT NULL REFERENCES core.companies(id),
            user_id uuid NOT NULL REFERENCES core.users(id),
            project_id uuid REFERENCES conv.projects(id) ON DELETE CASCADE,
            message_id uuid REFERENCES conv.messages(id) ON DELETE CASCADE,
            name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
            kind text NOT NULL CHECK (kind IN ('text', 'markdown', 'csv', 'pdf', 'docx')),
            size_bytes integer NOT NULL CHECK (size_bytes >= 0),
            content text NOT NULL CHECK (length(content) <= 1048576),
            created_at timestamptz NOT NULL DEFAULT now(),
            CHECK (project_id IS NULL OR message_id IS NULL)
        );
        CREATE INDEX files_project_idx ON conv.files (project_id, created_at) WHERE project_id IS NOT NULL;
        CREATE INDEX files_message_idx ON conv.files (message_id) WHERE message_id IS NOT NULL;
        CREATE INDEX files_unsent_idx ON conv.files (created_at) WHERE project_id IS NULL AND message_id IS NULL;
    """)
    for table in ("projects", "files"):
        op.execute(f"ALTER TABLE conv.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE conv.{table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY owner_scope ON conv.{table} "
            f"USING (company_id = core.current_company_id() "
            f"AND (user_id = core.current_user_id() OR core.retention_job())) "
            f"WITH CHECK (company_id = core.current_company_id() AND user_id = core.current_user_id())"
        )
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON conv.{table} TO {RUNTIME_ROLE}")


def downgrade() -> None:
    op.execute("""
        DROP TABLE conv.files;
        ALTER TABLE conv.conversations DROP COLUMN project_id, DROP COLUMN pinned;
        DROP TABLE conv.projects;
    """)
