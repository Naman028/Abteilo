"""Password hashing, login throttling and server-side sessions."""

import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from sqlalchemy import Connection, text

from abteilo import audit, mfa
from abteilo.authz import Principal, load_grants
from abteilo.config import get_settings
from abteilo.db import transaction
from abteilo.errors import AppError, AuthRequired, Conflict, Invalid, InvalidCredentials, RateLimited

_hasher = PasswordHasher()
_DUMMY_HASH = _hasher.hash("timing-equaliser-not-a-password")

MIN_PASSWORD_LENGTH = 12


def hash_password(password: str) -> str:
    """Hash a password with the configured password hasher (Argon2)."""
    if not (MIN_PASSWORD_LENGTH <= len(password) <= 256):
        raise ValueError("password length out of bounds")
    return _hasher.hash(password)


def _verify(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerificationError, InvalidHashError):
        return False


def _email_hash(email: str) -> bytes:
    return hashlib.sha256(email.strip().lower().encode()).digest()


def _token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def _client_hash(client: str | None) -> bytes | None:
    return hashlib.sha256(client.encode()).digest() if client else None


def _throttled(conn: Connection, email_hash: bytes, client_hash: bytes | None) -> bool:
    """Too many recent failures for this email from this client. Only that person, from that address, waits: other
    people behind the same address (an office, a proxy) are never affected, and a guesser elsewhere cannot lock the
    real person out. Attempts for one email are serialised first (a lock held until the transaction ends), so a burst
    of parallel guesses is counted one by one instead of all reading the same count."""
    settings = get_settings()
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(encode(:e, 'hex'), 0))"), {"e": email_hash})
    window_start = datetime.now(UTC) - timedelta(minutes=settings.login_window_minutes)
    failures = conn.execute(
        text("SELECT count(*) FROM core.login_failures"
             " WHERE email_hash = :e AND client_hash IS NOT DISTINCT FROM :c AND occurred_at > :t"),
        {"e": email_hash, "c": client_hash, "t": window_start},
    ).scalar_one()
    return failures >= settings.login_max_failures


def _record_failure(conn: Connection, email_hash: bytes, client_hash: bytes | None) -> None:
    conn.execute(text("INSERT INTO core.login_failures (email_hash, client_hash) VALUES (:e, :c)"),
                 {"e": email_hash, "c": client_hash})


@dataclass(frozen=True)
class NewSession:
    token: str
    expires_at: datetime
    company_id: UUID
    user_id: UUID


CHALLENGE_MINUTES = 5


@dataclass(frozen=True)
class MfaChallenge:
    """The step between a correct password and a session: an authenticator code is needed ('verify'), or the
    company requires two-step sign-in and the person has to set it up first ('setup')."""
    token: str
    purpose: str


class MfaFailed(AppError):
    status_code, code, message = 401, "AUTH_MFA_FAILED", "The code is not correct, or this sign-in has expired. Sign in again."


class TemporaryPasswordExpired(AppError):
    status_code, code, message = (401, "AUTH_TEMPORARY_EXPIRED",
                                  "This temporary password has expired. Ask your administrator for a new one.")


class TemporaryPasswordUsed(AppError):
    status_code, code, message = (401, "AUTH_TEMPORARY_USED",
                                  "This temporary password was already used. Ask your administrator for a new one.")


TEMPORARY_PASSWORD_HOURS = 72
FIRST_SIGN_IN_MINUTES = 30

# Temporary passwords: every kind of character, no look-alikes (0/O, 1/l/I).
_TEMP_SETS = ("ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!#%&*?+=")


def new_temporary_password() -> str:
    """16 random characters with at least one of each kind, for an administrator to hand over in person."""
    everything = "".join(_TEMP_SETS)
    while True:
        chars = [secrets.choice(s) for s in _TEMP_SETS] + [secrets.choice(everything) for _ in range(12)]
        secrets.SystemRandom().shuffle(chars)
        # The person's own password may not repeat a character 3 times; the temporary one does not either.
        if not any(chars[i] == chars[i + 1] == chars[i + 2] for i in range(len(chars) - 2)):
            return "".join(chars)


