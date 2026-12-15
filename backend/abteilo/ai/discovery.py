"""Which models a provider offers right now, asked from the provider itself. No model name is built in.

- Ollama: GET {ABTEILO_OLLAMA_URL}/api/tags
- vLLM: GET {ABTEILO_VLLM_URL}/models
- OpenAI-compatible: GET {base URL}/models with the key
- Anthropic: GET https://api.anthropic.com/v1/models with the key, page by page

Short timeouts, no redirects, a bounded response size and a bounded list. Failures are stable codes
(ProviderError); a provider's response body is never passed on. The latest list is cached per company in
`core.provider_models`, so profiles can be flagged when their model is no longer offered.
"""

import json
import logging
import re
from dataclasses import dataclass
from datetime import datetime

import httpx
from sqlalchemy import Connection, text

from abteilo.ai import credentials
from abteilo.ai.credentials import Credentials
from abteilo.ai.providers import ProviderError
from abteilo.config import get_settings

# The same characters a profile's model name may use (core.model_profiles check); other ids cannot be profiles.
MODEL_NAME = re.compile(r"[A-Za-z0-9._:/@-]{1,120}")
MAX_MODELS = 500
log = logging.getLogger("abteilo.discovery")
MAX_PAGES = 10
MAX_BYTES = 2_000_000
ANTHROPIC_API = "https://api.anthropic.com/v1"
ANTHROPIC_VERSION = "2023-06-01"


@dataclass(frozen=True)
class Discovered:
    models: list[str]
    checked_at: datetime


def _get_json(url: str, *, headers: dict | None = None, params: dict | None = None, timeout: float | None = None) -> dict:
    try:
        with httpx.stream("GET", url, headers=headers, params=params, follow_redirects=False,
                          timeout=timeout or get_settings().discovery_timeout_seconds) as response:
            if response.status_code in (401, 403):
                raise ProviderError("PROVIDER_AUTH_FAILED")
            if response.status_code == 429:
                raise ProviderError("MODEL_RATE_LIMITED")
            if response.status_code != 200:
                raise ProviderError("PROVIDER_UNAVAILABLE")
            body = bytearray()
            for chunk in response.iter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    raise ProviderError("DISCOVERY_RESPONSE_TOO_LARGE")
    except httpx.TimeoutException as exc:
        raise ProviderError("PROVIDER_TIMEOUT") from exc
    except httpx.HTTPError as exc:
        raise ProviderError("PROVIDER_UNAVAILABLE") from exc
    try:
        data = json.loads(body)
    except ValueError as exc:
        raise ProviderError("DISCOVERY_INVALID_RESPONSE") from exc
    if not isinstance(data, dict):
        raise ProviderError("DISCOVERY_INVALID_RESPONSE")
    return data


def _ids(items: object, field: str) -> list[str]:
    """Model ids from a provider's list; entries that are not usable model names are left out."""
    if not isinstance(items, list):
        raise ProviderError("DISCOVERY_INVALID_RESPONSE")
    return [i[field] for i in items if isinstance(i, dict) and isinstance(i.get(field), str) and MODEL_NAME.fullmatch(i[field])]


def _anthropic(creds: Credentials) -> list[str]:
    base = (creds.base_url or ANTHROPIC_API).rstrip("/")
    headers = {"x-api-key": creds.api_key.get_secret_value(), "anthropic-version": ANTHROPIC_VERSION}
    models: list[str] = []
    params: dict = {"limit": 1000}
    for _ in range(MAX_PAGES):
        page = _get_json(f"{base}/models", headers=headers, params=params)
        models += _ids(page.get("data"), "id")
        if not page.get("has_more") or not isinstance(page.get("last_id"), str) or len(models) >= MAX_MODELS:
            break
        params = {"limit": 1000, "after_id": page["last_id"]}
    return models


