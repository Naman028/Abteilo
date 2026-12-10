"""vLLM as a local model provider: model profiles may name `vllm`.

vLLM serves open-source models inside your own network and batches concurrent requests on one GPU. It is a local
provider, not an external one: using it never needs the external-AI opt-in. No data changes; the downgrade stops
while a profile still uses vLLM instead of rewriting it.

Revision ID: 0015
Revises: 0014
"""

from alembic import op
from sqlalchemy import text

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE core.model_profiles DROP CONSTRAINT model_profiles_provider_check")
    op.execute("ALTER TABLE core.model_profiles ADD CONSTRAINT model_profiles_provider_check"
               " CHECK (provider IN ('ollama', 'vllm', 'openai_compatible', 'anthropic', 'scripted'))")


def downgrade() -> None:
    # FORCE RLS binds the owner too: look inside each company's context.
    bind = op.get_bind()
    for company_id in bind.exec_driver_sql("SELECT DISTINCT company_id FROM core.memberships").scalars().all():
        op.execute(f"SELECT set_config('app.company_id', '{company_id}', true)")
        if bind.execute(text("SELECT count(*) FROM core.model_profiles WHERE provider = 'vllm'")).scalar():
            raise RuntimeError("Downgrade of 0015 stopped: model profiles use vLLM. Change them first.")
    op.execute("SELECT set_config('app.company_id', '', true)")
    op.execute("ALTER TABLE core.model_profiles DROP CONSTRAINT model_profiles_provider_check")
    op.execute("ALTER TABLE core.model_profiles ADD CONSTRAINT model_profiles_provider_check"
               " CHECK (provider IN ('ollama', 'openai_compatible', 'anthropic', 'scripted'))")