def set_temporary_password(conn: Connection, user_id: UUID) -> tuple[str, datetime]:
    """Replace the person's password with a new temporary one; they set their own password and two-step verification
    again at the next sign-in. The caller signs them out and records the audit entry."""
    password = new_temporary_password()
    until = datetime.now(UTC) + timedelta(hours=TEMPORARY_PASSWORD_HOURS)
    conn.execute(text("UPDATE core.users SET password_hash = :h, temporary_password_until = :t,"
                      " temporary_password_used_at = NULL, setup_pending = true WHERE id = :u"),
                 {"h": hash_password(password), "t": until, "u": user_id})
    return password, until


_COMMON = ("password", "passwort", "123456", "qwerty", "letmein", "welcome", "abteilo", "admin", "iloveyou", "monkey",
           "dragon", "sunshine", "football", "summer", "winter", "company")
PASSWORD_RULES = (
    "At least 12 characters",
    "An uppercase letter (A to Z)",
    "A lowercase letter (a to z)",
    "A number (0 to 9)",
    "A symbol, for example ! ? # % & *",
    "Not your name or email",
    "Not a common password or a word like 'password'",
    "No character repeated 3 times in a row",
)


def password_problem(password: str, email: str, display_name: str) -> str | None:
    """The first rule a chosen password breaks, in the words the first-sign-in page shows; None when it passes."""
    lower = password.lower()
    local = email.split("@")[0].lower()
    names = [n for n in display_name.lower().split() if len(n) > 2]
    squashed = "".join(c for c in lower if c.isalnum())
    checks = (
        len(password) >= MIN_PASSWORD_LENGTH,
        any("A" <= c <= "Z" for c in password),
        any("a" <= c <= "z" for c in password),
        any(c.isdigit() for c in password),
        any(not c.isalnum() and not c.isspace() for c in password),
        local not in lower and not any(n in lower for n in names),
        not any(c in squashed for c in _COMMON),
        not any(password[i] == password[i + 1] == password[i + 2] for i in range(len(password) - 2)),
    )
    return next((rule for rule, ok in zip(PASSWORD_RULES, checks) if not ok), None)


def _new_session(company_id: UUID, user_id: UUID, email_hash: bytes | None = None,
                 client_hash: bytes | None = None) -> NewSession:
    settings = get_settings()
    token = secrets.token_urlsafe(32)
    expires_at = datetime.now(UTC) + timedelta(hours=settings.session_ttl_hours)
    with transaction(company_id, user_id) as conn:
        conn.execute(
            text("INSERT INTO core.sessions (token_hash, user_id, company_id, expires_at) VALUES (:h, :u, :c, :x)"),
            {"h": _token_hash(token), "u": user_id, "c": company_id, "x": expires_at},
        )
        conn.execute(text("UPDATE core.users SET last_login_at = now() WHERE id = :u"), {"u": user_id})
        if email_hash is not None:
            conn.execute(text("DELETE FROM core.login_failures WHERE email_hash = :e AND client_hash IS NOT DISTINCT FROM :c"),
                         {"e": email_hash, "c": client_hash})
        audit.record(conn, company_id, user_id, "auth.login", "user", user_id)
    return NewSession(token, expires_at, company_id, user_id)


def login(email: str, password: str, company_slug: str | None = None,
          client: str | None = None) -> NewSession | MfaChallenge:
    """Check credentials and create a server-side session, or the two-step challenge when the person uses an
    authenticator (or the company requires one). Failures are uniform and throttled per email and client address
    (see ``_throttled``)."""
    settings = get_settings()
    email = email.strip().lower()
    window_start = datetime.now(UTC) - timedelta(minutes=settings.login_window_minutes)
    email_hash, client_hash = _email_hash(email), _client_hash(client)
    with transaction() as conn:
        if _throttled(conn, email_hash, client_hash):
            raise RateLimited()
        user = conn.execute(
            text("SELECT id, password_hash, status, temporary_password_until, setup_pending FROM core.users"
                 " WHERE email = :e"), {"e": email}
        ).first()
        valid = _verify(user.password_hash if user else _DUMMY_HASH, password)
        company_id = _active_company(conn, user.id, company_slug) if user and valid and user.status == "active" else None
        if company_id is None:
            _record_failure(conn, email_hash, client_hash)
            # Prune old throttle rows opportunistically; they are not business data.
            conn.execute(text("DELETE FROM core.login_failures WHERE occurred_at < :t"), {"t": window_start})
    if company_id is None:
        raise InvalidCredentials()

    if user.temporary_password_until is not None:
        return _first_sign_in(company_id, user, email_hash, client_hash)
    with transaction(company_id, user.id) as conn:
        enrolled = conn.execute(text("SELECT 1 FROM core.user_mfa WHERE user_id = :u AND confirmed_at IS NOT NULL"),
                                {"u": user.id}).first() is not None
        required = conn.execute(text("SELECT require_mfa FROM core.company_settings")).scalar()
        if enrolled or required or user.setup_pending:
            # The password was right: its failures are cleared; the code step has its own attempt limit.
            conn.execute(text("DELETE FROM core.login_failures WHERE email_hash = :e AND client_hash IS NOT DISTINCT FROM :c"),
                         {"e": email_hash, "c": client_hash})
            token = secrets.token_urlsafe(32)
            conn.execute(text("INSERT INTO core.mfa_challenges (token_hash, user_id, company_id, purpose, expires_at)"
                              " VALUES (:h, :u, :c, :p, now() + make_interval(mins => :m))"),
                         {"h": _token_hash(token), "u": user.id, "c": company_id,
                          "p": "verify" if enrolled else "setup", "m": CHALLENGE_MINUTES})
            return MfaChallenge(token, "verify" if enrolled else "setup")
    return _new_session(company_id, user.id, email_hash, client_hash)