def list_models(provider: str, creds: Credentials | None = None, timeout: float | None = None) -> list[str]:
    """Ask `provider` which models it offers. External providers need `creds` (from credentials.resolve).
    `timeout` shortens the wait for a local server (the status page probes them on every load)."""
    settings = get_settings()
    if provider == "ollama":
        found = _ids(_get_json(f"{settings.ollama_url.rstrip('/')}/api/tags", timeout=timeout).get("models"), "name")
    elif provider == "vllm":
        if not settings.vllm_url:
            raise ProviderError("PROVIDER_NOT_CONFIGURED")
        found = _ids(_get_json(f"{settings.vllm_url.rstrip('/')}/models", timeout=timeout).get("data"), "id")
    elif provider in ("anthropic", "openai_compatible"):
        if creds is None:
            raise ProviderError("PROVIDER_NOT_CONFIGURED")
        if provider == "anthropic":
            found = _anthropic(creds)
        else:
            found = _ids(_get_json(f"{creds.base_url}/models",
                                   headers={"Authorization": f"Bearer {creds.api_key.get_secret_value()}"}).get("data"), "id")
    else:
        raise ProviderError("PROVIDER_UNKNOWN")
    return sorted(set(found))[:MAX_MODELS]


def store(conn: Connection, provider: str, models: list[str]) -> None:
    conn.execute(text(
        "INSERT INTO core.provider_models (company_id, provider, models, checked_at)"
        " VALUES (core.current_company_id(), :p, :m, now())"
        " ON CONFLICT (company_id, provider) DO UPDATE SET models = EXCLUDED.models, checked_at = EXCLUDED.checked_at"
    ), {"p": provider, "m": models})


def forget(conn: Connection, provider: str) -> None:
    """Drop the cached list, e.g. when the key it was read with is replaced or removed."""
    conn.execute(text("DELETE FROM core.provider_models WHERE provider = :p"), {"p": provider})


def cached(conn: Connection) -> dict[str, Discovered]:
    rows = conn.execute(text("SELECT provider, models, checked_at FROM core.provider_models")).all()
    return {r.provider: Discovered(list(r.models), r.checked_at) for r in rows}


@dataclass(frozen=True)
class Refresh:
    stored: int = 0      # lists stored (one per company and provider)
    failed: int = 0      # provider calls that failed (kept the last known list)


def refresh_all() -> Refresh:
    """The worker's daily re-check: every company's model lists are read again, so profiles whose model a provider
    stopped offering are flagged without anyone pressing "Check models". Local servers are asked once for the whole
    installation. External providers are asked per company, only while that company has external AI on and a key
    resolves; a failure keeps the last known list. Provider calls run outside any transaction."""
    from abteilo.db import transaction     # local import: the API's own modules import this one

    settings = get_settings()
    local: dict[str, list[str] | None] = {}
    for provider in ("ollama", "vllm") if settings.vllm_url else ("ollama",):
        try:
            local[provider] = list_models(provider)
        except ProviderError as exc:
            local[provider] = None
            log.info('{"event":"model_refresh_failed","provider":"%s","code":"%s"}', provider, exc.code)
    with transaction() as conn:
        companies = conn.execute(text("SELECT DISTINCT company_id FROM core.memberships")).scalars().all()
    stored, failed = 0, sum(v is None for v in local.values())
    for company_id in companies:
        try:
            with transaction(company_id) as conn:
                for provider, models in local.items():
                    if models is not None:
                        store(conn, provider, models)
                        stored += 1
                external_on = bool(conn.execute(text("SELECT external_ai_enabled FROM core.company_settings")).scalar())
                keys: dict[str, Credentials] = {}
                for provider in credentials.KEY_PROVIDERS if external_on else ():
                    try:
                        creds = credentials.resolve(conn, provider)
                    except ProviderError:
                        failed += 1          # an unreadable saved key: the gateway and health report it
                        continue
                    if creds is not None:
                        keys[provider] = creds
            for provider, creds in keys.items():
                try:
                    models = list_models(provider, creds)
                except ProviderError as exc:
                    failed += 1
                    log.info('{"event":"model_refresh_failed","provider":"%s","code":"%s"}', provider, exc.code)
                    continue
                with transaction(company_id) as conn:
                    store(conn, provider, models)
                    stored += 1
        except Exception:
            log.exception('{"event":"model_refresh_company_failed"}')   # the other companies are still refreshed
    return Refresh(stored, failed)
