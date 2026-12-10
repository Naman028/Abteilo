"""Business rules that keep records consistent under repeated and concurrent requests.

Each test protects one rule. Rules enforced by the database are also checked directly against the
database, past the API, because the API check alone cannot stop a concurrent writer.
"""

import threading

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.conftest import department_id, owner_conn, user_id

JONAS = "jonas.becker@bina.example"


def _leave(client, start: str, end: str):
    return client.post("/api/hr/leave-requests", json={"start_date": start, "end_date": end})


def test_two_simultaneous_overlapping_leave_requests_yield_one(login):
    jonas = login(JONAS)
    barrier, results = threading.Barrier(2), []

    def submit() -> None:
        barrier.wait()
        results.append(_leave(jonas, "2026-12-07", "2026-12-11").status_code)

    threads = [threading.Thread(target=submit) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [201, 409]


def test_database_refuses_overlapping_active_leave(login):
    login(JONAS)
    with owner_conn() as conn, pytest.raises(IntegrityError):
        # Jonas already has 2026-11-02..06 submitted; an overlapping active row must not be storable at all.
        conn.execute(text("INSERT INTO core.leave_requests (id, company_id, user_id, start_date, end_date, days)"
                          " VALUES (gen_random_uuid(), core.current_company_id(), :u, '2026-11-05', '2026-11-09', 3)"),
                     {"u": user_id(JONAS)})


def test_leave_must_fit_the_available_allowance(login):
    jonas = login(JONAS)
    # 30 days allowance, 5 pending: 25 available. 2026-09-01..10-09 has 29 working days.
    too_long = _leave(jonas, "2026-09-01", "2026-10-09")
    assert too_long.status_code == 409 and "25" in too_long.json()["error"]["message"]
    no_allowance = _leave(jonas, "2027-01-05", "2027-01-06")
    assert no_allowance.status_code == 409 and "allowance" in no_allowance.json()["error"]["message"]
    assert _leave(jonas, "2026-09-01", "2026-09-04").status_code == 201   # 4 days still fit


def test_allowance_cannot_drop_below_approved_days(login):
    jonas, mila = login(JONAS), login("mila.hoffmann@bina.example")
    hr = department_id(mila, "Human Resources")
    pending = jonas.get("/api/hr/me/leave").json()["requests"][0]
    assert mila.post(f"/api/hr/{hr}/leave-requests/{pending['id']}/decision", json={"decision": "approve"}).status_code == 200
    body = {"user_id": str(user_id(JONAS)), "year": 2026}
    assert mila.put(f"/api/hr/{hr}/leave-balances", json={**body, "days_total": 4}).status_code == 409
    assert mila.put(f"/api/hr/{hr}/leave-balances", json={**body, "days_total": 5}).json()["days_remaining"] == "0.0"


def test_budget_cannot_drop_below_approved_spend(login):
    sara = login("sara.koch@bina.example")
    fin, it_dept = department_id(sara, "Finance"), department_id(sara, "IT & Security")
    body = {"department_id": it_dept, "period": "2026-Q4"}   # 12,000 EUR of laptops already approved
    assert sara.put(f"/api/finance/{fin}/budgets", json={**body, "amount_cents": 1_199_999}).status_code == 409
    assert sara.put(f"/api/finance/{fin}/budgets", json={**body, "amount_cents": 1_200_000}).status_code == 200


def test_access_proposals_are_not_duplicated(login):
    tim = login("tim.schulz@bina.example")
    it_dept, eng = department_id(tim, "IT & Security"), department_id(tim, "Engineering")
    jonas_id = str(user_id(JONAS))
    # The seed already holds an open department_editor proposal for Jonas in Engineering.
    again = tim.post(f"/api/it/{it_dept}/access-requests", json={
        "target_user_id": jonas_id, "role_code": "department_editor", "department_id": eng, "justification": "again"})
    assert again.status_code == 409
    held = tim.post(f"/api/it/{it_dept}/access-requests", json={
        "target_user_id": jonas_id, "role_code": "engineering_contributor", "department_id": eng, "justification": "x"})
    assert held.status_code == 409 and "already holds" in held.json()["error"]["message"]
    with owner_conn() as conn, pytest.raises(IntegrityError):   # the unique index, past the API
        conn.execute(text(
            "INSERT INTO core.access_requests (id, company_id, target_user_id, role_code, department_id, justification,"
            " proposed_by) VALUES (gen_random_uuid(), core.current_company_id(), :t, 'department_editor', :d, 'dup', :p)"),
            {"t": jonas_id, "d": eng, "p": user_id("tim.schulz@bina.example")})


def test_closed_projects_take_no_new_work(login):
    lena = login("lena.weber@bina.example")
    eng = department_id(lena, "Engineering")
    project = next(p for p in lena.get(f"/api/engineering/{eng}/projects").json() if p["code"] == "A17")
    task = lena.get(f"/api/engineering/projects/{project['id']}/tasks").json()[0]
    lena.patch(f"/api/engineering/projects/{project['id']}", json={"status": "done"})
    assert lena.post(f"/api/engineering/projects/{project['id']}/tasks", json={"title": "Late task"}).status_code == 409
    lena.patch(f"/api/engineering/projects/{project['id']}", json={"status": "archived"})
    assert lena.patch(f"/api/engineering/tasks/{task['id']}", json={"status": "done"}).status_code == 409
    lena.patch(f"/api/engineering/projects/{project['id']}", json={"status": "active"})
    assert lena.post(f"/api/engineering/projects/{project['id']}/tasks", json={"title": "Reopened"}).status_code == 201


def test_documents_refuse_blank_titles_and_unchanged_versions(login):
    lena = login("lena.weber@bina.example")
    eng = department_id(lena, "Engineering")
    files = {"file": ("notes.md", b"# Notes\n\nFirst draft.", "text/markdown")}
    blank = lena.post(f"/api/departments/{eng}/documents", data={"title": "   x   ", "classification": "department"},
                      files=files)
    assert blank.status_code == 422
    doc = lena.post(f"/api/departments/{eng}/documents", data={"title": "Notes", "classification": "department"},
                    files=files).json()
    assert lena.post(f"/api/documents/{doc['id']}/versions", files=files).status_code == 409
    changed = {"file": ("notes.md", b"# Notes\n\nSecond draft.", "text/markdown")}
    assert lena.post(f"/api/documents/{doc['id']}/versions", files=changed).json()["current_version"] == 2


def test_disabled_members_get_no_new_roles(login):
    owner = login("owner@bina.example")
    eng, jonas_id = department_id(owner, "Engineering"), str(user_id(JONAS))
    assert owner.patch(f"/api/admin/members/{jonas_id}", json={"status": "disabled"}).status_code == 200
    r = owner.post(f"/api/admin/members/{jonas_id}/roles", json={"role_code": "department_member", "department_id": eng})
    assert r.status_code == 409
