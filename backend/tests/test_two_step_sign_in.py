"""Two-step sign-in: RFC 6238 codes, the sign-in challenge, replay and attempt limits, recovery codes, the company
requirement, and the administrator's reset for a lost phone."""

import time

from fastapi.testclient import TestClient
from sqlalchemy import text

from abteilo import mfa
from tests.conftest import PASSWORD, owner_conn, user_id

OWNER, JONAS, LENA = "owner@bina.example", "jonas.becker@bina.example", "lena.weber@bina.example"


def test_codes_match_the_rfc_6238_reference():
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"            # base32 of "12345678901234567890"
    assert mfa.code_at(secret, 59 // 30) == "287082"         # RFC 6238 appendix B, T = 59 s (last 6 digits)
    assert mfa.code_at(secret, 1111111109 // 30) == "081804"


def _client(app):
    c = TestClient(app)
    c.headers["X-Abteilo-CSRF"] = "1"
    return c


def _now_code(secret: str) -> str:
    return mfa.code_at(secret, int(time.time()) // 30)


def test_a_person_turns_it_on_and_then_needs_a_code_once_per_sign_in(app, login):
    jonas = login(JONAS)
    secret = jonas.post("/api/me/mfa/setup").json()["secret"]
    assert jonas.post("/api/me/mfa/confirm", json={"code": "000000"}).status_code == 422
    step_used = int(time.time()) // 30           # one fixed step, so a 30 s boundary cannot make the replay a new code
    recovery = jonas.post("/api/me/mfa/confirm", json={"code": mfa.code_at(secret, step_used)}).json()["recovery_codes"]
    assert len(recovery) == 10 and jonas.get("/api/me/mfa").json()["enabled"] is True

    fresh = _client(app)
    step = fresh.post("/api/auth/login", json={"email": JONAS, "password": PASSWORD}).json()
    assert step["mfa"] == "verify" and "user_id" not in step            # password alone gives no session
    assert fresh.get("/api/me").status_code == 401
    replay = fresh.post("/api/auth/mfa", json={"challenge": step["challenge"], "code": mfa.code_at(secret, step_used)})
    assert replay.status_code == 401                                    # the confirm already used this step's code
    used = fresh.post("/api/auth/mfa", json={"challenge": step["challenge"], "code": recovery[0]})
    assert used.status_code == 200 and fresh.get("/api/me").status_code == 200

    again = _client(app)
    step = again.post("/api/auth/login", json={"email": JONAS, "password": PASSWORD}).json()
    assert again.post("/api/auth/mfa", json={"challenge": step["challenge"], "code": recovery[0]}).status_code == 401  # once only
    for _ in range(4):
        again.post("/api/auth/mfa", json={"challenge": step["challenge"], "code": "123456"})
    # Five wrong attempts used: even a correct recovery code no longer opens this challenge.
    assert again.post("/api/auth/mfa", json={"challenge": step["challenge"], "code": recovery[1]}).status_code == 401


def test_the_company_requirement_and_the_administrators_reset(app, login):
    owner = login(OWNER)
    settings = owner.get("/api/admin/settings").json()
    assert owner.put("/api/admin/settings", json={"chat_retention_days": settings["chat_retention_days"],
                                                  "external_ai_enabled": False, "require_mfa": True}).json()["require_mfa"]
    lena = _client(app)
    step = lena.post("/api/auth/login", json={"email": LENA, "password": PASSWORD}).json()
    assert step["mfa"] == "setup"
    secret = lena.post("/api/auth/mfa/setup", json={"challenge": step["challenge"]}).json()["secret"]
    done = lena.post("/api/auth/mfa/setup/confirm", json={"challenge": step["challenge"], "code": _now_code(secret)})
    assert done.status_code == 200 and len(done.json()["recovery_codes"]) == 10
    assert lena.post("/api/me/mfa/disable", json={"code": "123456"}).status_code == 409   # required by the company

    assert owner.post(f"/api/admin/members/{user_id(LENA)}/mfa/reset").status_code == 204
    assert lena.get("/api/me").status_code == 401                       # signed out everywhere
    with owner_conn() as conn:
        assert conn.execute(text("SELECT count(*) FROM core.user_mfa WHERE user_id = :u"), {"u": user_id(LENA)}).scalar() == 0
    assert _client(app).post("/api/auth/login", json={"email": LENA, "password": PASSWORD}).json()["mfa"] == "setup"


def test_a_signed_in_session_cannot_guess_the_code_to_turn_it_off(login):
    jonas = login(JONAS)
    secret = jonas.post("/api/me/mfa/setup").json()["secret"]
    recovery = jonas.post("/api/me/mfa/confirm", json={"code": _now_code(secret)}).json()["recovery_codes"]
    for _ in range(5):                                        # wrong codes count, although each request fails
        assert jonas.post("/api/me/mfa/disable", json={"code": "not-a-code"}).status_code == 422
    # The limit is reached: a correct recovery code is refused too, on both actions, and MFA stays on.
    assert jonas.post("/api/me/mfa/disable", json={"code": recovery[0]}).status_code == 429
    assert jonas.post("/api/me/mfa/recovery-codes", json={"code": "000000"}).status_code == 429
    assert jonas.get("/api/me/mfa").json()["enabled"] is True
