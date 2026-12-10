"""Backup control from the owner console: automatic or manual daily backups, "Back up now", and backup status.

- `company_settings.backup_mode`: `automatic` (default) or `manual`. Backups cover the whole installation, so the
  runner takes the daily backup when any company is on `automatic`: one company choosing manual never removes
  another's protection. A backup before a schema migration is taken whatever the setting.
- `core.backup_requests`: the owner's "Back up now", one open request per company (tenant-scoped). The backup
  runner (scripts/backup.sh watch, a role that bypasses RLS) claims and completes them.
- `core.backup_runs`: what the runner did (installation-wide, no tenant data: time, trigger, outcome, file name,
  size, when it was restore-verified). Read-only for the application.
- `core.backup_runner`: the runner's heartbeat, so the console can say when no runner is running.

No existing data changes.

Revision ID: 0017
Revises: 0016
"""

import os

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.company_settings
        ADD COLUMN backup_mode text NOT NULL DEFAULT 'automatic' CHECK (backup_mode IN ('automatic', 'manual'));

    CREATE TABLE core.backup_requests (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        requested_by uuid NOT NULL,
        requested_at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
        finished_at timestamptz,
        FOREIGN KEY (company_id, requested_by) REFERENCES core.memberships(company_id, user_id),
        CHECK ((status IN ('done', 'failed')) = (finished_at IS NOT NULL))
    );
    CREATE UNIQUE INDEX backup_requests_one_open ON core.backup_requests (company_id) WHERE status IN ('pending', 'running');

    CREATE TABLE core.backup_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        started_at timestamptz NOT NULL,
        finished_at timestamptz NOT NULL DEFAULT now(),
        trigger text NOT NULL CHECK (trigger IN ('automatic', 'manual', 'pre_migration')),
        status text NOT NULL CHECK (status IN ('ok', 'failed')),
        file_name text CHECK (length(file_name) <= 200),
        size_bytes bigint CHECK (size_bytes >= 0),
        verified_at timestamptz
    );
    CREATE INDEX backup_runs_time_idx ON core.backup_runs (finished_at DESC);

    CREATE TABLE core.backup_runner (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        last_seen_at timestamptz NOT NULL
    );
    """)
    op.execute("ALTER TABLE core.backup_requests ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE core.backup_requests FORCE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY tenant_scope ON core.backup_requests USING (company_id = core.current_company_id())"
               " WITH CHECK (company_id = core.current_company_id())")
    op.execute(f"GRANT SELECT, INSERT ON core.backup_requests TO {RUNTIME_ROLE}")
    # The application only reads what the runner did; it can never fake a backup.
    op.execute(f"GRANT SELECT ON core.backup_runs, core.backup_runner TO {RUNTIME_ROLE}")


def downgrade() -> None:
    op.execute("DROP TABLE core.backup_runner, core.backup_runs, core.backup_requests")
    op.execute("ALTER TABLE core.company_settings DROP COLUMN backup_mode")
