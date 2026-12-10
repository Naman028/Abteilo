"""Purchase-review workflows: stage routing, separation of duties, version pinning and immutability."""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.conftest import department_id, owner_conn, user_id

OWNER, LENA, JONAS, SARA, MILA = ("owner@bina.example", "lena.weber@bina.example", "jonas.becker@bina.example",
                                  "sara.koch@bina.example", "mila.hoffmann@bina.example")
FINANCE = {"name": "Finance review", "approver": "finance"}
LEAD = {"name": "Lead sign-off", "approver": "department_lead", "min_amount_cents": 200_000}
OWNER_STAGE = {"name": "Owner sign-off", "approver": "owner", "min_amount_cents": 1_000_000}


def _publish(owner, stages, notes=""):
    assert owner.put("/api/workflows/purchase-review/draft", json={"definition": {"stages": stages}, "notes": notes}).status_code == 200
    r = owner.post("/api/workflows/purchase-review/publish")
    assert r.status_code == 200, r.text
    return r.json()


def _request(client, dept, title, cents):
    r = client.post("/api/purchase-requests", json={"department_id": dept, "title": title, "justification": "Test",
                                                    "amount_cents": cents, "period": "2026-Q4"})
    assert r.status_code == 201, r.text
    return r.json()


def _finance(client, fin, rid, decision="approve"):
    return client.post(f"/api/finance/{fin}/purchase-requests/{rid}/decision", json={"decision": decision})


def test_stages_apply_by_amount_and_each_waits_for_its_approver(login):
    owner, lena, jonas, sara = login(OWNER), login(LENA), login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    _publish(owner, [FINANCE, LEAD, OWNER_STAGE])

    small = _request(jonas, eng, "Cables", 50_000)            # finance only
    assert small["stage_count"] == 1 and small["stage_name"] == "Finance review"
    assert _finance(sara, fin, small["id"]).json()["status"] == "approved"

    big = _request(jonas, eng, "Oscilloscope", 300_000)       # finance, then lead
    assert big["stage_count"] == 2
    after_finance = _finance(sara, fin, big["id"]).json()
    assert after_finance["status"] == "submitted" and after_finance["stage_name"] == "Lead sign-off"
    # Finance cannot decide the lead stage; the lead sees it in their queue and decides it.
    again = _finance(sara, fin, big["id"])
    assert again.status_code == 403 and again.json()["error"]["code"] == "WORKFLOW_NOT_YOUR_STAGE"
    assert [r["request"]["id"] for r in lena.get("/api/workflows/my-decisions").json()] == [big["id"]]
    done = lena.post(f"/api/purchase-requests/{big['id']}/stage-decision", json={"decision": "approve", "note": "ok"})
    assert done.status_code == 200 and done.json()["status"] == "approved"
    assert [e["action"] for e in done.json()["events"]] == ["approved", "approved"]
    assert lena.get("/api/workflows/my-decisions").json() == []
    # Once signed it leaves her queue but stays on her record; it is not on the record of someone who never signed.
    signed = lena.get("/api/workflows/my-signatures").json()
    assert [(r["request"]["id"], r["run"]["status"]) for r in signed] == [(big["id"], "approved")]
    assert jonas.get("/api/workflows/my-signatures").json() == []


def test_one_person_signs_one_stage_and_any_stage_can_reject(login):
    owner, jonas, sara = login(OWNER), login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    with owner_conn() as conn:   # Sara also leads Engineering: she holds both stages' permissions
        conn.execute(text("INSERT INTO core.role_assignments (id, company_id, user_id, role_code, department_id, granted_by)"
                          " VALUES (gen_random_uuid(), core.current_company_id(), :u, 'department_lead', :d, :o)"),
                     {"u": user_id(SARA), "d": eng, "o": user_id(OWNER)})
    sara = login(SARA)
    _publish(owner, [FINANCE, LEAD])
    pr = _request(jonas, eng, "Signal generator", 400_000)
    assert _finance(sara, fin, pr["id"]).status_code == 200
    second = sara.post(f"/api/purchase-requests/{pr['id']}/stage-decision", json={"decision": "approve"})
    assert second.status_code == 403 and second.json()["error"]["code"] == "WORKFLOW_SECOND_SIGNATURE"
    # Rejecting is not a second signature: the lead stage may end the request.
    rejected = sara.post(f"/api/purchase-requests/{pr['id']}/stage-decision", json={"decision": "reject", "note": "No"})
    assert rejected.json()["status"] == "rejected"
    assert next(r for r in jonas.get("/api/purchase-requests/mine").json() if r["id"] == pr["id"])["status"] == "rejected"


