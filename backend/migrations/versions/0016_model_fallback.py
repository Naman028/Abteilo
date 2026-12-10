"""Model fallback: a profile may name the profile to use while it is unavailable.

The gateway follows `fallback_code` (at most 3 profiles in a chain; cycles are refused by the console) when a model
is down, not installed, overloaded or not configured. An external fallback is still used only when the owner has
enabled external AI. No data changes; existing profiles have no fallback.

Revision ID: 0016
Revises: 0015
"""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.model_profiles
        ADD COLUMN fallback_code text,
        ADD CONSTRAINT model_profiles_fallback_fkey
            FOREIGN KEY (company_id, fallback_code) REFERENCES core.model_profiles(company_id, code),
        ADD CONSTRAINT model_profiles_fallback_not_self CHECK (fallback_code IS DISTINCT FROM code)
    """)


def downgrade() -> None:
    # A fallback is configuration, not business data; the downgrade drops the column with it.
    op.execute("ALTER TABLE core.model_profiles DROP CONSTRAINT model_profiles_fallback_not_self,"
               " DROP CONSTRAINT model_profiles_fallback_fkey, DROP COLUMN fallback_code")
