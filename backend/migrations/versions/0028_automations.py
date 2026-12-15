"""Workflow editor: automations a person builds on the canvas, their saved versions, their runs, and custom nodes.

They belong to the person who made them (a restrictive row policy on ``app.user_id``), because their Code and custom
nodes run in that person's browser: nobody else can open or run someone's code. Removal is by ``deleted_at``
(DATA-01); versions and runs stay as history.

Revision ID: 0028
Revises: 0027
"""

import os

from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")
TABLES = ("automations", "automation_versions", "automation_runs", "automation_nodes")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE core.automations (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        owner_id uuid NOT NULL REFERENCES core.users(id),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
        active boolean NOT NULL DEFAULT false,
        graph jsonb NOT NULL CHECK (jsonb_typeof(graph) = 'object' AND octet_length(graph::text) <= 262144),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
    );
    CREATE INDEX automations_owner_idx ON core.automations (owner_id) WHERE deleted_at IS NULL;

    CREATE TABLE core.automation_versions (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        automation_id uuid NOT NULL REFERENCES core.automations(id),
        owner_id uuid NOT NULL REFERENCES core.users(id),
        name text NOT NULL,
        graph jsonb NOT NULL CHECK (octet_length(graph::text) <= 262144),
        saved_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX automation_versions_idx ON core.automation_versions (automation_id, saved_at DESC);

    CREATE TABLE core.automation_runs (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        automation_id uuid NOT NULL REFERENCES core.automations(id),
        owner_id uuid NOT NULL REFERENCES core.users(id),
        mode text NOT NULL CHECK (mode IN ('Test', 'Schedule')),
        status text NOT NULL CHECK (status IN ('success', 'error')),
        started_at timestamptz NOT NULL,
        ms integer NOT NULL CHECK (ms BETWEEN 0 AND 86400000),
        nodes jsonb NOT NULL CHECK (jsonb_typeof(nodes) = 'array' AND octet_length(nodes::text) <= 524288),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX automation_runs_idx ON core.automation_runs (automation_id, created_at DESC);

    CREATE TABLE core.automation_nodes (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        owner_id uuid NOT NULL REFERENCES core.users(id),
        definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 262144),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
    );
    """)
    for table in TABLES:
        op.execute(f"ALTER TABLE core.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE core.{table} FORCE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY tenant_scope ON core.{table} USING (company_id = core.current_company_id())"
                   f" WITH CHECK (company_id = core.current_company_id())")
        op.execute(f"CREATE POLICY owner_only ON core.{table} AS RESTRICTIVE"
                   f" USING (owner_id = NULLIF(current_setting('app.user_id', true), '')::uuid)"
                   f" WITH CHECK (owner_id = NULLIF(current_setting('app.user_id', true), '')::uuid)")
    op.execute(f"GRANT SELECT, INSERT ON {', '.join('core.' + t for t in TABLES)} TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (name, active, graph, updated_at, deleted_at) ON core.automations TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (definition, updated_at, deleted_at) ON core.automation_nodes TO {RUNTIME_ROLE}")


def downgrade() -> None:
    bind = op.get_bind()
    for table in ("automations", "automation_nodes"):
        # FORCE RLS binds the owner too (and owner-only rows need the person's context): lift it to count. A refusal
        # rolls the downgrade back, FORCE included.
        bind.exec_driver_sql(f"ALTER TABLE core.{table} NO FORCE ROW LEVEL SECURITY")
        if bind.exec_driver_sql(f"SELECT count(*) FROM core.{table}").scalar():
            raise RuntimeError(f"Downgrade of 0028 stopped: core.{table} has rows. Export them first.")
    op.execute("DROP TABLE core.automation_runs, core.automation_versions, core.automation_nodes, core.automations")
