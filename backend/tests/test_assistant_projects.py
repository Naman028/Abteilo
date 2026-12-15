"""Assistant chats: projects, files, Knowledge documents, pin, rename and move."""

import json
from uuid import uuid4

from sqlalchemy import text

from abteilo.ai.providers import PROVIDERS
from abteilo.retention import purge_company
from tests.conftest import department_id, owner_conn, user_id

scripted = PROVIDERS["scripted"]
CHECKLIST = ("Retest checklist.\n\nInstall the cooling module and calibrate the clamp sensor.\n\n"
             "Collect the supplier test certificate before the load test starts.")


def _ask(client, body, answer):
    scripted.replies.clear()
    scripted.calls.clear()
    scripted.replies.extend([json.dumps({"tool_calls": []}), json.dumps(answer)])
    return client.post("/api/assistant/messages", json=body)


def _upload(client, path, name, data: bytes):
    return client.post(path, files={"file": (name, data, "application/octet-stream")})


def _a17(client) -> str:
    return next(h["id"] for h in client.get("/api/assistant/hub-projects").json() if h["code"] == "A17")


def test_a_project_gives_its_chats_instructions_files_and_the_linked_work_hub_project(login):
    jonas = login("jonas.becker@bina.example")
    eng = department_id(jonas, "Engineering")
    project = jonas.post("/api/assistant/projects", json={
        "name": "Line A retrofit", "description": "The A17 retrofit.", "hub_project_id": _a17(jonas),
        "instructions": "Answer as a short status note for the plant manager."}).json()
    assert project["hub_project"]["code"] == "A17"
    added = _upload(jonas, f"/api/assistant/projects/{project['id']}/files", "Retest checklist.md", CHECKLIST.encode())
    assert added.status_code == 201 and added.json()["kind"] == "markdown"
    note = _upload(jonas, "/api/assistant/files", "supplier.txt", b"The supplier promised the certificate for Friday.")
    doc = jonas.get("/api/assistant/knowledge").json()[0]

    reply = _ask(jonas, {"department_id": eng, "project_id": project["id"], "file_ids": [note.json()["id"]],
                         "document_ids": [doc["id"]], "message": "When does the supplier certificate arrive?"},
                 {"summary": "The certificate is promised for Friday.", "summary_evidence_ids": ["E1"],
                  "claims": [{"text": "The supplier promised the certificate for Friday.", "evidence_ids": ["E1"]}]})
    assert reply.status_code == 200, reply.text
    body = reply.json()
    kinds = {e["source_type"] for e in body["evidence"]}
    assert {"attachment", "project_file", "document", "project"} <= kinds
    assert body["evidence"][0]["source_type"] == "attachment"       # what came with the message comes first
    assert body["claims"][0]["status"] == "cited"                   # a file is quoted, never proof of a state
    assert body["context_files"] == 3 and body["instructions_applied"]
    answer_call = scripted.calls[-1]
    assert "short status note for the plant manager" in answer_call["system"]
    assert "certificate for Friday" in answer_call["messages"][-1].content

    chat = jonas.get("/api/conversations").json()[0]
    assert chat["project_id"] == project["id"]
    first = jonas.get(f"/api/conversations/{chat['id']}/messages").json()[0]
    assert [f["name"] for f in first["files"]] == ["supplier.txt"]
    assert first["payload"]["documents"] == [{"id": doc["id"], "title": doc["title"]}]
    assert jonas.get("/api/assistant/projects").json()[0]["chat_count"] == 1

    # Later questions in the chat still read its files; the file is not attached twice.
    later = _ask(jonas, {"department_id": eng, "conversation_id": chat["id"], "message": "What did the supplier promise?"},
                 {"summary": "ok", "claims": []}).json()
    assert any(e["source_type"] == "attachment" for e in later["evidence"])
    assert _ask(jonas, {"department_id": eng, "conversation_id": chat["id"], "file_ids": [note.json()["id"]],
                        "message": "Again?"}, {"summary": "ok", "claims": []}).status_code == 404