def _first_sign_in(company_id: UUID, user, email_hash: bytes, client_hash: bytes | None) -> MfaChallenge:
    """A correct temporary password: it is used up now (it works once), and the person gets the step where they
    choose their own password. The update is conditional, so two sign-ins at once cannot both use it."""
    with transaction(company_id, user.id) as conn:
        used = conn.execute(text(
            "UPDATE core.users SET temporary_password_used_at = now() WHERE id = :u AND temporary_password_used_at IS NULL"
            " AND temporary_password_until > now() RETURNING 1"), {"u": user.id}).first()
        if used is None:
            expired = conn.execute(text("SELECT temporary_password_until <= now() FROM core.users WHERE id = :u"),
                                   {"u": user.id}).scalar()
        else:
            conn.execute(text("DELETE FROM core.login_failures WHERE email_hash = :e AND client_hash IS NOT DISTINCT FROM :c"),
                         {"e": email_hash, "c": client_hash})
            token = secrets.token_urlsafe(32)
            conn.execute(text("INSERT INTO core.mfa_challenges (token_hash, user_id, company_id, purpose, expires_at)"
                              " VALUES (:h, :u, :c, 'first', now() + make_interval(mins => :m))"),
                         {"h": _token_hash(token), "u": user.id, "c": company_id, "m": FIRST_SIGN_IN_MINUTES})
            audit.record(conn, company_id, user.id, "auth.temporary_password_used", "user", user.id)
    if used is None:
        raise TemporaryPasswordExpired() if expired else TemporaryPasswordUsed()
    return MfaChallenge(token, "first")


def set_first_password(token: str, password: str) -> tuple[str, str, str]:
    """First sign-in, step 1: the person's own password replaces the temporary one, and two-step setup starts on
    the same challenge. Returns the authenticator secret, its otpauth link and the email it is for."""
    with transaction() as conn:
        ch = _open_challenge(conn, token, "first")
        user = conn.execute(text("SELECT display_name FROM core.users WHERE id = :u"), {"u": ch.user_id}).one()
        problem = password_problem(password, ch.email, user.display_name)
        if problem is None and _verify(conn.execute(text("SELECT password_hash FROM core.users WHERE id = :u"),
                                                    {"u": ch.user_id}).scalar_one(), password):
            problem = "Not the temporary password"
    if problem is not None:
        raise Invalid(f"Your password does not meet this rule: {problem}.", "AUTH_PASSWORD_RULE")
    with transaction() as conn:
        ch = _open_challenge(conn, token, "first")
        conn.execute(text("UPDATE core.users SET password_hash = :h, temporary_password_until = NULL,"
                          " temporary_password_used_at = NULL WHERE id = :u"),
                     {"h": hash_password(password), "u": ch.user_id})
        conn.execute(text("UPDATE core.mfa_challenges SET purpose = 'setup', attempts = 0,"
                          " expires_at = now() + make_interval(mins => :m) WHERE token_hash = :h"),
                     {"h": _token_hash(token), "m": FIRST_SIGN_IN_MINUTES})
        secret = mfa.new_secret()
        conn.execute(text("INSERT INTO core.user_mfa (user_id, secret) VALUES (:u, :s)"
                          " ON CONFLICT (user_id) DO UPDATE SET secret = :s, last_step = 0, confirmed_at = NULL"),
                     {"u": ch.user_id, "s": secret})
    with transaction(ch.company_id, ch.user_id) as conn:
        audit.record(conn, ch.company_id, ch.user_id, "auth.password_set", "user", ch.user_id)
    return secret, mfa.setup_uri(secret, ch.email), ch.email


