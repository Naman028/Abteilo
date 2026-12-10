"""Configurable purchase-review workflows.

A company may define one purchase-review workflow: an ordered list of approval stages. Each stage names who
approves (finance approver, lead of the request's department, or the company owner) and may apply only from
an amount upwards. Versions are immutable once published; a request submitted while a version is published
starts a run that is pinned to that version and stores the stages that apply to it, so a later edit never
changes a decision already under way. Without a published version a request follows the original
single finance decision.

- workflows / workflow_versions: configuration. Versions are drafts until published; at most one published
  and one draft version per workflow (partial unique indexes). Published versions are never edited (trigger).
- workflow_runs: one per purchase request at most (UNIQUE subject). current_stage advances only forward.
- workflow_run_events: append-only history (no UPDATE grant).
- New permission purchase.signoff for department leads (department_lead, engineering_lead), so the lead
  stage is a permission like every other authority, not a role-name check.

Revision ID: 0010
Revises: 0009
"""

import os

from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")
TABLES = ("workflows", "workflow_versions", "workflow_runs", "workflow_run_events")


def upgrade() -> None:
    # The composite foreign key from workflow_runs keeps a run inside its request's company.
    op.execute("ALTER TABLE core.purchase_requests ADD CONSTRAINT purchase_requests_company_id_id_key UNIQUE (company_id, id)")
    op.execute("""
    CREATE TABLE core.workflows (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL REFERENCES core.companies(id),
        kind text NOT NULL CHECK (kind IN ('purchase_review')),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
        created_by uuid NOT NULL REFERENCES core.users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id, kind),
        UNIQUE (company_id, id)
    );
    CREATE TABLE core.workflow_versions (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        workflow_id uuid NOT NULL,
        version integer NOT NULL CHECK (version >= 1),
        status text NOT NULL CHECK (status IN ('draft', 'published', 'retired')),
        definition jsonb NOT NULL CHECK (jsonb_typeof(definition -> 'stages') = 'array'
                                         AND jsonb_array_length(definition -> 'stages') BETWEEN 1 AND 10
                                         AND octet_length(definition::text) <= 20000),
        notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
        created_by uuid NOT NULL REFERENCES core.users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        published_by uuid REFERENCES core.users(id),
        published_at timestamptz,
        UNIQUE (workflow_id, version),
        UNIQUE (company_id, id),
        FOREIGN KEY (company_id, workflow_id) REFERENCES core.workflows(company_id, id),
        CHECK ((status = 'draft') = (published_at IS NULL)),
        CHECK ((published_at IS NULL) = (published_by IS NULL))
    );
    CREATE UNIQUE INDEX workflow_one_published ON core.workflow_versions (workflow_id) WHERE status = 'published';
    CREATE UNIQUE INDEX workflow_one_draft ON core.workflow_versions (workflow_id) WHERE status = 'draft';

    -- A published version is frozen: only its status may move on (published -> retired).
    CREATE FUNCTION core.workflow_version_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status <> 'draft' AND (NEW.definition IS DISTINCT FROM OLD.definition OR NEW.notes IS DISTINCT FROM OLD.notes
          OR NEW.version <> OLD.version OR NEW.published_at IS DISTINCT FROM OLD.published_at
          OR NEW.published_by IS DISTINCT FROM OLD.published_by OR NEW.status = 'draft') THEN
        RAISE EXCEPTION 'published workflow versions are immutable';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER workflow_version_frozen BEFORE UPDATE ON core.workflow_versions
      FOR EACH ROW EXECUTE FUNCTION core.workflow_version_frozen();

    CREATE TABLE core.workflow_runs (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        version_id uuid NOT NULL,
        purchase_request_id uuid NOT NULL,
        stages jsonb NOT NULL CHECK (jsonb_typeof(stages) = 'array' AND jsonb_array_length(stages) BETWEEN 1 AND 10),
        current_stage integer NOT NULL DEFAULT 0 CHECK (current_stage >= 0),
        status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'approved', 'rejected', 'cancelled')),
        started_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz,
        UNIQUE (company_id, purchase_request_id),
        UNIQUE (company_id, id),
        FOREIGN KEY (company_id, version_id) REFERENCES core.workflow_versions(company_id, id),
        FOREIGN KEY (company_id, purchase_request_id) REFERENCES core.purchase_requests(company_id, id),
        CHECK (current_stage < jsonb_array_length(stages)),
        CHECK ((status = 'running') = (finished_at IS NULL))
    );
    CREATE INDEX workflow_runs_started_idx ON core.workflow_runs (company_id, started_at DESC);

    CREATE TABLE core.workflow_run_events (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        run_id uuid NOT NULL,
        stage integer NOT NULL CHECK (stage >= 0),
        action text NOT NULL CHECK (action IN ('approved', 'rejected', 'cancelled')),
        actor_id uuid NOT NULL,
        note text CHECK (length(note) <= 2000),
        occurred_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (company_id, run_id) REFERENCES core.workflow_runs(company_id, id),
        FOREIGN KEY (company_id, actor_id) REFERENCES core.memberships(company_id, user_id)
    );
    CREATE INDEX workflow_run_events_run_idx ON core.workflow_run_events (company_id, run_id, occurred_at);
    -- One person signs at most one stage of a run (separation of duties), enforced by the schema.
    CREATE UNIQUE INDEX workflow_one_signature ON core.workflow_run_events (run_id, actor_id) WHERE action = 'approved';
    """)
    for table in TABLES:
        op.execute(f"ALTER TABLE core.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE core.{table} FORCE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY tenant_scope ON core.{table} USING (company_id = core.current_company_id())"
                   f" WITH CHECK (company_id = core.current_company_id())")
    op.execute(f"GRANT SELECT, INSERT ON core.workflows, core.workflow_run_events TO {RUNTIME_ROLE}")
    # Draft and publish lock the workflow row (SELECT ... FOR UPDATE needs an UPDATE privilege).
    op.execute(f"GRANT UPDATE (name) ON core.workflows TO {RUNTIME_ROLE}")
    op.execute(f"GRANT SELECT, INSERT, DELETE ON core.workflow_versions TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (definition, notes, status, published_at, published_by) ON core.workflow_versions TO {RUNTIME_ROLE}")
    op.execute(f"GRANT SELECT, INSERT ON core.workflow_runs TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (current_stage, status, finished_at) ON core.workflow_runs TO {RUNTIME_ROLE}")

    op.execute("INSERT INTO core.permissions (code, description, risk) VALUES "
               "('purchase.signoff', 'Sign off purchase requests of the department in a purchase workflow', 'medium')")
    op.execute("""
        DO $$
        DECLARE c uuid;
        BEGIN
          FOR c IN SELECT DISTINCT company_id FROM core.memberships LOOP
            PERFORM set_config('app.company_id', c::text, true);
            INSERT INTO core.role_permissions (company_id, role_code, permission_code)
              SELECT c, code, 'purchase.signoff' FROM core.roles WHERE code IN ('department_lead', 'engineering_lead')
              ON CONFLICT DO NOTHING;
          END LOOP;
          PERFORM set_config('app.company_id', '', true);
        END $$;
    """)


def downgrade() -> None:
    # Workflow history is business evidence: refuse rather than discard it.
    op.execute("ALTER TABLE core.workflow_runs NO FORCE ROW LEVEL SECURITY")
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM core.workflow_runs) THEN
            RAISE EXCEPTION 'core.workflow_runs holds workflow history; downgrading would discard it';
        END IF; END $$""")
    op.execute("""
        DO $$
        DECLARE c uuid;
        BEGIN
          FOR c IN SELECT DISTINCT company_id FROM core.memberships LOOP
            PERFORM set_config('app.company_id', c::text, true);
            DELETE FROM core.role_permissions WHERE permission_code = 'purchase.signoff';
          END LOOP;
          PERFORM set_config('app.company_id', '', true);
        END $$;
    """)
    op.execute("DELETE FROM core.permissions WHERE code = 'purchase.signoff'")
    op.execute("DROP TABLE core.workflow_run_events, core.workflow_runs, core.workflow_versions, core.workflows")
    op.execute("DROP FUNCTION core.workflow_version_frozen()")
    op.execute("ALTER TABLE core.purchase_requests DROP CONSTRAINT purchase_requests_company_id_id_key")
