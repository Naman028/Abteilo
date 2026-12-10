"""Company sign-in with OpenID Connect: Microsoft Entra ID (one tenant), authorization code flow with PKCE.

1. /api/auth/oidc/start stores a one-time state, nonce and PKCE verifier (10 minutes), binds the state to this
   browser with a cookie, and sends the browser to Microsoft.
2. Microsoft signs the person in, with the tenant's own rules (MFA, Conditional Access, disabled accounts).
3. /api/auth/oidc/callback checks the state against the cookie (no login CSRF), redeems the code with the secret
   and the verifier, and verifies the ID token: signature with the tenant's published keys, issuer, audience,
   expiry and nonce. Only then does it look the person up.
4. The company account is linked to an existing, active Abteilo member: by its stable subject id once linked, the
   first time by e-mail. Signing in never creates people; the owner still invites members.

Configured only through environment variables (ABTEILO_OIDC_*); without them the button and routes do not exist.
Errors come back to the sign-in page as stable codes, never provider messages.
"""

import base64
import hashlib
import secrets
import time
from urllib.parse import urlencode

import httpx
import jwt
from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import text

from abteilo import security
from abteilo.config import get_settings
from abteilo.db import transaction
from abteilo.deps import SESSION_COOKIE
from abteilo.errors import NotFound

router = APIRouter(prefix="/api/auth", tags=["auth"])

STATE_COOKIE = "abteilo_oidc"
COOKIE_PATH = "/api/auth/oidc"
LOGIN_MINUTES = 10
LEEWAY_SECONDS = 60
CACHE_SECONDS = 3600
MAX_OPEN_LOGINS = 1000
_cache: dict[str, tuple[float, dict]] = {}


