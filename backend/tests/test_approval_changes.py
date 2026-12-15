"""Approval changes (docs/APPROVAL_CHANGES_DESIGN.md): revoke, supersede, signing exceptions."""

import threading

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.conftest import department_id, owner_conn, user_id

OWNER, JONAS, SARA = "owner@bina.example", "jonas.becker@bina.example", "sara.koch@bina.example"
FINANCE = {"name": "Finance review", "approver": "finance"}
LEAD = {"name": "Lead sign-off", "approver": "department_lead", "min_amount_cents": 200_000}
REASON = "Order not placed yet; project scope changed."


def _request(client, dept, title, cents, supersedes=None):
    return client.post("/api/purchase-requests", json={"department_id": dept, "title": title, "justification": "Test",
                                                       "amount_cents": cents, "period": "2026-Q4", "supersedes_id": supersedes})


def _decide(client, fin, rid, decision="approve"):
    return client.post(f"/api/finance/{fin}/purchase-requests/{rid}/decision", json={"decision": decision})


def _revoke(client, fin, rid, reason=REASON):
    return client.post(f"/api/finance/{fin}/purchase-requests/{rid}/revoke", json={"reason": reason})


def test_revocation_frees_the_budget_keeps_the_approval_and_happens_once(login):
    jonas, sara = login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    big = _request(jonas, eng, "Climate chamber", 4_900_000).json()          # 49,000 of the 50,000 budget
    assert _decide(sara, fin, big["id"]).json()["status"] == "approved"
    other = _request(jonas, eng, "Test rig", 3_000_000).json()
    assert _decide(sara, fin, other["id"]).status_code == 409                   # would overspend
    assert _revoke(sara, fin, other["id"]).status_code == 409                   # only approved requests

    barrier, results = threading.Barrier(2), []

    def revoke() -> None:
        barrier.wait()
        results.append(_revoke(sara, fin, big["id"]).status_code)

    threads = [threading.Thread(target=revoke) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [200, 409]                                          # revoked exactly once
    revoked = next(r for r in jonas.get("/api/purchase-requests/mine").json() if r["id"] == big["id"])
    assert revoked["status"] == "revoked" and revoked["revoke_reason"] == REASON
    assert revoked["decided_by"] == str(user_id(SARA))                           # the original approval stays
    assert _decide(sara, fin, other["id"]).json()["status"] == "approved"         # the budget is free again
    with owner_conn() as conn, pytest.raises(DBAPIError):                         # the requester never revokes
        conn.execute(text("UPDATE core.purchase_requests SET status = 'revoked', revoked_by = requested_by,"
                          " revoked_at = now(), revoke_reason = 'by the requester' WHERE id = :id"), {"id": other["id"]})


def test_a_superseding_request_replaces_the_old_one_in_one_step(login):
    jonas, sara = login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    old = _request(jonas, eng, "Cooling module", 4_900_000).json()
    assert _request(jonas, eng, "Too early", 100_000, supersedes=old["id"]).status_code == 422   # not approved yet
    assert _decide(sara, fin, old["id"]).json()["status"] == "approved"
    # 49,900 fits only because the old 49,000 is freed by the same approval.
    new = _request(jonas, eng, "Cooling module and sensors", 4_990_000, supersedes=old["id"])
    assert new.status_code == 201 and new.json()["supersedes_title"] == "Cooling module"
    second = _request(jonas, eng, "Another replacement", 100_000, supersedes=old["id"])
    assert second.status_code == 409 and second.json()["error"]["code"] == "SUPERSEDE_TAKEN"

    assert _decide(sara, fin, new.json()["id"]).json()["status"] == "approved"
    mine = {r["id"]: r for r in jonas.get("/api/purchase-requests/mine").json()}
    assert mine[old["id"]]["status"] == "revoked" and new.json()["id"] in mine[old["id"]]["revoke_reason"]
    assert mine[old["id"]]["superseded_by_id"] == new.json()["id"]


def test_a_replacement_is_refused_when_the_old_request_was_revoked_first(login):
    jonas, sara = login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    old = _request(jonas, eng, "Oscilloscope", 300_000).json()
    _decide(sara, fin, old["id"])
    new = _request(jonas, eng, "Oscilloscope and probes", 350_000, supersedes=old["id"]).json()
    assert _revoke(sara, fin, old["id"]).status_code == 200
    refused = _decide(sara, fin, new["id"])
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "SUPERSEDED_NOT_APPROVED"


def test_a_signing_exception_allows_a_second_stage_only_within_its_limits(login):
    owner, jonas, sara = login(OWNER), login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    with owner_conn() as conn:   # Sara also leads Engineering: she holds both stages' permissions
        conn.execute(text("INSERT INTO core.role_assignments (id, company_id, user_id, role_code, department_id, granted_by)"
                          " VALUES (gen_random_uuid(), core.current_company_id(), :u, 'department_lead', :d, :o)"),
                     {"u": user_id(SARA), "d": eng, "o": user_id(OWNER)})
    sara = login(SARA)
    assert owner.put("/api/workflows/purchase-review/draft", json={"definition": {"stages": [FINANCE, LEAD]}}).status_code == 200
    assert owner.post("/api/workflows/purchase-review/publish").status_code == 200

    def both_stages(cents):
        pr = _request(jonas, eng, f"Item {cents}", cents).json()
        assert _decide(sara, fin, pr["id"]).status_code == 200
        return sara.post(f"/api/purchase-requests/{pr['id']}/stage-decision", json={"decision": "approve"})

    assert both_stages(300_000).json()["error"]["code"] == "WORKFLOW_SECOND_SIGNATURE"        # no exception
    grant = {"user_id": str(user_id(SARA)), "max_amount_cents": 500_000, "days": 30, "reason": "Two-person finance team"}
    assert sara.post("/api/admin/signing-exceptions", json=grant).status_code == 403          # owner only
    to_self = {**grant, "user_id": str(user_id(OWNER))}
    assert owner.post("/api/admin/signing-exceptions", json=to_self).status_code == 403       # never to oneself
    granted = owner.post("/api/admin/signing-exceptions", json=grant)
    assert granted.status_code == 201
    exception_id = granted.json()[0]["id"]

    assert both_stages(400_000).json()["status"] == "approved"                                 # within the limit
    assert both_stages(600_000).status_code == 403                                             # above the limit
    assert owner.get("/api/admin/signing-exceptions").json()[0]["signatures"] == 1              # flagged for review

    with owner_conn() as conn:                                                                 # expired
        conn.execute(text("UPDATE core.signing_exceptions SET granted_at = now() - interval '40 days',"
                          " expires_at = now() - interval '1 day' WHERE id = :id"), {"id": exception_id})
    assert both_stages(300_000).status_code == 403
    with owner_conn() as conn:
        conn.execute(text("UPDATE core.signing_exceptions SET granted_at = now(), expires_at = now() + interval '1 day'"
                          " WHERE id = :id"), {"id": exception_id})
    assert owner.post(f"/api/admin/signing-exceptions/{exception_id}/revoke").status_code == 200  # revoked
    assert both_stages(300_000).status_code == 403
    assert owner.post(f"/api/admin/signing-exceptions/{exception_id}/revoke").status_code == 409


def test_downgrade_stops_instead_of_discarding_revocations(login):
    from tests.conftest import _alembic, clear_for_old_schema

    jonas, sara = login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    pr = _request(jonas, eng, "Sensor kit", 100_000).json()
    _decide(sara, fin, pr["id"])
    _revoke(sara, fin, pr["id"])
    clear_for_old_schema()
    with pytest.raises(RuntimeError, match="revoked or superseding"):
        _alembic("downgrade", "0013")
    assert next(r for r in jonas.get("/api/purchase-requests/mine").json() if r["id"] == pr["id"])["status"] == "revoked"
