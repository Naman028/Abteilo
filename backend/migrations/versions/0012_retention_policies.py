"""Retention limits live in the database policy, not only in the purge code.

Before, the retention context (`app.retention_job`) lifted the owner-only rule on chats and reports for
every command, so a bug in the purge code running in that context could delete chats that had not expired.
Now, per table:

- `owner_scope`: the owner only (read, write, delete), as for every other request;
- `retention_read` (SELECT): the retention job still sees the company's rows, as before;
- `retention_purge` (DELETE, conversations and reports only): a conversation only after the company's chat
  retention period, a report only after its expiry. With no retention period set, nothing qualifies.

Messages and a chat's reports go with their conversation through ON DELETE CASCADE, which Row-Level Security
does not filter, so messages need no delete policy for the job. No data changes.

Revision ID: 0012
Revises: 0011
"""

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

_TENANT = "company_id = core.current_company_id()"
_OWNER = f"{_TENANT} AND user_id = core.current_user_id()"
_EXPIRED = {
    "conversations": "last_message_at < now() - make_interval(days => (SELECT s.chat_retention_days"
                     " FROM core.company_settings s WHERE s.company_id = core.current_company_id()))",
    "reports": "expires_at <= now()",
}


def upgrade() -> None:
    for table in ("conversations", "messages", "reports"):
        op.execute(f"DROP POLICY owner_scope ON conv.{table}")
        op.execute(f"CREATE POLICY owner_scope ON conv.{table} USING ({_OWNER}) WITH CHECK ({_OWNER})")
        op.execute(f"CREATE POLICY retention_read ON conv.{table} FOR SELECT USING ({_TENANT} AND core.retention_job())")
    for table, expired in _EXPIRED.items():
        op.execute(f"CREATE POLICY retention_purge ON conv.{table} FOR DELETE"
                   f" USING ({_TENANT} AND core.retention_job() AND {expired})")


def downgrade() -> None:
    for table in ("conversations", "messages", "reports"):
        op.execute(f"DROP POLICY IF EXISTS retention_purge ON conv.{table}")
        op.execute(f"DROP POLICY retention_read ON conv.{table}")
        op.execute(f"DROP POLICY owner_scope ON conv.{table}")
        op.execute(f"CREATE POLICY owner_scope ON conv.{table}"
                   f" USING ({_TENANT} AND (user_id = core.current_user_id() OR core.retention_job()))"
                   f" WITH CHECK ({_OWNER})")
