"""Two-step sign-in: authenticator-app codes (TOTP, RFC 6238) and one-time recovery codes.

Standard library only. A code is accepted for its 30-second step and one step either side (clock drift), and
never twice: the person's row is locked and `last_step` must grow. Recovery codes are random, shown once, stored
as SHA-256 hashes and usable once each.
"""

import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote
from uuid import UUID

from sqlalchemy import Connection, text

STEP_SECONDS = 30
DIGITS = 6
WINDOW = 1
RECOVERY_CODES = 10


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode()          # 32 characters, A-Z and 2-7


def code_at(secret: str, step: int) -> str:
    """HOTP (RFC 4226) of a time step: what the authenticator app shows."""
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10 ** DIGITS).zfill(DIGITS)


def setup_uri(secret: str, email: str, issuer: str = "Abteilo") -> str:
    """What the authenticator app scans or imports."""
    return f"otpauth://totp/{quote(issuer)}:{quote(email)}?secret={secret}&issuer={quote(issuer)}&digits={DIGITS}&period={STEP_SECONDS}"


def _hash(code: str) -> bytes:
    return hashlib.sha256(code.replace("-", "").strip().lower().encode()).digest()


def new_recovery_codes(conn: Connection, user_id: UUID) -> list[str]:
    """Replace the person's recovery codes; the plain codes are returned once and never stored."""
    codes = [f"{secrets.token_hex(4)}-{secrets.token_hex(4)}" for _ in range(RECOVERY_CODES)]
    conn.execute(text("DELETE FROM core.mfa_recovery_codes WHERE user_id = :u"), {"u": user_id})
    for code in codes:
        conn.execute(text("INSERT INTO core.mfa_recovery_codes (user_id, code_hash) VALUES (:u, :h)"),
                     {"u": user_id, "h": _hash(code)})
    return codes


def check(conn: Connection, user_id: UUID, code: str, *, allow_recovery: bool = True, confirmed: bool = True) -> bool:
    """True when `code` is the person's current authenticator code (not used before) or an unused recovery code."""
    row = conn.execute(text("SELECT secret, last_step FROM core.user_mfa WHERE user_id = :u"
                            " AND (confirmed_at IS NOT NULL) = :c FOR UPDATE"), {"u": user_id, "c": confirmed}).first()
    if row is None:
        return False
    digits = code.strip().replace(" ", "")
    if digits.isdigit() and len(digits) == DIGITS:
        now = int(time.time()) // STEP_SECONDS
        for step in range(now - WINDOW, now + WINDOW + 1):
            if step > row.last_step and hmac.compare_digest(code_at(row.secret, step), digits):
                conn.execute(text("UPDATE core.user_mfa SET last_step = :s WHERE user_id = :u"), {"s": step, "u": user_id})
                return True
        return False
    if not allow_recovery:
        return False
    used = conn.execute(text("UPDATE core.mfa_recovery_codes SET used_at = now()"
                             " WHERE user_id = :u AND code_hash = :h AND used_at IS NULL RETURNING 1"),
                        {"u": user_id, "h": _hash(code)}).first()
    return used is not None
