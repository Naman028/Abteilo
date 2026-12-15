"""Knowledge: a document library per Work Hub project, and Excel files.

- `core.documents.project_id`: a document in a Work Hub project's library. It belongs to the project's department,
  which the foreign key on (company_id, department_id, project_id) guarantees: a project library cannot hold another
  department's document, and the documents follow the project if it moves.
- A new classification, `project`: readable only by the project's lead, its creator and its members. A document of a
  private project's library is in addition readable only by people who may see the project (enforced in queries).
- Excel workbooks (.xlsx): their cell text is read like a Word file's, and the original is kept for download.
  `conv.files.kind` and `core.document_files.media_type` accept them.

Documents stay archived, never deleted (DATA-01). The downgrade refuses while project documents or Excel files exist,
because removing the column would lose which library they belong to.

Revision ID: 0025
Revises: 0024
"""

from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE UNIQUE INDEX projects_company_department_id_key ON core.projects (company_id, department_id, id)")
    op.execute("""
        ALTER TABLE core.documents
            ADD COLUMN project_id uuid,
            ADD CONSTRAINT documents_project_fkey FOREIGN KEY (company_id, department_id, project_id)
                REFERENCES core.projects (company_id, department_id, id) ON UPDATE CASCADE,
            DROP CONSTRAINT documents_classification_check,
            ADD CONSTRAINT documents_classification_check
                CHECK (classification IN ('company', 'department', 'confidential', 'project')),
            ADD CONSTRAINT documents_project_classification_check
                CHECK (classification <> 'project' OR project_id IS NOT NULL)
    """)
    op.execute("CREATE INDEX documents_project_idx ON core.documents (project_id) WHERE project_id IS NOT NULL")
    op.execute("""
        ALTER TABLE conv.files
            DROP CONSTRAINT files_kind_check,
            ADD CONSTRAINT files_kind_check CHECK (kind IN ('text', 'markdown', 'csv', 'pdf', 'docx', 'xlsx'))
    """)
    op.execute("""
        ALTER TABLE core.document_files
            DROP CONSTRAINT document_files_media_type_check,
            ADD CONSTRAINT document_files_media_type_check CHECK (media_type IN (
                'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
    """)


def downgrade() -> None:
    op.execute("""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM core.documents WHERE project_id IS NOT NULL)
               OR EXISTS (SELECT 1 FROM conv.files WHERE kind = 'xlsx')
               OR EXISTS (SELECT 1 FROM core.document_files
                          WHERE media_type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') THEN
                RAISE EXCEPTION 'Project library documents or Excel files exist; they would lose their library or type.';
            END IF;
        END $$
    """)
    op.execute("""
        ALTER TABLE conv.files
            DROP CONSTRAINT files_kind_check,
            ADD CONSTRAINT files_kind_check CHECK (kind IN ('text', 'markdown', 'csv', 'pdf', 'docx'))
    """)
    op.execute("""
        ALTER TABLE core.document_files
            DROP CONSTRAINT document_files_media_type_check,
            ADD CONSTRAINT document_files_media_type_check CHECK (media_type IN (
                'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))
    """)
    op.execute("DROP INDEX IF EXISTS core.documents_project_idx")
    op.execute("""
        ALTER TABLE core.documents
            DROP CONSTRAINT documents_project_classification_check,
            DROP CONSTRAINT documents_classification_check,
            ADD CONSTRAINT documents_classification_check
                CHECK (classification IN ('company', 'department', 'confidential')),
            DROP CONSTRAINT documents_project_fkey,
            DROP COLUMN project_id
    """)
    op.execute("DROP INDEX IF EXISTS core.projects_company_department_id_key")