def _open_challenge(conn: Connection, token: str, purpose: str):
    """The unexpired, unused challenge with attempts left, locked; MfaFailed otherwise."""
    row = conn.execute(text(
        "SELECT ch.user_id, ch.company_id, u.email FROM core.mfa_challenges ch JOIN core.users u ON u.id = ch.user_id"
        " WHERE ch.token_hash = :h AND ch.purpose = :p AND ch.used_at IS NULL AND ch.expires_at > now()"
        " AND ch.attempts < 5 AND u.status = 'active' FOR UPDATE OF ch"),
        {"h": _token_hash(token or ""), "p": purpose}).first()
    if row is None:
        raise MfaFailed()
    return row


def _finish_challenge(token: str, purpose: str, code: str, on_success) -> tuple[UUID, UUID, object]:
    """Check `code` for the challenge; a wrong code uses one of its 5 attempts (committed even though sign-in fails)."""
    with transaction() as conn:
        ch = _open_challenge(conn, token, purpose)
        result = on_success(conn, ch) if mfa.check(conn, ch.user_id, code, allow_recovery=purpose == "verify",
                                                    confirmed=purpose == "verify") else None
        if result is None:
            conn.execute(text("UPDATE core.mfa_challenges SET attempts = attempts + 1 WHERE token_hash = :h"),
                         {"h": _token_hash(token)})
        else:
            conn.execute(text("UPDATE core.mfa_challenges SET used_at = now() WHERE token_hash = :h"), {"h": _token_hash(token)})
    if result is None:
        raise MfaFailed()
    return ch.company_id, ch.user_id, result


def verify_mfa(token: str, code: str) -> NewSession:
    """Second step: an authenticator or recovery code turns the challenge into a session."""
    company_id, user_id, _ = _finish_challenge(token, "verify", code, lambda conn, ch: True)
    return _new_session(company_id, user_id)


def start_mfa_setup(token: str) -> tuple[str, str]:
    """For a company that requires two-step sign-in: a new authenticator secret for the person to add to their app."""
    with transaction() as conn:
        ch = _open_challenge(conn, token, "setup")
        secret = mfa.new_secret()
        conn.execute(text("INSERT INTO core.user_mfa (user_id, secret) VALUES (:u, :s)"
                          " ON CONFLICT (user_id) DO UPDATE SET secret = :s, last_step = 0 WHERE core.user_mfa.confirmed_at IS NULL"),
                     {"u": ch.user_id, "s": secret})
    return secret, mfa.setup_uri(secret, ch.email)


def confirm_mfa_setup(token: str, code: str) -> tuple[NewSession, list[str]]:
    """The first code from the app confirms the setup; the session and the one-time recovery codes follow."""
    def confirm(conn: Connection, ch) -> list[str]:
        conn.execute(text("UPDATE core.user_mfa SET confirmed_at = now() WHERE user_id = :u"), {"u": ch.user_id})
        conn.execute(text("UPDATE core.users SET setup_pending = false WHERE id = :u"), {"u": ch.user_id})
        return mfa.new_recovery_codes(conn, ch.user_id)
    company_id, user_id, codes = _finish_challenge(token, "setup", code, confirm)
    with transaction(company_id, user_id) as conn:
        audit.record(conn, company_id, user_id, "auth.mfa_enabled", "user", user_id)
    return _new_session(company_id, user_id), codes


def _active_company(conn: Connection, user_id: UUID, company_slug: str | None) -> UUID | None:
    candidates = conn.execute(
        text("SELECT company_id FROM core.memberships WHERE user_id = :u AND status = 'active' ORDER BY joined_at"),
        {"u": user_id},
    ).scalars().all()
    if company_slug is None:
        return candidates[0] if candidates else None
    # core.companies is tenant-scoped: read each candidate's slug under its own context.
    for cid in candidates:
        conn.execute(text("SELECT set_config('app.company_id', :c, true)"), {"c": str(cid)})
        if conn.execute(text("SELECT slug FROM core.companies WHERE id = :c"), {"c": cid}).scalar() == company_slug:
            return cid
    return None


