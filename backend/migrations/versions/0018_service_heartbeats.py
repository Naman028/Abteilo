"""Service heartbeats: each long-running service (today the background worker) records when it last ran, so the
owner console and the metrics endpoint can say when it has stopped. Installation-wide, no tenant data.

Revision ID: 0018
Revises: 0017
"""

import os

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE core.service_heartbeats (
        service text PRIMARY KEY CHECK (service IN ('worker')),
        last_seen_at timestamptz NOT NULL
    )""")
    # The worker runs as the runtime role; the CHECK keeps the table to known services.
    op.execute(f"GRANT SELECT, INSERT, UPDATE ON core.service_heartbeats TO {RUNTIME_ROLE}")


def downgrade() -> None:
    op.execute("DROP TABLE core.service_heartbeats")
