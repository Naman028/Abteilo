"""Original files of PDF and Word uploads, kept next to the text that search and answers use.

One original per document version, at most 10 MiB, in PostgreSQL itself: it is then covered by the same Row-Level
Security, the same backups and the same "never deleted through the application" rule as the version it belongs
to. Originals are immutable (no UPDATE or DELETE grant). Text uploads have no original row.

Revision ID: 0019
Revises: 0018
"""

import os

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")


def upgrade() -> None:
    op.execute("""
    CREATE TABLE core.document_files (
        version_id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
        media_type text NOT NULL CHECK (media_type IN (
            'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
        size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
        sha256 char(64) NOT NULL,
        data bytea NOT NULL CHECK (octet_length(data) = size_bytes),
        FOREIGN KEY (company_id, version_id) REFERENCES core.document_versions(company_id, id)
    )""")
    op.execute("ALTER TABLE core.document_files ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE core.document_files FORCE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY tenant_scope ON core.document_files USING (company_id = core.current_company_id())"
               " WITH CHECK (company_id = core.current_company_id())")
    op.execute(f"GRANT SELECT, INSERT ON core.document_files TO {RUNTIME_ROLE}")


def downgrade() -> None:
    # Originals are company data: stop rather than discard them. FORCE RLS binds the owner, so count per company.
    bind = op.get_bind()
    for company_id in bind.exec_driver_sql("SELECT DISTINCT company_id FROM core.memberships").scalars().all():
        op.execute(f"SELECT set_config('app.company_id', '{company_id}', true)")
        if bind.exec_driver_sql("SELECT count(*) FROM core.document_files").scalar():
            raise RuntimeError("Downgrade of 0019 stopped: original PDF or Word files are stored. Back them up first.")
    op.execute("SELECT set_config('app.company_id', '', true)")
    op.execute("DROP TABLE core.document_files")
