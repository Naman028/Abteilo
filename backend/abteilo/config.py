"""Runtime configuration. Everything arrives through ABTEILO_* environment variables."""

from functools import lru_cache
from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="ABTEILO_", env_file=_ENV_FILE, extra="ignore"
    )

    environment: str = "production"
    database_url: SecretStr
    migration_database_url: SecretStr | None = None

    session_ttl_hours: int = 12
    session_idle_minutes: int = 60
    metrics_token: SecretStr | None = None  # enables /metrics for a monitoring service (Bearer token)
    # Company sign-in (OpenID Connect, e.g. Microsoft Entra ID with one tenant). All four set = enabled.
    oidc_issuer: str | None = None  # https://login.microsoftonline.com/<tenant id>/v2.0
    oidc_client_id: str | None = None
    oidc_client_secret: SecretStr | None = None
    oidc_label: str = "Microsoft"
    public_url: str | None = None  # where people open Abteilo, e.g. https://abteilo.example.com
    cookie_secure: bool = True
    login_max_failures: int = 5  # per email and client address
    # The model server is shared by the whole company: one person cannot occupy it.
    assistant_max_runs: int = 60  # model calls per person in the window (a question is about two)
    assistant_window_minutes: int = 10
    assistant_max_in_flight: int = 2  # answers being generated at once, per person
    login_window_minutes: int = 15

    # Model providers. Local servers (Ollama, vLLM) are server configuration only. The external providers' keys can
    # come from here or be entered by an admin in the console (stored encrypted with `secrets_key`); a key saved in
    # the console wins over these variables for that company. See abteilo/ai/credentials.py and
    # docs/MODEL_CONFIGURATION.md. Model profiles never carry a URL or key.
    ollama_url: str = "http://127.0.0.1:11434"
    vllm_url: str | None = None  # e.g. http://127.0.0.1:8001/v1 - a vLLM server in your own network (local provider)
    openai_compatible_url: str | None = None
    openai_compatible_api_key: SecretStr | None = None
    anthropic_api_key: SecretStr | None = None
    # 32 random bytes, URL-safe base64 (python -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())").
    # Encrypts API keys entered in the console. Unset: the console refuses to save keys.
    secrets_key: SecretStr | None = None
    model_timeout_seconds: float = 120.0
    discovery_timeout_seconds: float = 5.0  # asking a provider which models it offers
    # Bounded inference: at most this many model generations run at once (one local GPU); further requests
    # wait up to the queue time, then get MODEL_BUSY instead of piling up.
    max_concurrent_generations: int = 2
    generation_queue_seconds: float = 30.0

    # Embeddings for hybrid document search (local Ollama model). Empty = keyword search only.
    embedding_model: str = "bge-m3"
    embedding_query_timeout_seconds: float = 8.0
    embedding_index_timeout_seconds: float = 120.0
    # Vector candidates farther than this cosine distance are dropped before rank fusion.
    vector_max_distance: float = 0.55

    # Suggest document-stated relationships for review (uses the department's general model).
    graph_extraction_enabled: bool = True

    # Demo seeding only (python -m abteilo.seed).
    demo_password: SecretStr | None = None

    # Absolute frontend build directory served at "/" when present.
    frontend_dist: str | None = None

    @property
    def is_development(self) -> bool:
        return self.environment == "development"


@lru_cache
def get_settings() -> Settings:
    """Settings read from ``ABTEILO_*`` environment variables (and a .env file in development)."""
    return Settings()  # type: ignore[call-arg]
