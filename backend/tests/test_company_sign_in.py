"""Company sign-in (Microsoft Entra ID) against a simulated tenant: the test is the identity provider, with its own
signing key, published key set and token endpoint. Checks the whole flow and every refusal."""

import json
import time
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from pydantic import SecretStr

from abteilo import oidc
from abteilo.config import get_settings

ISSUER = "https://login.microsoftonline.com/tenant-1/v2.0"
CLIENT = "abteilo-client-id"
JONAS = "jonas.becker@bina.example"
TENANT_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture()
def tenant(monkeypatch):
    """Configure Abteilo for the simulated tenant and route its HTTP calls to it."""
    s = get_settings()
    for name, value in (("oidc_issuer", ISSUER), ("oidc_client_id", CLIENT), ("oidc_client_secret", SecretStr("secret")),
                        ("public_url", "http://testserver")):
        monkeypatch.setattr(s, name, value)
    oidc._cache.clear()
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(TENANT_KEY.public_key()))
    issued = {"claims": {}}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/.well-known/openid-configuration"):
            return httpx.Response(200, json={"issuer": ISSUER, "authorization_endpoint": "https://login.test/authorize",
                                             "token_endpoint": "https://login.test/token", "jwks_uri": "https://login.test/keys"})
        if request.url.path == "/keys":
            return httpx.Response(200, json={"keys": [{**jwk, "kid": "k1", "use": "sig"}]})
        assert parse_qs(request.content.decode())["client_secret"] == ["secret"]       # the code is redeemed with the secret
        c = issued["claims"]
        token = jwt.encode(c, c.pop("_key", TENANT_KEY), algorithm="RS256", headers={"kid": "k1"})
        return httpx.Response(200, json={"id_token": token})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(oidc.httpx, "get", lambda url, **kw: client.get(url))
    monkeypatch.setattr(oidc.httpx, "post", lambda url, **kw: client.post(url, data=kw["data"]))
    yield issued
    oidc._cache.clear()


def _sign_in(app, tenant, **claims):
    """Run start -> (the tenant signs the person in) -> callback; returns the browser and where it ended up."""
    browser = TestClient(app, follow_redirects=False)
    start = browser.get("/api/auth/oidc/start")
    assert start.status_code == 302
    query = parse_qs(urlparse(start.headers["location"]).query)
    assert query["code_challenge_method"] == ["S256"] and query["client_id"] == [CLIENT]
    now = int(time.time())
    tenant["claims"] = {"iss": ISSUER, "aud": CLIENT, "sub": "entra-subject-1", "iat": now, "exp": now + 600,
                        "nonce": query["nonce"][0], "preferred_username": JONAS} | claims
    back = browser.get("/api/auth/oidc/callback", params={"code": "auth-code", "state": query["state"][0]})
    return browser, back.headers["location"], query["state"][0]


def test_a_member_signs_in_with_the_company_account_and_stays_linked(app, demo, tenant):
    assert TestClient(app).get("/api/auth/providers").json() == {"company_sign_in": True, "label": "Microsoft"}
    browser, where, state = _sign_in(app, tenant)
    assert where == "/" and browser.get("/api/me").json()["email"] == JONAS
    # Later sign-ins follow the stable subject id, whatever e-mail the token carries now.
    browser2, where, _ = _sign_in(app, tenant, preferred_username="renamed@bina.example")
    assert where == "/" and browser2.get("/api/me").json()["email"] == JONAS
    # The state is used once: replaying the callback does not sign in again.
    replay = browser.get("/api/auth/oidc/callback", params={"code": "auth-code", "state": state})
    assert replay.headers["location"].endswith("signin_error=STATE_MISMATCH") or replay.headers["location"].endswith("signin_error=EXPIRED")


@pytest.mark.parametrize("claims, reason", [
    ({"nonce": "not-the-one-we-sent"}, "TOKEN_INVALID"),
    ({"aud": "another-app"}, "TOKEN_INVALID"),
    ({"iss": "https://login.microsoftonline.com/other-tenant/v2.0"}, "TOKEN_INVALID"),
    ({"exp": int(time.time()) - 3600}, "TOKEN_INVALID"),
    ({"_key": OTHER_KEY}, "TOKEN_INVALID"),                             # signed by someone else
    ({"sub": "stranger", "preferred_username": "stranger@elsewhere.example"}, "NOT_A_MEMBER"),
])
def test_tokens_that_do_not_hold_up_are_refused(app, demo, tenant, claims, reason):
    browser, where, _ = _sign_in(app, tenant, **claims)
    assert where == f"/?signin_error={reason}"
    assert browser.get("/api/me").status_code == 401


def test_a_callback_from_another_browser_is_refused(app, demo, tenant):
    start = TestClient(app, follow_redirects=False).get("/api/auth/oidc/start")
    state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
    attacker = TestClient(app, follow_redirects=False)                  # no state cookie: login CSRF
    back = attacker.get("/api/auth/oidc/callback", params={"code": "auth-code", "state": state})
    assert back.headers["location"] == "/?signin_error=STATE_MISMATCH"


def test_without_configuration_there_is_no_company_sign_in(app, demo):
    client = TestClient(app, follow_redirects=False)
    assert client.get("/api/auth/providers").json()["company_sign_in"] is False
    assert client.get("/api/auth/oidc/start").status_code == 404