def resolve_session(token: str | None) -> Principal:
    """The person behind a session token, with fresh grants; 401 when it is missing, expired or revoked."""
    if not token or len(token) > 128:
        raise AuthRequired()
    with transaction() as conn:
        row = conn.execute(
            text(
                "SELECT s.user_id, s.company_id FROM core.sessions s"
                " JOIN core.users u ON u.id = s.user_id"
                " JOIN core.memberships m ON m.company_id = s.company_id AND m.user_id = s.user_id"
                " WHERE s.token_hash = :h AND s.revoked_at IS NULL AND s.expires_at > now()"
                " AND s.last_seen_at > now() - make_interval(mins => :idle)"
                " AND u.status = 'active' AND m.status = 'active'"
            ),
            {"h": _token_hash(token), "idle": get_settings().session_idle_minutes},
        ).first()
        if row is not None:  # refreshed at most once a minute, so a busy session is not a write per request
            conn.execute(text("UPDATE core.sessions SET last_seen_at = now()"
                              " WHERE token_hash = :h AND last_seen_at < now() - interval '1 minute'"),
                         {"h": _token_hash(token)})
    if row is None:
        raise AuthRequired()
    with transaction(row.company_id, row.user_id) as conn:
        user = conn.execute(
            text("SELECT email, display_name FROM core.users WHERE id = :u"), {"u": row.user_id}
        ).one()
        company_ok = conn.execute(
            text("SELECT status = 'active' FROM core.companies WHERE id = :c"), {"c": row.company_id}
        ).scalar()
        if not company_ok:
            raise AuthRequired()
        grants = load_grants(conn, row.company_id, row.user_id)
    return Principal(row.user_id, row.company_id, user.email, user.display_name, grants)


def revoke_session(token: str) -> None:
    """Revoke one session (sign out)."""
    with transaction() as conn:
        conn.execute(
            text("UPDATE core.sessions SET revoked_at = now() WHERE token_hash = :h AND revoked_at IS NULL"),
            {"h": _token_hash(token)},
        )


def change_own_password(p: Principal, session_token: str, current_password: str, new_password: str,
                        client: str | None = None) -> None:
    """Self-service change. A wrong current password counts toward the login throttle (a stolen session must
    not become a password-guessing oracle). Every other session of the user is signed out; this one stays."""
    email_hash, client_hash = _email_hash(p.email), _client_hash(client)
    with transaction(p.company_id, p.user_id) as conn:
        if _throttled(conn, email_hash, client_hash):
            raise RateLimited()
        stored = conn.execute(text("SELECT password_hash FROM core.users WHERE id = :u"), {"u": p.user_id}).scalar_one()
        valid = _verify(stored, current_password)
        if not valid:
            _record_failure(conn, email_hash, client_hash)
    if not valid:
        raise Invalid("Your current password is incorrect.", "AUTH_CURRENT_PASSWORD_INCORRECT")
    if new_password == current_password:
        raise Invalid("Choose a password that differs from your current one.")
    problem = password_problem(new_password, p.email, p.display_name)
    if problem:
        raise Invalid(f"Your password does not meet this rule: {problem}.", "AUTH_PASSWORD_RULE")
    with transaction(p.company_id, p.user_id) as conn:
        conn.execute(text("UPDATE core.users SET password_hash = :h WHERE id = :u"),
                     {"h": hash_password(new_password), "u": p.user_id})
        conn.execute(text("UPDATE core.sessions SET revoked_at = now()"
                          " WHERE user_id = :u AND revoked_at IS NULL AND token_hash <> :t"),
                     {"u": p.user_id, "t": _token_hash(session_token)})
        audit.record(conn, p.company_id, p.user_id, "auth.password_changed", "user", p.user_id)


def mfa_status(p: Principal) -> dict:
    with transaction(p.company_id, p.user_id) as conn:
        row = conn.execute(text("SELECT confirmed_at IS NOT NULL AS enabled FROM core.user_mfa WHERE user_id = :u"),
                           {"u": p.user_id}).first()
        left = conn.execute(text("SELECT count(*) FROM core.mfa_recovery_codes WHERE user_id = :u AND used_at IS NULL"),
                            {"u": p.user_id}).scalar_one()
        required = conn.execute(text("SELECT require_mfa FROM core.company_settings")).scalar()
    return {"enabled": bool(row and row.enabled), "recovery_codes_left": left, "required": bool(required)}


