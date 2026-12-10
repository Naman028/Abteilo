"""Approval changes (docs/APPROVAL_CHANGES_DESIGN.md): revoke, supersede, signing exceptions.

- Revoke: `purchase_requests.status` gains `revoked`; `revoked_by`, `revoked_at` and `revoke_reason` are set
  together and only for that status. The original decision columns stay as they were. Nobody revokes a
  request they requested.
- Supersede: `supersedes_id` links a new request to the one it replaces; at most one submitted request
  supersedes the same one at a time.
- Signing exceptions: owner-granted to someone else (never to oneself), at most 90 days, never deleted;
  revocation sets `revoked_at`.
  A workflow signature that relies on one names it in `exception_id`. The schema rule "one approval per
  person per run" now holds for every signature that does not name an exception.

No existing row changes. The downgrade stops instead of discarding revocations, links or exceptions.

Revision ID: 0014
Revises: 0013
"""

import os

from alembic import op
from sqlalchemy import text

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.purchase_requests DROP CONSTRAINT purchase_requests_status_check;
    ALTER TABLE core.purchase_requests ADD CONSTRAINT purchase_requests_status_check
        CHECK (status IN ('submitted', 'approved', 'rejected', 'cancelled', 'revoked'));
    -- A revoked request keeps the approval it had: decided_by and decided_at stay set.
    ALTER TABLE core.purchase_requests DROP CONSTRAINT purchase_requests_check1;
    ALTER TABLE core.purchase_requests ADD CONSTRAINT purchase_requests_check1
        CHECK ((status IN ('approved', 'rejected', 'revoked')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL));
    ALTER TABLE core.purchase_requests
        ADD COLUMN revoked_by uuid,
        ADD COLUMN revoked_at timestamptz,
        ADD COLUMN revoke_reason text CHECK (length(btrim(revoke_reason)) BETWEEN 10 AND 2000),
        ADD COLUMN supersedes_id uuid,
        ADD CONSTRAINT purchase_requests_revoked_by_fkey
            FOREIGN KEY (company_id, revoked_by) REFERENCES core.memberships(company_id, user_id),
        ADD CONSTRAINT purchase_requests_supersedes_fkey
            FOREIGN KEY (company_id, supersedes_id) REFERENCES core.purchase_requests(company_id, id),
        ADD CONSTRAINT purchase_requests_revocation CHECK (
            (status = 'revoked') = (revoked_at IS NOT NULL)
            AND (revoked_at IS NULL) = (revoked_by IS NULL)
            AND (revoked_at IS NULL) = (revoke_reason IS NULL)),
        ADD CONSTRAINT purchase_requests_no_self_revocation CHECK (revoked_by IS DISTINCT FROM requested_by),
        ADD CONSTRAINT purchase_requests_not_self_superseding CHECK (supersedes_id IS DISTINCT FROM id);
    CREATE UNIQUE INDEX purchase_requests_one_open_superseder
        ON core.purchase_requests (company_id, supersedes_id) WHERE status = 'submitted';

    CREATE TABLE core.signing_exceptions (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        user_id uuid NOT NULL,
        max_amount_cents bigint NOT NULL CHECK (max_amount_cents > 0 AND max_amount_cents <= 100000000000),
        reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
        granted_by uuid NOT NULL,
        granted_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        revoked_by uuid,
        revoked_at timestamptz,
        UNIQUE (company_id, id),
        FOREIGN KEY (company_id, user_id) REFERENCES core.memberships(company_id, user_id),
        FOREIGN KEY (company_id, granted_by) REFERENCES core.memberships(company_id, user_id),
        FOREIGN KEY (company_id, revoked_by) REFERENCES core.memberships(company_id, user_id),
        CHECK (expires_at > granted_at AND expires_at <= granted_at + interval '90 days'),
        CHECK (user_id <> granted_by),
        CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
    );
    CREATE INDEX signing_exceptions_user_idx ON core.signing_exceptions (company_id, user_id, expires_at);

    ALTER TABLE core.workflow_run_events
        ADD COLUMN exception_id uuid,
        ADD CONSTRAINT workflow_run_events_exception_fkey
            FOREIGN KEY (company_id, exception_id) REFERENCES core.signing_exceptions(company_id, id),
        ADD CONSTRAINT workflow_run_events_exception_only_on_approval CHECK (exception_id IS NULL OR action = 'approved');
    DROP INDEX core.workflow_one_signature;
    CREATE UNIQUE INDEX workflow_one_signature ON core.workflow_run_events (run_id, actor_id)
        WHERE action = 'approved' AND exception_id IS NULL;
    """)
    op.execute("ALTER TABLE core.signing_exceptions ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE core.signing_exceptions FORCE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY tenant_scope ON core.signing_exceptions USING (company_id = core.current_company_id())"
               " WITH CHECK (company_id = core.current_company_id())")
    # Grants are never deleted or rewritten; only the revocation columns can be set.
    op.execute(f"GRANT SELECT, INSERT ON core.signing_exceptions TO {RUNTIME_ROLE}")
    op.execute(f"GRANT UPDATE (revoked_by, revoked_at) ON core.signing_exceptions TO {RUNTIME_ROLE}")


def _refuse_if(sql: str, problem: str) -> None:
    if op.get_bind().execute(text(sql)).scalar():
        raise RuntimeError(f"Downgrade of 0014 stopped: {problem}. Review these records before downgrading.")


def downgrade() -> None:
    # FORCE RLS binds the owner too: count inside each company's context, or tenant rows stay invisible.
    companies = op.get_bind().exec_driver_sql("SELECT DISTINCT company_id FROM core.memberships").scalars().all()
    for company_id in companies:
        op.execute(f"SELECT set_config('app.company_id', '{company_id}', true)")
        _refuse_if("SELECT count(*) FROM core.purchase_requests WHERE status = 'revoked' OR supersedes_id IS NOT NULL",
                   "revoked or superseding purchase requests exist")
        _refuse_if("SELECT count(*) FROM core.signing_exceptions", "signing exceptions exist")
    op.execute("SELECT set_config('app.company_id', '', true)")
    op.execute("""
    DROP INDEX core.workflow_one_signature;
    CREATE UNIQUE INDEX workflow_one_signature ON core.workflow_run_events (run_id, actor_id) WHERE action = 'approved';
    ALTER TABLE core.workflow_run_events DROP CONSTRAINT workflow_run_events_exception_only_on_approval,
        DROP CONSTRAINT workflow_run_events_exception_fkey, DROP COLUMN exception_id;
    DROP TABLE core.signing_exceptions;
    DROP INDEX core.purchase_requests_one_open_superseder;
    ALTER TABLE core.purchase_requests
        DROP CONSTRAINT purchase_requests_not_self_superseding,
        DROP CONSTRAINT purchase_requests_no_self_revocation,
        DROP CONSTRAINT purchase_requests_revocation,
        DROP CONSTRAINT purchase_requests_supersedes_fkey,
        DROP CONSTRAINT purchase_requests_revoked_by_fkey,
        DROP COLUMN supersedes_id, DROP COLUMN revoke_reason, DROP COLUMN revoked_at, DROP COLUMN revoked_by;
    ALTER TABLE core.purchase_requests DROP CONSTRAINT purchase_requests_status_check;
    ALTER TABLE core.purchase_requests ADD CONSTRAINT purchase_requests_status_check
        CHECK (status IN ('submitted', 'approved', 'rejected', 'cancelled'));
    ALTER TABLE core.purchase_requests DROP CONSTRAINT purchase_requests_check1;
    ALTER TABLE core.purchase_requests ADD CONSTRAINT purchase_requests_check1
        CHECK ((status IN ('approved', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL));
    """)
