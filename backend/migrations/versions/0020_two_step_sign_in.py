"""Two-step sign-in (MFA) for password accounts: an authenticator-app code after the password.

- `core.user_mfa`: one authenticator secret per person (RFC 6238, 32 base32 characters), confirmed once a code
  from the app matched; `last_step` refuses a code that was already used (replay).
- `core.mfa_recovery_codes`: ten one-time codes per person, stored as SHA-256 hashes, each usable once.
- `core.mfa_challenges`: the short-lived step between a correct password and the code (5 minutes, 5 attempts,
  used once), so the second step never receives the password again.
- `company_settings.require_mfa`: the owner can require two-step sign-in for every member.

People and their secrets are not tenant data (a person can belong to several companies), like sessions and the
sign-in throttle. No existing data changes.

Revision ID: 0020
Revises: 0019
"""

import os

from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.company_settings ADD COLUMN require_mfa boolean NOT NULL DEFAULT false;

    CREATE TABLE core.user_mfa (
        user_id uuid PRIMARY KEY REFERENCES core.users(id),
        secret text NOT NULL CHECK (secret ~ '^[A-Z2-7]{32}$'),
        confirmed_at timestamptz,
        last_step bigint NOT NULL DEFAULT 0 CHECK (last_step >= 0),
        created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE core.mfa_recovery_codes (
        user_id uuid NOT NULL REFERENCES core.users(id),
        code_hash bytea NOT NULL CHECK (length(code_hash) = 32),
        used_at timestamptz,
        PRIMARY KEY (user_id, code_hash)
    );
    CREATE TABLE core.mfa_challenges (
        token_hash bytea PRIMARY KEY CHECK (length(token_hash) = 32),
        user_id uuid NOT NULL REFERENCES core.users(id),
        company_id uuid NOT NULL REFERENCES core.companies(id),
        purpose text NOT NULL CHECK (purpose IN ('verify', 'setup')),
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
        expires_at timestamptz NOT NULL,
        used_at timestamptz
    );
    """)
    # shortcut: authenticator secrets are stored as text, protected by grants, RLS-free like sessions, and the
    # encrypted backups; encrypting them with a key manager is part of the open field-encryption decision (F1).
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON core.user_mfa, core.mfa_recovery_codes, core.mfa_challenges"
               f" TO {RUNTIME_ROLE}")


def downgrade() -> None:
    # Dropping the tables would silently switch off people's second factor: stop instead.
    if op.get_bind().exec_driver_sql("SELECT count(*) FROM core.user_mfa WHERE confirmed_at IS NOT NULL").scalar():
        raise RuntimeError("Downgrade of 0020 stopped: people use two-step sign-in. Reset it for them first.")
    op.execute("DROP TABLE core.mfa_challenges, core.mfa_recovery_codes, core.user_mfa")
    op.execute("ALTER TABLE core.company_settings DROP COLUMN require_mfa")
