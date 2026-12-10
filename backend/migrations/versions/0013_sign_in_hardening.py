"""Sign-in hardening: throttling without account lockout, and idle session expiry.

- `core.login_failures.client_hash`: SHA-256 of the client address. Failures are counted per email *and*
  client, so someone guessing from one address can no longer lock the real person out everywhere, and nobody
  else behind the same address is affected. Existing rows keep NULL (client unknown) and expire within the
  throttle window.
- `core.sessions.last_seen_at`: a session unused for the idle period stops working before its absolute
  expiry. Existing sessions start counting from this migration.

Revision ID: 0013
Revises: 0012
"""

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE core.login_failures ADD COLUMN client_hash bytea CHECK (length(client_hash) = 32)")
    op.execute("CREATE INDEX login_failures_client_idx ON core.login_failures (client_hash, occurred_at)")
    op.execute("ALTER TABLE core.sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now()")


def downgrade() -> None:
    op.execute("ALTER TABLE core.sessions DROP COLUMN last_seen_at")
    op.execute("DROP INDEX core.login_failures_client_idx")
    op.execute("ALTER TABLE core.login_failures DROP COLUMN client_hash")
