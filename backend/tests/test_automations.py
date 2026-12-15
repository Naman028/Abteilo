"""Workflow editor storage: workflows and custom nodes are private to their author (their code runs in the author's
browser), every save is a version, a custom node in use cannot be deleted, and a broken graph is refused."""

from sqlalchemy import text

from tests.conftest import owner_conn, user_id

GRAPH = {"nodes": [{"id": 1, "type": "manual", "x": 0, "y": 0, "name": "Start", "p": {"data": "[{\"a\": 1}]"}},
                   {"id": 2, "type": "code", "x": 220, "y": 0, "name": "Code", "p": {"code": "return items;"}}],
         "edges": [[1, "main", 2]]}


def test_automations_are_private_and_versioned(login):
    jonas, owner = login("jonas.becker@bina.example"), login("owner@bina.example")
    made = jonas.post("/api/automations", json={"name": "Torque check", "graph": GRAPH})
    assert made.status_code == 201, made.text
    flow = made.json()
    renamed = jonas.put(f"/api/automations/{flow['id']}", json={"name": "Torque check v2", "active": True, "graph": GRAPH})
    assert renamed.json()["name"] == "Torque check v2" and renamed.json()["active"] is True
    assert [v["name"] for v in jonas.get(f"/api/automations/{flow['id']}/versions").json()] == ["Torque check v2", "Torque check"]

    run = {"mode": "Test", "status": "success", "started_at": "2026-12-15T10:00:00Z", "ms": 12,
           "nodes": [{"id": 1, "name": "Start", "status": "ok", "ms": 3, "output": {"main": [{"a": 1}]}}]}
    assert jonas.post(f"/api/automations/{flow['id']}/runs", json=run).status_code == 201
    assert jonas.get("/api/automations").json()["flows"][0]["last_run"] == "success"

    # Nobody else, not even the company owner, can list, open, save or run it; nor read it with SQL in the tenant.
    assert owner.get("/api/automations").json() == {"flows": [], "custom_nodes": []}
    for call in (owner.get(f"/api/automations/{flow['id']}/versions"), owner.get(f"/api/automations/{flow['id']}/runs"),
                 owner.put(f"/api/automations/{flow['id']}", json={"name": "Taken", "graph": GRAPH}),
                 owner.post(f"/api/automations/{flow['id']}/delete")):
        assert call.status_code == 404
    with owner_conn(user_id("owner@bina.example")) as conn:
        assert conn.execute(text("SELECT count(*) FROM core.automations")).scalar() == 0

    broken = {"nodes": GRAPH["nodes"], "edges": [[1, "main", 9]]}
    assert jonas.post("/api/automations", json={"name": "Broken", "graph": broken}).status_code == 422
    assert jonas.post(f"/api/automations/{flow['id']}/delete").status_code == 204
    assert jonas.get("/api/automations").json()["flows"] == []


def test_custom_nodes(login):
    jonas, lena = login("jonas.becker@bina.example"), login("lena.weber@bina.example")
    node = {"name": "Convert to USD", "fields": [{"key": "rate", "label": "Rate", "type": "number", "def": "1.08"}],
            "code": "return items;"}
    made = jonas.post("/api/automations/custom-nodes", json=node)
    assert made.status_code == 201 and made.json()["fields"][0]["def"] == "1.08"
    node_type = f"c-{made.json()['id']}"
    graph = {"nodes": [*GRAPH["nodes"], {"id": 3, "type": node_type, "x": 440, "y": 0, "name": "USD", "p": {}}],
             "edges": [[1, "main", 2], [2, "main", 3]]}
    # Someone else's custom node cannot be put into your workflow.
    assert lena.post("/api/automations", json={"name": "Lena's", "graph": graph}).json()["error"]["code"] == "CUSTOM_NODE_MISSING"
    flow = jonas.post("/api/automations", json={"name": "Prices", "graph": graph}).json()
    refused = jonas.post(f"/api/automations/custom-nodes/{made.json()['id']}/delete")
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "CUSTOM_NODE_IN_USE"
    assert jonas.post(f"/api/automations/{flow['id']}/delete").status_code == 204
    assert jonas.post(f"/api/automations/custom-nodes/{made.json()['id']}/delete").status_code == 204
    assert jonas.get("/api/automations").json()["custom_nodes"] == []
    bad = {**node, "image": "data:text/html;base64,PHNjcmlwdD4="}
    assert jonas.post("/api/automations/custom-nodes", json=bad).status_code == 422