def test_runs_keep_their_version_and_unpublishing_restores_the_single_decision(login):
    owner, lena, jonas, sara = login(OWNER), login(LENA), login(JONAS), login(SARA)
    eng, fin = department_id(jonas, "Engineering"), department_id(sara, "Finance")
    _publish(owner, [FINANCE])
    pinned = _request(jonas, eng, "Probe kit", 300_000)
    v2 = _publish(owner, [FINANCE, LEAD], notes="Leads sign above 2,000 EUR")
    assert v2["published"]["version"] == 2 and [v["status"] for v in v2["history"]] == ["published", "retired"]
    assert _finance(sara, fin, pinned["id"]).json()["status"] == "approved"      # v1: finance only
    second = _request(jonas, eng, "Second kit", 300_000)
    assert second["stage_count"] == 2                                            # v2 for new requests

    cancelled = _request(jonas, eng, "Third kit", 300_000)
    jonas.post(f"/api/purchase-requests/{cancelled['id']}/cancel")
    assert jonas.get(f"/api/purchase-requests/{cancelled['id']}/workflow").json()["status"] == "cancelled"

    assert owner.post("/api/workflows/purchase-review/unpublish").status_code == 200
    plain = _request(jonas, eng, "Fourth kit", 300_000)
    assert plain["stage_count"] is None and jonas.get(f"/api/purchase-requests/{plain['id']}/workflow").json() is None
    _finance(sara, fin, second["id"])                                            # the v2 run continues to the lead
    assert [r["request"]["title"] for r in lena.get("/api/workflows/my-decisions").json()] == ["Second kit"]
    assert len(owner.get("/api/workflows/runs").json()) == 3


def test_configuration_is_validated_owner_only_and_runs_are_private(login):
    owner, jonas, mila = login(OWNER), login(JONAS), login(MILA)
    no_finance = owner.put("/api/workflows/purchase-review/draft", json={"definition": {"stages": [LEAD]}})
    assert no_finance.status_code == 422
    finance_above_threshold = {**FINANCE, "min_amount_cents": 100}
    assert owner.put("/api/workflows/purchase-review/draft",
                     json={"definition": {"stages": [finance_above_threshold]}}).status_code == 422
    assert jonas.put("/api/workflows/purchase-review/draft", json={"definition": {"stages": [FINANCE]}}).status_code == 403
    assert jonas.get("/api/workflows/runs").status_code == 403
    assert owner.post("/api/workflows/purchase-review/publish").status_code == 409   # nothing to publish
    _publish(owner, [FINANCE])
    pr = _request(jonas, department_id(jonas, "Engineering"), "Bench PSU", 30_000)
    assert jonas.get(f"/api/purchase-requests/{pr['id']}/workflow").status_code == 200
    assert mila.get(f"/api/purchase-requests/{pr['id']}/workflow").status_code == 404   # HR is not involved


def test_published_versions_and_run_history_cannot_be_rewritten(login):
    owner, jonas, sara = login(OWNER), login(JONAS), login(SARA)
    _publish(owner, [FINANCE])
    pr = _request(jonas, department_id(jonas, "Engineering"), "Logic analyser", 60_000)
    _finance(sara, department_id(sara, "Finance"), pr["id"])
    from abteilo.db import transaction

    with pytest.raises(DBAPIError, match="immutable"), transaction(owner.me["company_id"], user_id(OWNER)) as conn:
        conn.execute(text("UPDATE core.workflow_versions SET definition = '{\"stages\": []}' WHERE status = 'published'"))
    with pytest.raises(DBAPIError, match="permission denied"), transaction(owner.me["company_id"], user_id(OWNER)) as conn:
        conn.execute(text("UPDATE core.workflow_run_events SET note = 'edited'"))
    with pytest.raises(DBAPIError, match="permission denied"), transaction(owner.me["company_id"], user_id(OWNER)) as conn:
        conn.execute(text("UPDATE core.workflow_runs SET stages = '[]'"))
