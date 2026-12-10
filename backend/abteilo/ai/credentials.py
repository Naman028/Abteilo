"""API keys for the external model providers, and the one place providers get them from.

Where a key comes from, per company (the first that has one wins):
1. A key an admin saved in the console (`core.provider_credentials`), encrypted with ABTEILO_SECRETS_KEY.
2. The server's environment: ABTEILO_ANTHROPIC_API_KEY, or ABTEILO_OPENAI_COMPATIBLE_URL with
   ABTEILO_OPENAI_COMPATIBLE_API_KEY.
The saved key wins because it is the later, deliberate and audited choice of the company's own admin; removing it
falls back to the environment again.

A saved key is only ever used with the base URL it was saved with: key and URL travel together, and the URL is part
of the encryption's associated data, so a changed URL makes the key unreadable instead of sending it elsewhere.

Keys are write-only. Nothing here returns a saved key except `resolve`, whose result goes straight to a provider.
"""

import base64
import binascii
import os
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import SecretStr
from sqlalchemy import Connection, text

from abteilo.ai.providers import ProviderError
from abteilo.config import get_settings
from abteilo.errors import AppError, Invalid

KEY_PROVIDERS = ("anthropic", "openai_compatible")
KeyProvider = Literal["anthropic", "openai_compatible"]

# A format check only (the provider decides whether a key works). Same patterns as the console's key dialog.
KEY_FORMAT = {
    "anthropic": re.compile(r"sk-ant-[A-Za-z0-9_-]{30,300}"),
    "openai_compatible": re.compile(r"[A-Za-z0-9_.:+/=-]{20,400}"),
}
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_VERSION = b"\x01"


class SecretsKeyMissing(AppError):
    status_code, code, message = (409, "SECRETS_KEY_NOT_CONFIGURED",
                                  "Saving API keys needs ABTEILO_SECRETS_KEY in the server configuration.")


@dataclass(frozen=True)
class Credentials:
    """What a provider needs to call out. `api_key` is a SecretStr, so it never shows in a repr or a log."""

    api_key: SecretStr
    base_url: str | None
    source: Literal["saved", "environment"]


@dataclass(frozen=True)
class SavedKey:
    provider: str
    last4: str
    base_url: str | None
    set_by: str
    set_at: datetime


def _cipher() -> AESGCM:
    secret = get_settings().secrets_key
    if secret is None or not secret.get_secret_value().strip():
        raise SecretsKeyMissing()
    value = secret.get_secret_value().strip()
    try:
        raw = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, ValueError):
        raw = b""
    if len(raw) != 32:
        raise SecretsKeyMissing("ABTEILO_SECRETS_KEY must be 32 random bytes in URL-safe base64.", code="SECRETS_KEY_INVALID")
    return AESGCM(raw)


def _aad(company_id: UUID, provider: str, base_url: str | None) -> bytes:
    return f"abteilo/provider-key/v1|{company_id}|{provider}|{base_url or ''}".encode()


def seal(company_id: UUID, provider: str, base_url: str | None, api_key: str) -> bytes:
    """Encrypt a key for one company, provider and base URL: version byte, 12-byte nonce, ciphertext and tag."""
    nonce = os.urandom(12)
    return _VERSION + nonce + _cipher().encrypt(nonce, api_key.encode(), _aad(company_id, provider, base_url))


def unseal(company_id: UUID, provider: str, base_url: str | None, blob: bytes) -> str:
    """The key, or PROVIDER_KEY_UNREADABLE when the secrets key is missing or changed, or the row was altered."""
    try:
        if blob[:1] != _VERSION:
            raise ValueError
        return _cipher().decrypt(blob[1:13], blob[13:], _aad(company_id, provider, base_url)).decode()
    except (SecretsKeyMissing, InvalidTag, ValueError) as exc:
        raise ProviderError("PROVIDER_KEY_UNREADABLE") from exc


