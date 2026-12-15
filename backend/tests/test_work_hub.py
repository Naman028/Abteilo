"""Work Hub: task keys, per-project workflows, dependencies, who sees a project, deletion and comments.

Each test protects one rule. Rules the database holds (a task's status belongs to its project, a dependency stays
inside its project) are also checked past the API.
"""

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests.conftest import department_id, owner_conn, user_id

LENA, JONAS, SARA = "lena.weber@bina.example", "jonas.becker@bina.example", "sara.koch@bina.example"


def _project(client, eng, code, **extra):
    r = client.post(f"/api/engineering/{eng}/projects", json={"code": code, "name": f"Project {code}", **extra})
    assert r.status_code == 201, r.text
    return r.json()


def _task(client, project_id, title, **extra):
    r = client.post(f"/api/engineering/projects/{project_id}/tasks", json={"title": title, **extra})
    assert r.status_code == 201, r.text
    return r.json()


def _hub(client):
    r = client.get("/api/engineering/hub")
    assert r.status_code == 200, r.text
    return r.json()


def test_existing_tasks_were_numbered_in_creation_order_and_keep_their_status(login):
    lena = login(LENA)
    hub = _hub(lena)
    a17 = next(p for p in hub["projects"] if p["code"] == "A17")
    keys = sorted((t["num"], t["title"], t["status"]) for t in hub["tasks"] if t["project_id"] == a17["id"])
    assert [k[0] for k in keys] == list(range(1, len(keys) + 1))
    assert keys[0][1:] == ("Thermal validation retest", "blocked")
    assert a17["workflow"]["name"] == "Software workflow"
    assert a17["blocked_tasks"] == 1


def test_task_keys_count_up_and_are_never_reused(login):
    lena = login(LENA)
    project = _project(lena, department_id(lena, "Engineering"), "KEYS")
    first, second = _task(lena, project["id"], "First"), _task(lena, project["id"], "Second")
    assert (first["key"], second["key"]) == ("KEYS-1", "KEYS-2")
    assert lena.delete(f"/api/engineering/tasks/{second['id']}").status_code == 204
    assert _task(lena, project["id"], "Third")["key"] == "KEYS-3"


def test_moving_a_task_gives_it_the_next_key_there_and_clears_its_dependencies(login):
    lena = login(LENA)
    eng = department_id(lena, "Engineering")
    a, b = _project(lena, eng, "MOVA"), _project(lena, eng, "MOVB")
    _task(lena, b["id"], "Already in B")
    before = _task(lena, a["id"], "Before")
    moving = _task(lena, a["id"], "Moving", after_task_id=before["id"])
    waits = _task(lena, a["id"], "Waits for the moving one", after_task_id=moving["id"])
    r = lena.patch(f"/api/engineering/tasks/{moving['id']}", json={"project_id": b["id"]})
    assert r.status_code == 200, r.text
    assert (r.json()["key"], r.json()["after_task_id"]) == ("MOVB-2", None)
    assert next(t for t in _hub(lena)["tasks"] if t["id"] == waits["id"])["after_task_id"] is None


def test_a_status_change_must_follow_the_workflow(login):
    lena = login(LENA)
    project = _project(lena, department_id(lena, "Engineering"), "FLOW")
    task = _task(lena, project["id"], "Write the driver")
    r = lena.patch(f"/api/engineering/tasks/{task['id']}", json={"status": "done"})
    assert (r.status_code, r.json()["error"]["code"]) == (409, "TASK_MOVE_NOT_ALLOWED")
    assert "In progress, Blocked" in r.json()["error"]["message"]
    for step in ("in_progress", "review", "done"):
        assert lena.patch(f"/api/engineering/tasks/{task['id']}", json={"status": step}).status_code == 200


def test_a_custom_workflow_drives_the_board_and_the_counts(login):
    lena = login(LENA)
    project = _project(lena, department_id(lena, "Engineering"), "CUST")
    task = _task(lena, project["id"], "Calibrate")
    workflow = {"name": "Lab workflow", "any_move": False,
                "statuses": [{"ref": "todo", "name": "Queued", "category": "todo"},
                             {"ref": "new-1", "name": "Waiting for parts", "category": "blocked"},
                             {"ref": "done", "name": "Released", "category": "done"}],
                "moves": [["todo", "new-1"], ["new-1", "done"]]}
    r = lena.put(f"/api/engineering/projects/{project['id']}/workflow", json=workflow)
    assert r.status_code == 200, r.text
    assert [s["key"] for s in r.json()["workflow"]["statuses"]] == ["todo", "waiting_for_parts", "done"]
    assert r.json()["workflow"]["moves"] == {"todo": ["waiting_for_parts"], "waiting_for_parts": ["done"]}
    assert lena.patch(f"/api/engineering/tasks/{task['id']}", json={"status": "waiting_for_parts"}).status_code == 200
    counts = next(p for p in _hub(lena)["projects"] if p["id"] == project["id"])
    assert (counts["open_tasks"], counts["blocked_tasks"]) == (1, 1)