class SignInFailed(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class Providers(BaseModel):
    company_sign_in: bool
    label: str


def configured() -> bool:
    s = get_settings()
    return bool(s.oidc_issuer and s.oidc_client_id and s.oidc_client_secret and s.public_url)


def _get_json(name: str, url: str) -> dict:
    hit = _cache.get(name)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    try:
        response = httpx.get(url, timeout=10)
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise SignInFailed("PROVIDER_UNREACHABLE") from exc
    _cache[name] = (time.monotonic() + CACHE_SECONDS, data)
    return data


def _discovery() -> dict:
    issuer = get_settings().oidc_issuer.rstrip("/")
    doc = _get_json("discovery", f"{issuer}/.well-known/openid-configuration")
    if doc.get("issuer") != issuer:     # a tenant-independent ("common") endpoint would accept any organisation
        raise SignInFailed("PROVIDER_MISCONFIGURED")
    return doc


def _signing_key(kid: str):
    """The tenant's public key for `kid`; the key set is fetched again once when the key is new (rotation)."""
    for attempt in range(2):
        if attempt:
            _cache.pop("jwks", None)
        keys = jwt.PyJWKSet.from_dict(_get_json("jwks", _discovery()["jwks_uri"]))
        for key in keys.keys:
            if key.key_id == kid:
                return key.key
    raise SignInFailed("TOKEN_INVALID")


def _verify(id_token: str, nonce: str) -> dict:
    s = get_settings()
    try:
        header = jwt.get_unverified_header(id_token)
        if header.get("alg") != "RS256":
            raise SignInFailed("TOKEN_INVALID")
        claims = jwt.decode(id_token, key=_signing_key(header.get("kid", "")), algorithms=["RS256"],
                            audience=s.oidc_client_id, issuer=s.oidc_issuer.rstrip("/"), leeway=LEEWAY_SECONDS,
                            options={"require": ["exp", "iat", "iss", "aud", "sub", "nonce"]})
    except jwt.PyJWTError as exc:
        raise SignInFailed("TOKEN_INVALID") from exc
    if not secrets.compare_digest(str(claims["nonce"]), nonce):
        raise SignInFailed("TOKEN_INVALID")
    return claims


def _link(claims: dict):
    """The active Abteilo member this company account is: by subject id once linked, the first time by e-mail."""
    issuer = get_settings().oidc_issuer.rstrip("/")
    with transaction() as conn:
        user_id = conn.execute(text("SELECT i.user_id FROM core.user_identities i JOIN core.users u ON u.id = i.user_id"
                                    " WHERE i.issuer = :i AND i.subject = :s AND u.status = 'active'"),
                               {"i": issuer, "s": claims["sub"]}).scalar()
        if user_id is None:
            # Entra's `email` can be set by tenant admins without proof, so it links only when Entra marks the
            # domain owner as verified (optional claim xms_edov). Otherwise the sign-in name (UPN) is used, whose
            # domain the tenant must have verified.
            verified_email = claims.get("email") if claims.get("xms_edov") in (True, "true", "1", 1) else None
            email = str(verified_email or claims.get("preferred_username") or "").strip().lower()
            user_id = conn.execute(text("SELECT id FROM core.users WHERE email = :e AND status = 'active'"),
                                   {"e": email}).scalar() if email else None
            if user_id is None:
                raise SignInFailed("NOT_A_MEMBER")
            if conn.execute(text("SELECT 1 FROM core.user_identities WHERE issuer = :i AND user_id = :u"),
                            {"i": issuer, "u": user_id}).first():
                raise SignInFailed("ALREADY_LINKED")    # this member is linked to a different company account
            conn.execute(text("INSERT INTO core.user_identities (issuer, subject, user_id) VALUES (:i, :s, :u)"),
                         {"i": issuer, "s": claims["sub"], "u": user_id})
        company_id = security._active_company(conn, user_id, None)
    if company_id is None:
        raise SignInFailed("NOT_A_MEMBER")
    return company_id, user_id


@router.get("/providers", response_model=Providers)
def api_providers():
    """Which sign-in options this installation offers (public: the sign-in page asks before anyone signs in)."""
    return Providers(company_sign_in=configured(), label=get_settings().oidc_label)


@router.get("/oidc/start", include_in_schema=False)
def api_oidc_start():
    """Send the browser to the company's identity provider."""
    if not configured():
        raise NotFound()
    s = get_settings()
    try:
        authorize = _discovery()["authorization_endpoint"]
    except SignInFailed as exc:
        return RedirectResponse(f"/?signin_error={exc.code}", status_code=302)
    state, nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    with transaction() as conn:
        conn.execute(text("DELETE FROM core.oidc_logins WHERE expires_at < now()"))
        # Anyone can start a sign-in, so the open ones are capped: storage stays bounded under a flood.
        if conn.execute(text("SELECT count(*) FROM core.oidc_logins")).scalar_one() >= MAX_OPEN_LOGINS:
            return RedirectResponse("/?signin_error=BUSY", status_code=302)
        conn.execute(text("INSERT INTO core.oidc_logins (state_hash, nonce, code_verifier, expires_at)"
                          " VALUES (:h, :n, :v, now() + make_interval(mins => :m))"),
                     {"h": hashlib.sha256(state.encode()).digest(), "n": nonce, "v": verifier, "m": LOGIN_MINUTES})
    query = urlencode({"client_id": s.oidc_client_id, "response_type": "code", "response_mode": "query",
                       "redirect_uri": f"{s.public_url.rstrip('/')}{COOKIE_PATH}/callback", "scope": "openid profile email",
                       "state": state, "nonce": nonce, "code_challenge": challenge, "code_challenge_method": "S256",
                       "prompt": "select_account"})
    response = RedirectResponse(f"{authorize}?{query}", status_code=302)
    # Lax, not Strict: the browser must send it on the top-level return from the provider's site.
    response.set_cookie(STATE_COOKIE, state, max_age=LOGIN_MINUTES * 60, path=COOKIE_PATH, httponly=True,
                        secure=s.cookie_secure, samesite="lax")
    return response


@router.get("/oidc/callback", include_in_schema=False)
def api_oidc_callback(request: Request, code: str | None = None, state: str | None = None, error: str | None = None):
    """Finish the company sign-in and go to the app, or back to the sign-in page with a reason code."""
    try:
        if not configured():
            raise SignInFailed("NOT_CONFIGURED")
        if error:
            raise SignInFailed("PROVIDER_REFUSED")          # cancelled, or refused by the tenant's policies
        cookie = request.cookies.get(STATE_COOKIE, "")
        if not code or not state or len(code) > 4000 or not secrets.compare_digest(state.encode(), cookie.encode()):
            raise SignInFailed("STATE_MISMATCH")
        with transaction() as conn:
            pending = conn.execute(text("DELETE FROM core.oidc_logins WHERE state_hash = :h AND expires_at > now()"
                                        " RETURNING nonce, code_verifier"),
                                   {"h": hashlib.sha256(state.encode()).digest()}).first()
        if pending is None:
            raise SignInFailed("EXPIRED")
        s = get_settings()
        try:
            token = httpx.post(_discovery()["token_endpoint"], timeout=10, data={
                "grant_type": "authorization_code", "code": code, "code_verifier": pending.code_verifier,
                "redirect_uri": f"{s.public_url.rstrip('/')}{COOKIE_PATH}/callback", "client_id": s.oidc_client_id,
                "client_secret": s.oidc_client_secret.get_secret_value()})
        except httpx.HTTPError as exc:
            raise SignInFailed("PROVIDER_UNREACHABLE") from exc
        try:
            id_token = token.json().get("id_token") if token.status_code == 200 else None
        except (ValueError, AttributeError):          # not JSON, or not a JSON object
            id_token = None
        if not isinstance(id_token, str) or not id_token:
            raise SignInFailed("PROVIDER_REFUSED")
        company_id, user_id = _link(_verify(id_token, pending.nonce))
        session = security._new_session(company_id, user_id)
    except SignInFailed as exc:
        response = RedirectResponse(f"/?signin_error={exc.code}", status_code=302)
    else:
        response = RedirectResponse("/", status_code=302)
        response.set_cookie(SESSION_COOKIE, session.token, httponly=True, secure=get_settings().cookie_secure,
                            samesite="strict", max_age=get_settings().session_ttl_hours * 3600, path="/")
    response.delete_cookie(STATE_COOKIE, path=COOKIE_PATH)
    return response
