"""Request integrity: guarantees the database enforces itself, so concurrent requests cannot break them.

- Leave: one person never holds two overlapping active (submitted or approved) leave requests.
  An exclusion constraint over the inclusive date range enforces it, whatever the interleaving
  of concurrent submissions. Rejected and cancelled requests do not block new ones.
- Access: at most one open proposal per person, role and scope. Two administrators proposing
  the same change at the same moment get one proposal, not two identical items to approve.

Existing data is never changed: if it already breaks either rule the upgrade stops and names
the problem, so the records can be reviewed by a person instead of being silently rewritten.

`btree_gist` (equality on uuid inside a GiST index) is a trusted extension shipped with
PostgreSQL, so the schema owner can create it without superuser rights.

Revision ID: 0011
Revises: 0010
"""

from alembic import op
from sqlalchemy import text

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

_NO_DEPARTMENT = "'00000000-0000-0000-0000-000000000000'::uuid"


def _refuse_if(sql: str, problem: str) -> None:
    count = op.get_bind().execute(text(sql)).scalar_one()
    if count:
        raise RuntimeError(f"Migration 0011 stopped: {count} {problem}. Resolve them, then upgrade again.")


def upgrade() -> None:
    _refuse_if(
        "SELECT count(*) FROM core.leave_requests a JOIN core.leave_requests b"
        " ON a.company_id = b.company_id AND a.user_id = b.user_id AND a.id < b.id"
        " WHERE a.status IN ('submitted', 'approved') AND b.status IN ('submitted', 'approved')"
        " AND a.start_date <= b.end_date AND b.start_date <= a.end_date",
        "pairs of overlapping active leave requests exist",
    )
    _refuse_if(
        "SELECT count(*) FROM (SELECT 1 FROM core.access_requests WHERE status = 'proposed'"
        f" GROUP BY company_id, target_user_id, role_code, coalesce(department_id, {_NO_DEPARTMENT})"
        " HAVING count(*) > 1) dup",
        "duplicate open access proposals exist",
    )
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
    op.execute(
        "ALTER TABLE core.leave_requests ADD CONSTRAINT leave_requests_no_overlap EXCLUDE USING gist"
        " (company_id WITH =, user_id WITH =, daterange(start_date, end_date, '[]') WITH &&)"
        " WHERE (status IN ('submitted', 'approved'))"
    )
    op.execute(
        "CREATE UNIQUE INDEX access_requests_one_open_proposal ON core.access_requests"
        f" (company_id, target_user_id, role_code, coalesce(department_id, {_NO_DEPARTMENT}))"
        " WHERE status = 'proposed'"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS core.access_requests_one_open_proposal")
    op.execute("ALTER TABLE core.leave_requests DROP CONSTRAINT IF EXISTS leave_requests_no_overlap")
    # btree_gist stays installed: other objects may depend on it, and it holds no data.
