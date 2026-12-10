"""Provider API keys entered in the console, discovered models, and profiles that admins add and remove.

- `core.provider_credentials`: one API key per company for Anthropic and for an OpenAI-compatible service (with its
  base URL). The key is stored encrypted (AES-GCM with ABTEILO_SECRETS_KEY, bound to company, provider and base URL);
  only its last 4 characters, who saved it and when are readable. A saved key wins over the environment variable.
- `core.provider_models`: the model ids each provider offered when last asked, and when. A cache, not business data.
- `core.model_profiles`:
  - `model_name` may also contain `@` and be up to 120 characters (names are typed or picked from the provider).
  - `max_output_tokens` up to 32000.
  - `created_by`: who added the profile in the console. Filled from the `model.profile_created` audit events, so
    only profiles an admin really created get one; seeded profiles stay NULL and cannot be removed.
  - `removed_at`: a removed profile is kept (disabled) so its code is never reused and the usage history that names
    it stays truthful.
  - The code can never change (trigger): routing, fallbacks and usage history point at it.

Revision ID: 0022
Revises: 0021
"""

import os

from alembic import op
from sqlalchemy import text

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")

# Runs once per company: model_profiles and audit_events have FORCE ROW LEVEL SECURITY, which binds the owner too.
BACKFILL_CREATED_BY = """
UPDATE core.model_profiles mp SET created_by = a.actor_user_id
FROM (SELECT DISTINCT ON (resource_id) resource_id, actor_user_id FROM core.audit_events
      WHERE action = 'model.profile_created' AND actor_user_id IS NOT NULL
      ORDER BY resource_id, occurred_at) a
WHERE a.resource_id = mp.code
  AND EXISTS (SELECT 1 FROM core.memberships m WHERE m.company_id = mp.company_id AND m.user_id = a.actor_user_id)
"""


def _companies():
    return op.get_bind().exec_driver_sql("SELECT DISTINCT company_id FROM core.memberships").scalars().all()


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.model_profiles
        DROP CONSTRAINT model_profiles_model_name_check,
        ADD CONSTRAINT model_profiles_model_name_check CHECK (model_name ~ '^[A-Za-z0-9._:/@-]{1,120}$'),
        DROP CONSTRAINT model_profiles_max_output_tokens_check,
        ADD CONSTRAINT model_profiles_max_output_tokens_check CHECK (max_output_tokens BETWEEN 64 AND 32000),
        ADD COLUMN created_by uuid,
        ADD COLUMN removed_at timestamptz,
        ADD CONSTRAINT model_profiles_created_by_fkey
            FOREIGN KEY (company_id, created_by) REFERENCES core.memberships(company_id, user_id),
        ADD CONSTRAINT model_profiles_removed_is_disabled CHECK (removed_at IS NULL OR NOT enabled);

    CREATE FUNCTION core.model_profile_code_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF NEW.code IS DISTINCT FROM OLD.code OR NEW.company_id IS DISTINCT FROM OLD.company_id THEN
            RAISE EXCEPTION 'a model profile code never changes' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END $$;
    CREATE TRIGGER model_profiles_code_fixed BEFORE UPDATE OF code, company_id ON core.model_profiles
        FOR EACH ROW EXECUTE FUNCTION core.model_profile_code_fixed();

    CREATE TABLE core.provider_credentials (
        company_id uuid NOT NULL REFERENCES core.companies(id),
        provider text NOT NULL CHECK (provider IN ('anthropic', 'openai_compatible')),
        ciphertext bytea NOT NULL CHECK (length(ciphertext) BETWEEN 30 AND 2048),
        last4 text NOT NULL CHECK (length(last4) = 4),
        base_url text CHECK (length(base_url) BETWEEN 8 AND 300),
        set_by uuid NOT NULL,
        set_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, provider),
        FOREIGN KEY (company_id, set_by) REFERENCES core.memberships(company_id, user_id),
        CHECK ((provider = 'openai_compatible') = (base_url IS NOT NULL))
    );

    CREATE TABLE core.provider_models (
        company_id uuid NOT NULL REFERENCES core.companies(id),
        provider text NOT NULL CHECK (provider IN ('ollama', 'vllm', 'anthropic', 'openai_compatible')),
        models text[] NOT NULL CHECK (cardinality(models) <= 500),
        checked_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, provider)
    );
    """)
    for table in ("provider_credentials", "provider_models"):
        op.execute(f"ALTER TABLE core.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE core.{table} FORCE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY tenant_scope ON core.{table} USING (company_id = core.current_company_id())"
                   " WITH CHECK (company_id = core.current_company_id())")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON core.provider_credentials, core.provider_models TO {RUNTIME_ROLE}")

    for company_id in _companies():
        op.execute(f"SELECT set_config('app.company_id', '{company_id}', true)")
        op.execute(BACKFILL_CREATED_BY)
    op.execute("SELECT set_config('app.company_id', '', true)")


def downgrade() -> None:
    # Refused while it would lose something an admin did: a saved key, a removed profile, or a profile the old
    # constraints cannot hold. The discovered-model cache is rebuilt by asking the providers again.
    bind = op.get_bind()
    for company_id in _companies():
        op.execute(f"SELECT set_config('app.company_id', '{company_id}', true)")
        if bind.execute(text("SELECT count(*) FROM core.provider_credentials")).scalar():
            raise RuntimeError("Downgrade of 0022 stopped: API keys are saved in the console. Remove them first.")
        if bind.execute(text(
            "SELECT count(*) FROM core.model_profiles WHERE removed_at IS NOT NULL OR max_output_tokens > 16000"
            " OR model_name !~ '^[A-Za-z0-9._:/-]{1,100}$'"
        )).scalar():
            raise RuntimeError("Downgrade of 0022 stopped: removed profiles, or profiles the old limits cannot hold.")
    op.execute("SELECT set_config('app.company_id', '', true)")
    op.execute("""
    DROP TABLE core.provider_models, core.provider_credentials;
    DROP TRIGGER model_profiles_code_fixed ON core.model_profiles;
    DROP FUNCTION core.model_profile_code_fixed();
    ALTER TABLE core.model_profiles
        DROP CONSTRAINT model_profiles_removed_is_disabled,
        DROP CONSTRAINT model_profiles_created_by_fkey,
        DROP COLUMN removed_at,
        DROP COLUMN created_by,
        DROP CONSTRAINT model_profiles_max_output_tokens_check,
        ADD CONSTRAINT model_profiles_max_output_tokens_check CHECK (max_output_tokens BETWEEN 64 AND 16000),
        DROP CONSTRAINT model_profiles_model_name_check,
        ADD CONSTRAINT model_profiles_model_name_check CHECK (model_name ~ '^[A-Za-z0-9._:/-]{1,100}$');
    """)