def check_key(provider: KeyProvider, api_key: SecretStr) -> str:
    """The key without surrounding whitespace, or 422 PROVIDER_KEY_FORMAT. The key is never part of the error."""
    value = api_key.get_secret_value().strip()
    if not KEY_FORMAT[provider].fullmatch(value):
        hint = "Claude keys start with sk-ant-." if provider == "anthropic" else "Use the key exactly as the service shows it."
        raise Invalid(f"This does not look like an API key for this provider. {hint}", code="PROVIDER_KEY_FORMAT")
    return value


def check_base_url(url: str) -> str:
    """An https:// address (http:// only for localhost) without user name, password, query or fragment, with no
    trailing slash; or 422 PROVIDER_URL_INVALID."""
    value = url.strip().rstrip("/")
    bad = Invalid("Use an https:// address without a user name or password in it (http:// only for localhost).",
                  code="PROVIDER_URL_INVALID")
    if not 8 <= len(value) <= 300 or not re.fullmatch(r"[\x21-\x7e]+", value):
        raise bad
    try:
        parts = urlsplit(value)
        parts.port  # noqa: B018 - raises ValueError for a malformed port
    except ValueError as exc:
        raise bad from exc
    secure = parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in LOCAL_HOSTS)
    if not secure or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
        raise bad
    return value


def save(conn: Connection, company_id: UUID, user_id: UUID, provider: KeyProvider, api_key: str,
         base_url: str | None) -> bool:
    """Store (or replace) the company's key for `provider`. True when a key was replaced."""
    replaced = conn.execute(text("SELECT 1 FROM core.provider_credentials WHERE provider = :p FOR UPDATE"),
                            {"p": provider}).first() is not None
    conn.execute(text(
        "INSERT INTO core.provider_credentials (company_id, provider, ciphertext, last4, base_url, set_by)"
        " VALUES (:c, :p, :ct, :l4, :url, :u)"
        " ON CONFLICT (company_id, provider) DO UPDATE SET ciphertext = EXCLUDED.ciphertext, last4 = EXCLUDED.last4,"
        " base_url = EXCLUDED.base_url, set_by = EXCLUDED.set_by, set_at = now()"
    ), {"c": company_id, "p": provider, "ct": seal(company_id, provider, base_url, api_key), "l4": api_key[-4:],
        "url": base_url, "u": user_id})
    return replaced


def remove(conn: Connection, provider: KeyProvider) -> SavedKey | None:
    """Delete the company's saved key; what it was (last 4, URL), or None when there was none."""
    before = saved_keys(conn).get(provider)
    conn.execute(text("DELETE FROM core.provider_credentials WHERE provider = :p"), {"p": provider})
    return before


def saved_keys(conn: Connection) -> dict[str, SavedKey]:
    """What may be shown about the company's saved keys: never the key itself."""
    rows = conn.execute(text(
        "SELECT k.provider, k.last4, k.base_url, u.display_name AS set_by, k.set_at FROM core.provider_credentials k"
        " JOIN core.users u ON u.id = k.set_by"
    )).all()
    return {r.provider: SavedKey(r.provider, r.last4, r.base_url, r.set_by, r.set_at) for r in rows}


def environment_has(provider: str) -> bool:
    settings = get_settings()
    if provider == "anthropic":
        return settings.anthropic_api_key is not None
    if provider == "openai_compatible":
        return bool(settings.openai_compatible_url and settings.openai_compatible_api_key)
    return False


def resolve(conn: Connection, provider: str) -> Credentials | None:
    """The one resolver every external call uses: the company's saved key, else the environment's, else None.
    Raises PROVIDER_KEY_UNREADABLE when a saved key exists but cannot be decrypted (never falls back silently)."""
    row = conn.execute(text("SELECT company_id, ciphertext, base_url FROM core.provider_credentials WHERE provider = :p"),
                       {"p": provider}).first()
    if row is not None:
        key = unseal(row.company_id, provider, row.base_url, bytes(row.ciphertext))
        return Credentials(SecretStr(key), row.base_url, "saved")
    settings = get_settings()
    if provider == "anthropic" and settings.anthropic_api_key is not None:
        return Credentials(settings.anthropic_api_key, None, "environment")
    if provider == "openai_compatible" and environment_has(provider):
        return Credentials(settings.openai_compatible_api_key, settings.openai_compatible_url.rstrip("/"), "environment")
    return None