def begin_own_mfa(p: Principal) -> tuple[str, str]:
    """Self-service setup: a new secret, confirmed by the first code."""
    secret = mfa.new_secret()
    with transaction(p.company_id, p.user_id) as conn:
        done = conn.execute(text("INSERT INTO core.user_mfa (user_id, secret) VALUES (:u, :s)"
                                 " ON CONFLICT (user_id) DO UPDATE SET secret = :s, last_step = 0"
                                 " WHERE core.user_mfa.confirmed_at IS NULL RETURNING 1"),
                            {"u": p.user_id, "s": secret}).first()
        if done is None:
            raise Conflict("Two-step sign-in is already on. Turn it off first to move it to another app.")
    return secret, mfa.setup_uri(secret, p.email)


def confirm_own_mfa(p: Principal, code: str) -> list[str]:
    with transaction(p.company_id, p.user_id) as conn:
        if not mfa.check(conn, p.user_id, code, allow_recovery=False, confirmed=False):
            raise Invalid("That code does not match. Check the time on your phone and try the newest code.",
                          "AUTH_MFA_CODE_INVALID")
        conn.execute(text("UPDATE core.user_mfa SET confirmed_at = now() WHERE user_id = :u"), {"u": p.user_id})
        audit.record(conn, p.company_id, p.user_id, "auth.mfa_enabled", "user", p.user_id)
        return mfa.new_recovery_codes(conn, p.user_id)


# Wrong codes on the signed-in MFA actions count per person, whatever the address: a stolen session must not
# become a code-guessing oracle. Kept in login_failures under a fixed marker in place of the client address.
_MFA_ACTION = _client_hash("mfa-action")


def _own_mfa_code_ok(conn: Connection, p: Principal, code: str, allow_recovery: bool) -> bool:
    """Throttled code check for disable/regenerate. A wrong code is recorded; the caller commits before refusing."""
    email_hash = _email_hash(p.email)
    if _throttled(conn, email_hash, _MFA_ACTION):
        raise RateLimited()
    if mfa.check(conn, p.user_id, code, allow_recovery=allow_recovery):
        return True
    _record_failure(conn, email_hash, _MFA_ACTION)
    return False


def disable_own_mfa(p: Principal, code: str) -> None:
    """Turning it off needs a current code (a stolen session alone cannot: wrong codes are throttled), and is
    refused while the company requires it."""
    with transaction(p.company_id, p.user_id) as conn:
        if conn.execute(text("SELECT require_mfa FROM core.company_settings")).scalar():
            raise Conflict("Your company requires two-step sign-in.")
        ok = _own_mfa_code_ok(conn, p, code, allow_recovery=True)
        if ok:
            clear_mfa(conn, p.user_id)
            audit.record(conn, p.company_id, p.user_id, "auth.mfa_disabled", "user", p.user_id)
    if not ok:
        raise Invalid("That code does not match.", "AUTH_MFA_CODE_INVALID")


def regenerate_recovery_codes(p: Principal, code: str) -> list[str]:
    with transaction(p.company_id, p.user_id) as conn:
        ok = _own_mfa_code_ok(conn, p, code, allow_recovery=False)
        if ok:
            audit.record(conn, p.company_id, p.user_id, "auth.mfa_recovery_codes_renewed", "user", p.user_id)
            codes = mfa.new_recovery_codes(conn, p.user_id)
    if not ok:
        raise Invalid("That code does not match.", "AUTH_MFA_CODE_INVALID")
    return codes


def clear_mfa(conn: Connection, user_id: UUID) -> None:
    """Remove a person's authenticator and recovery codes (turned off, or reset by an administrator)."""
    conn.execute(text("DELETE FROM core.mfa_recovery_codes WHERE user_id = :u"), {"u": user_id})
    conn.execute(text("DELETE FROM core.user_mfa WHERE user_id = :u"), {"u": user_id})


def revoke_user_sessions(conn: Connection, user_id: UUID) -> None:
    """Revoke all sessions of a person, e.g. after a password reset or when disabling the account."""
    conn.execute(
        text("UPDATE core.sessions SET revoked_at = now() WHERE user_id = :u AND revoked_at IS NULL"), {"u": user_id}
    )