def test_a_status_with_tasks_cannot_be_removed(login):
    lena = login(LENA)
    project = _project(lena, department_id(lena, "Engineering"), "KEEP")
    _task(lena, project["id"], "Sits in To do")
    r = lena.put(f"/api/engineering/projects/{project['id']}/workflow", json={
        "name": "Short", "any_move": True,
        "statuses": [{"ref": "in_progress", "name": "Doing", "category": "progress"},
                     {"ref": "done", "name": "Done", "category": "done"}]})
    assert (r.status_code, r.json()["error"]["code"]) == (409, "WORKFLOW_STATUS_IN_USE")
    with owner_conn() as conn, pytest.raises(IntegrityError):
        conn.execute(text("DELETE FROM core.project_statuses WHERE project_id = :p AND key = 'todo'"), {"p": project["id"]})


def test_a_dependency_stays_in_its_project_and_never_loops(login):
    lena = login(LENA)
    eng = department_id(lena, "Engineering")
    a, b = _project(lena, eng, "DEPA"), _project(lena, eng, "DEPB")
    first = _task(lena, a["id"], "First")
    second = _task(lena, a["id"], "Second", after_task_id=first["id"])
    elsewhere = _task(lena, b["id"], "Elsewhere")
    r = lena.patch(f"/api/engineering/tasks/{elsewhere['id']}", json={"after_task_id": first["id"]})
    assert r.json()["error"]["code"] == "TASK_DEPENDENCY_INVALID"
    r = lena.patch(f"/api/engineering/tasks/{first['id']}", json={"after_task_id": second["id"]})
    assert r.json()["error"]["code"] == "TASK_DEPENDENCY_LOOP"
    with owner_conn() as conn, pytest.raises(IntegrityError):
        conn.execute(text("UPDATE core.tasks SET after_task_id = :a WHERE id = :t"), {"a": first["id"], "t": elsewhere["id"]})


def test_who_sees_a_project_follows_its_access(login):
    lena, jonas, sara = login(LENA), login(JONAS), login(SARA)
    eng = department_id(lena, "Engineering")
    private = _project(lena, eng, "PRIV", access="private", member_ids=[str(user_id(SARA))])
    company = _project(lena, eng, "COMP", access="company")
    seen = {name: {p["code"] for p in _hub(c)["projects"]} for name, c in (("jonas", jonas), ("sara", sara))}
    assert "PRIV" not in seen["jonas"] and "COMP" in seen["jonas"]          # a department reader, not added
    assert {"PRIV", "COMP"} <= seen["sara"] and "A17" not in seen["sara"]  # added to one, company-wide on the other
    assert jonas.get(f"/api/engineering/projects/{private['id']}/tasks").status_code == 404
    # Seeing a company-wide project does not let someone outside its department change it.
    assert sara.post(f"/api/engineering/projects/{company['id']}/tasks", json={"title": "Not mine"}).status_code == 403


def test_deleting_moves_to_the_recycle_bin_and_keeps_projects_named_by_purchases(login):
    lena = login(LENA)
    hub = _hub(lena)
    a17 = next(p for p in hub["projects"] if p["code"] == "A17")
    r = lena.delete(f"/api/engineering/projects/{a17['id']}")
    assert (r.status_code, r.json()["error"]["code"]) == (409, "PROJECT_IN_USE")
    gone = _project(lena, department_id(lena, "Engineering"), "GONE")
    _task(lena, gone["id"], "Goes with it")
    assert lena.delete(f"/api/engineering/projects/{gone['id']}").status_code == 204
    assert all(t["project_id"] != gone["id"] for t in _hub(lena)["tasks"])
    # In the recycle bin, not erased: the application role cannot delete business data (DATA-01).
    with owner_conn() as conn:
        assert conn.execute(text("SELECT count(*) FROM core.tasks WHERE project_id = :p AND deleted_at IS NOT NULL"),
                            {"p": gone["id"]}).scalar() == 1


def test_comments_need_write_access_and_name_their_author(login):
    lena, sara = login(LENA), login(SARA)
    project = _project(lena, department_id(lena, "Engineering"), "TALK", access="company")
    task = _task(lena, project["id"], "Discuss")
    assert lena.post(f"/api/engineering/tasks/{task['id']}/comments", json={"body": "Parts arrive Monday."}).status_code == 201
    assert sara.post(f"/api/engineering/tasks/{task['id']}/comments", json={"body": "Me too"}).status_code == 403
    comments = sara.get(f"/api/engineering/tasks/{task['id']}/comments").json()
    assert [(c["author_name"], c["body"]) for c in comments] == [("Lena Weber", "Parts arrive Monday.")]