def test_projects_and_files_are_private_to_their_owner(login):
    jonas, lena = login("jonas.becker@bina.example"), login("lena.weber@bina.example")
    eng = department_id(jonas, "Engineering")
    project = jonas.post("/api/assistant/projects", json={"name": "Mine"}).json()
    upload = _upload(jonas, "/api/assistant/files", "notes.txt", b"private notes").json()
    assert lena.get("/api/assistant/projects").json() == []
    assert lena.put(f"/api/assistant/projects/{project['id']}", json={"name": "Taken"}).status_code == 404
    assert lena.delete(f"/api/assistant/projects/{project['id']}").status_code == 404
    assert _upload(lena, f"/api/assistant/projects/{project['id']}/files", "x.txt", b"x").status_code == 404
    # Someone else's project or file cannot be used, and an unknown document is refused.
    for extra in ({"project_id": project["id"]}, {"file_ids": [upload["id"]]}, {"document_ids": [str(uuid4())]}):
        assert _ask(lena, {"department_id": eng, "message": "Hi", **extra}, {"summary": "ok", "claims": []}).status_code == 404
    # A Work Hub project only links when the person can see it.
    assert lena.post("/api/assistant/projects", json={"name": "Ghost", "hub_project_id": str(uuid4())}).status_code == 404
    assert jonas.post("/api/assistant/projects", json={"name": "mine"}).json()["error"]["code"] == "PROJECT_NAME_TAKEN"


def test_chats_are_renamed_pinned_and_moved_and_deleting_a_project_keeps_them(login):
    jonas = login("jonas.becker@bina.example")
    eng = department_id(jonas, "Engineering")
    chat = _ask(jonas, {"department_id": eng, "message": "First question"}, {"summary": "ok", "claims": []}).json()
    cid = chat["conversation_id"]
    project = jonas.post("/api/assistant/projects", json={"name": "Retrofit"}).json()
    changed = jonas.patch(f"/api/conversations/{cid}", json={"title": "  Renamed  ", "pinned": True,
                                                              "project_id": project["id"]}).json()
    assert (changed["title"], changed["pinned"], changed["project_id"]) == ("Renamed", True, project["id"])
    assert jonas.patch(f"/api/conversations/{cid}", json={"pinned": False}).json()["project_id"] == project["id"]
    assert jonas.patch(f"/api/conversations/{cid}", json={"title": ""}).status_code == 422
    assert jonas.patch(f"/api/conversations/{cid}", json={"project_id": str(uuid4())}).status_code == 404
    _upload(jonas, f"/api/assistant/projects/{project['id']}/files", "a.md", b"# A")
    assert jonas.delete(f"/api/assistant/projects/{project['id']}").status_code == 204
    kept = jonas.get("/api/conversations").json()
    assert [(c["title"], c["project_id"]) for c in kept] == [("Renamed", None)]
    with owner_conn(user_id("jonas.becker@bina.example")) as conn:
        assert conn.execute(text("SELECT count(*) FROM conv.files")).scalar_one() == 0


def test_only_readable_files_are_accepted_and_unsent_ones_expire(login, demo):
    jonas = login("jonas.becker@bina.example")
    for name, data in (("photo.png", b"\x89PNG\r\n"), ("fake.pdf", b"just text"), ("sheet.docx", b"PK\x03\x04junk"),
                       ("latin.txt", "Grüße".encode("latin-1"))):
        r = _upload(jonas, "/api/assistant/files", name, data)
        assert r.status_code in (415, 422), (name, r.text)
    kept = _upload(jonas, "/api/assistant/files", "table.csv", b"part,qty\nclamp,4\n").json()
    assert kept["kind"] == "csv"
    with owner_conn(user_id("jonas.becker@bina.example")) as conn:
        conn.execute(text("UPDATE conv.files SET created_at = now() - interval '2 days'"))
    purge_company(demo)
    assert jonas.delete(f"/api/assistant/files/{kept['id']}").status_code == 404
