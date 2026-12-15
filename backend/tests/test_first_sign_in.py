"""Sign-in and security: mail domains, temporary passwords that work once, and the first sign-in (own password, then
two-step verification) that every new account goes through."""

import time

from fastapi.testclient import TestClient
from sqlalchemy import text

from abteilo import accounts, mfa
from tests.conftest import department_id, owner_conn

GOOD = "Kettle!Harbor7Lime"


def _client(app) -> TestClient:
    c = TestClient(app)
    c.headers["X-Abteilo-CSRF"] = "1"
    return c


def _code(secret: str) -> str:
    return mfa.code_at(secret, int(time.time()) // mfa.STEP_SECONDS)


def test_new_account_first_sign_in(app, login):
    owner = login("owner@bina.example")
    eng = department_id(owner, "Engineering")
    made = owner.post("/api/admin/accounts", json={"display_name": "Noah Klein", "email": "noah.klein@bina.example",
                                                   "department_id": eng})
    assert made.status_code == 201, made.text
    temp = made.json()["temporary_password"]
    assert len(temp) == 16 and made.json()["account"]["state"] == "waiting"
    assert made.json()["account"]["department"] == "Engineering"

    person = _client(app)
    step = person.post("/api/auth/login", json={"email": "noah.klein@bina.example", "password": temp})
    assert step.status_code == 200 and step.json()["mfa"] == "first"
    challenge = step.json()["challenge"]
    # It works once: a second sign-in with it is refused, with its own reason.
    again = _client(app).post("/api/auth/login", json={"email": "noah.klein@bina.example", "password": temp})
    assert again.status_code == 401 and again.json()["error"]["code"] == "AUTH_TEMPORARY_USED"

    # The server enforces the same rules the page shows.
    for weak, rule in (("Short1!a", "At least 12"), ("noahsKettle!Harbor7", "Not your name"),
                       ("Password!Harbor7x", "common password"), ("Kettle!Haaarbor7", "repeated 3 times")):
        r = person.post("/api/auth/first/password", json={"challenge": challenge, "new_password": weak})
        assert r.status_code == 422 and rule in r.json()["error"]["message"], (weak, r.text)
    r = person.post("/api/auth/first/password", json={"challenge": challenge, "new_password": temp})
    assert r.status_code == 422 and "temporary password" in r.json()["error"]["message"]

    setup = person.post("/api/auth/first/password", json={"challenge": challenge, "new_password": GOOD})
    assert setup.status_code == 200, setup.text
    assert setup.json()["email"] == "noah.klein@bina.example" and setup.json()["otpauth_uri"].startswith("otpauth://")
    done = person.post("/api/auth/mfa/setup/confirm", json={"challenge": challenge, "code": _code(setup.json()["secret"])})
    assert done.status_code == 200, done.text
    assert len(done.json()["recovery_codes"]) == 10 and done.json()["me"]["email"] == "noah.klein@bina.example"
    assert person.get("/api/me").status_code == 200

    # From now on: own password, then a code.
    nxt = _client(app).post("/api/auth/login", json={"email": "noah.klein@bina.example", "password": GOOD})
    assert nxt.status_code == 200 and nxt.json()["mfa"] == "verify"
    state = next(a for a in owner.get("/api/admin/sign-in").json()["accounts"] if a["email"] == "noah.klein@bina.example")
    assert state["state"] == "active" and state["two_step"] is True


def test_unfinished_first_sign_in_and_reset(app, login):
    owner = login("owner@bina.example")
    made = owner.post("/api/admin/accounts", json={"display_name": "Mara Lenz", "email": "mara.lenz@bina.example",
                                                   "department_id": department_id(owner, "Finance")}).json()
    user_id = made["account"]["user_id"]
    with owner_conn() as conn:
        conn.execute(text("UPDATE core.users SET temporary_password_until = now() - interval '1 minute' WHERE id = :u"),
                     {"u": user_id})
    expired = _client(app).post("/api/auth/login", json={"email": "mara.lenz@bina.example",
                                                          "password": made["temporary_password"]})
    assert expired.status_code == 401 and expired.json()["error"]["code"] == "AUTH_TEMPORARY_EXPIRED"

    fresh = owner.post(f"/api/admin/members/{user_id}/temporary-password")
    assert fresh.status_code == 200 and fresh.json()["account"]["state"] == "waiting"
    person = _client(app)
    challenge = person.post("/api/auth/login", json={"email": "mara.lenz@bina.example",
                                                      "password": fresh.json()["temporary_password"]}).json()["challenge"]
    assert person.post("/api/auth/first/password", json={"challenge": challenge, "new_password": GOOD}).status_code == 200
    # She stops before two-step verification: her own password then still leads to the setup, never into the app,
    # even though the company does not require two-step sign-in for everyone.
    step = _client(app).post("/api/auth/login", json={"email": "mara.lenz@bina.example", "password": GOOD})
    assert step.status_code == 200 and step.json()["mfa"] == "setup"
    state = next(a for a in owner.get("/api/admin/sign-in").json()["accounts"] if a["user_id"] == user_id)
    assert state["state"] == "setup"

    # A new temporary password ends the signed-in sessions of an active person and removes their two-step setup.
    lena = login("lena.weber@bina.example")
    lena_id = lena.me["user_id"]
    with owner_conn() as conn:
        conn.execute(text("INSERT INTO core.user_mfa (user_id, secret, confirmed_at) VALUES (:u, :s, now())"),
                     {"u": lena_id, "s": mfa.new_secret()})
    assert owner.post(f"/api/admin/members/{lena_id}/temporary-password").status_code == 200
    assert lena.get("/api/me").status_code == 401
    with owner_conn() as conn:
        assert conn.execute(text("SELECT count(*) FROM core.user_mfa WHERE user_id = :u"), {"u": lena_id}).scalar() == 0
    assert owner.post(f"/api/admin/members/{owner.me['user_id']}/temporary-password").status_code == 403


def test_mail_domains(app, login, monkeypatch):
    owner = login("owner@bina.example")
    eng = department_id(owner, "Engineering")
    refused = owner.post("/api/admin/accounts", json={"display_name": "Ida Roth", "email": "ida@bina-labs.de",
                                                      "department_id": eng})
    assert refused.status_code == 422 and "not on a verified company domain (bina.example)" in refused.json()["error"]["message"]

    assert owner.post("/api/admin/mail-domains", json={"domain": "not a domain", "provider": "Google Workspace"}).status_code == 422
    added = owner.post("/api/admin/mail-domains", json={"domain": "Bina-Labs.de", "provider": "Google Workspace"})
    assert added.status_code == 201 and added.json()["status"] == "pending" and added.json()["domain"] == "bina-labs.de"
    assert owner.post("/api/admin/mail-domains", json={"domain": "bina-labs.de",
                                                       "provider": "Google Workspace"}).status_code == 409
    domain_id, token = added.json()["id"], added.json()["verify_token"]

    monkeypatch.setattr(accounts, "lookup_txt", lambda domain: ["v=spf1 -all"])
    missing = owner.post(f"/api/admin/mail-domains/{domain_id}/check")
    assert missing.status_code == 409 and missing.json()["error"]["code"] == "DOMAIN_NOT_VERIFIED"
    monkeypatch.setattr(accounts, "lookup_txt", lambda domain: ["v=spf1 -all", token] if domain == "bina-labs.de" else [])
    assert owner.post(f"/api/admin/mail-domains/{domain_id}/check").json()["status"] == "verified"
    assert owner.post("/api/admin/accounts", json={"display_name": "Ida Roth", "email": "ida@bina-labs.de",
                                                   "department_id": eng}).status_code == 201

    settings = owner.get("/api/admin/sign-in").json()
    main = next(d for d in settings["domains"] if d["domain"] == "bina.example")
    assert main["people"] > 1 and settings["rules"]["temporary_hours"] == 72
    in_use = owner.post(f"/api/admin/mail-domains/{main['id']}/remove")
    assert in_use.status_code == 409 and in_use.json()["error"]["code"] == "DOMAIN_IN_USE"
    spare = owner.post("/api/admin/mail-domains", json={"domain": "spare.example", "provider": "Another mail server"}).json()
    # A reserved test domain has no DNS at all: outside production it counts as proved without a lookup.
    monkeypatch.setattr(accounts, "lookup_txt", lambda domain: [])
    assert owner.post(f"/api/admin/mail-domains/{spare['id']}/check").json()["status"] == "verified"
    assert owner.post(f"/api/admin/mail-domains/{spare['id']}/remove").status_code == 204
    assert all(d["domain"] != "spare.example" for d in owner.get("/api/admin/sign-in").json()["domains"])

    lena = login("lena.weber@bina.example")
    assert lena.get("/api/admin/sign-in").status_code == 403
    assert lena.post("/api/admin/mail-domains", json={"domain": "x.example", "provider": "Google Workspace"}).status_code == 403
