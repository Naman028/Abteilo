"""First sign-in with a temporary password, and the company's mail domains.

- `core.users.temporary_password_until`: the password was made by Abteilo for an administrator to hand over. It works
  once, until this time. `temporary_password_used_at` records that one use, so a second sign-in with it is refused.
- `core.users.setup_pending`: the person has not finished the first sign-in (own password and two-step verification).
  Every sign-in asks for the two-step setup until it is done, whatever the company setting.
- `core.mfa_challenges.purpose` adds `first`: the step after a correct temporary password, where the person chooses
  their own password.
- `core.company_mail_domains`: the domains people sign in with, each proved with a DNS TXT record. A domain is removed
  by status, never deleted (DATA-01).

Revision ID: 0026
Revises: 0025
"""

import os

from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
        ALTER TABLE core.users
            ADD COLUMN temporary_password_until timestamptz,
            ADD COLUMN temporary_password_used_at timestamptz,
            ADD COLUMN setup_pending boolean NOT NULL DEFAULT false,
            ADD CONSTRAINT users_temporary_used_check
                CHECK (temporary_password_used_at IS NULL OR temporary_password_until IS NOT NULL)
    """)
    op.execute("""
        ALTER TABLE core.mfa_challenges
            DROP CONSTRAINT mfa_challenges_purpose_check,
            ADD CONSTRAINT mfa_challenges_purpose_check CHECK (purpose IN ('verify', 'setup', 'first'))
    """)
    op.execute("""
        CREATE TABLE core.company_mail_domains (
            id uuid PRIMARY KEY,
            company_id uuid NOT NULL REFERENCES core.companies(id),
            domain text NOT NULL CHECK (domain = lower(domain) AND domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\\.[a-z]{2,}$'
                                        AND length(domain) <= 253),
            provider text NOT NULL CHECK (provider IN ('Microsoft 365', 'Google Workspace', 'Another mail server')),
            status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'removed')),
            verify_token text NOT NULL CHECK (verify_token ~ '^abteilo-verify=[0-9a-f]{24}$'),
            created_by uuid NOT NULL REFERENCES core.users(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            verified_at timestamptz,
            removed_at timestamptz,
            CHECK ((status = 'verified') = (verified_at IS NOT NULL) OR status = 'removed'),
            CHECK ((status = 'removed') = (removed_at IS NOT NULL))
        )
    """)
    op.execute("CREATE UNIQUE INDEX company_mail_domains_live_key ON core.company_mail_domains (company_id, domain)"
               " WHERE status <> 'removed'")
    op.execute("ALTER TABLE core.company_mail_domains ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE core.company_mail_domains FORCE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY tenant_scope ON core.company_mail_domains USING (company_id = core.current_company_id())"
               " WITH CHECK (company_id = core.current_company_id())")
    op.execute(f"GRANT SELECT, INSERT ON core.company_mail_domains TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (status, verified_at, removed_at) ON core.company_mail_domains TO {RUNTIME_ROLE}")


def downgrade() -> None:
    bind = op.get_bind()
    # Dropping the columns would turn a temporary password into a permanent one, or skip someone's two-step setup.
    if bind.exec_driver_sql("SELECT count(*) FROM core.users WHERE temporary_password_until IS NOT NULL"
                            " OR setup_pending").scalar():
        raise RuntimeError("Downgrade of 0026 stopped: people still have temporary passwords or an unfinished first"
                           " sign-in. Let them finish, or give them a normal password first.")
    # FORCE RLS binds the owner too: lift it to count (a refusal rolls this back).
    bind.exec_driver_sql("ALTER TABLE core.company_mail_domains NO FORCE ROW LEVEL SECURITY")
    if bind.exec_driver_sql("SELECT count(*) FROM core.company_mail_domains WHERE status <> 'removed'").scalar():
        raise RuntimeError("Downgrade of 0026 stopped: companies have mail domains. Remove them first.")
    # Open first-sign-in steps are minutes-long tokens, not business data.
    op.execute("DELETE FROM core.mfa_challenges WHERE purpose = 'first'")
    op.execute("DROP TABLE core.company_mail_domains")
    op.execute("""
        ALTER TABLE core.mfa_challenges
            DROP CONSTRAINT mfa_challenges_purpose_check,
            ADD CONSTRAINT mfa_challenges_purpose_check CHECK (purpose IN ('verify', 'setup'))
    """)
    op.execute("""
        ALTER TABLE core.users
            DROP CONSTRAINT users_temporary_used_check,
            DROP COLUMN setup_pending,
            DROP COLUMN temporary_password_used_at,
            DROP COLUMN temporary_password_until
    """)
