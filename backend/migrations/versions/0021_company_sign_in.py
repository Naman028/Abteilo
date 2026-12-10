"""Company sign-in (OpenID Connect, e.g. Microsoft Entra ID).

- `core.user_identities`: which person a company account is (issuer + the provider's stable subject id). The
  first company sign-in links an existing, active Abteilo member by their e-mail; later sign-ins use the subject
  id, so a renamed e-mail address cannot take over another person. Nobody is created by signing in.
- `core.oidc_logins`: a sign-in in progress (state, nonce and PKCE verifier), 10 minutes, used once.

People are not tenant data (one person can belong to several companies). No existing data changes.

Revision ID: 0021
Revises: 0020
"""

import os

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE core.user_identities (
        issuer text NOT NULL CHECK (length(issuer) BETWEEN 8 AND 300),
        subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
        user_id uuid NOT NULL REFERENCES core.users(id),
        linked_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (issuer, subject)
    );
    CREATE INDEX user_identities_user_idx ON core.user_identities (user_id);
    CREATE TABLE core.oidc_logins (
        state_hash bytea PRIMARY KEY CHECK (length(state_hash) = 32),
        nonce text NOT NULL CHECK (length(nonce) BETWEEN 20 AND 100),
        code_verifier text NOT NULL CHECK (length(code_verifier) BETWEEN 43 AND 128),
        expires_at timestamptz NOT NULL
    );
    """)
    op.execute(f"GRANT SELECT, INSERT, DELETE ON core.user_identities, core.oidc_logins TO {RUNTIME_ROLE}")


def downgrade() -> None:
    # Links can be re-made by the next company sign-in (they follow from verified e-mail), so dropping loses no data.
    op.execute("DROP TABLE core.oidc_logins, core.user_identities")
