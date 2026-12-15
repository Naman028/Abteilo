"""Knowledge: a document library per Work Hub project, its visibility, Excel files, and the assistant reading it."""

import io
import json
import zipfile

from abteilo.ai.providers import PROVIDERS
from tests.conftest import department_id, user_id

scripted = PROVIDERS["scripted"]
CLAMP = b"Clamp design, revision C.\n\nThe jaw angle changes to 12 degrees so the cooling module seats without shims."


def _xlsx(rows: list[list[str]]) -> bytes:
    """A minimal workbook with one sheet of inline strings."""
    b = io.BytesIO()
    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("[Content_Types].xml", "<Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'/>")
        z.writestr("xl/workbook.xml", f"<workbook xmlns='{main}' xmlns:r='{rel}'><sheets>"
                                      "<sheet name='Plan' sheetId='1' r:id='rId1'/></sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels", "<Relationships xmlns='http://schemas.openxmlformats.org/package/2006/"
                                                 "relationships'><Relationship Id='rId1' Type='x' Target='worksheets/"
                                                 "sheet1.xml'/></Relationships>")
        cells = "".join("<row>" + "".join(f"<c t='inlineStr'><is><t>{v}</t></is></c>" for v in r) + "</row>" for r in rows)
        z.writestr("xl/worksheets/sheet1.xml", f"<worksheet xmlns='{main}'><sheetData>{cells}</sheetData></worksheet>")
    return b.getvalue()


def _add(client, project_id, name, data, classification="project", title=""):
    return client.post(f"/api/knowledge/projects/{project_id}/documents", data={"classification": classification,
                       "title": title}, files={"file": (name, data, "application/octet-stream")})


def _library(client, code="A17"):
    return next(x for x in client.get("/api/knowledge/projects").json() if x["code"] == code)


def test_a_project_library_keeps_versions_archives_and_reads_excel(login):
    lena, jonas = login("lena.weber@bina.example"), login("jonas.becker@bina.example")
    a17 = _library(lena)
    assert a17["can_write"] and a17["document_count"] == 0 and not _library(jonas)["can_write"]

    added = _add(lena, a17["id"], "Clamp design, revision C.md", CLAMP)
    assert added.status_code == 201, added.text
    doc = added.json()
    assert (doc["title"], doc["classification"], doc["project_id"]) == ("Clamp design, revision C", "project", a17["id"])
    assert _add(lena, a17["id"], "clamp.md", b"other", title="CLAMP DESIGN, revision c").json()["error"]["code"] \
        == "DOCUMENT_TITLE_TAKEN"
    assert _add(jonas, a17["id"], "Notes.md", b"not allowed", classification="department").status_code == 403
    eng = department_id(lena, "Engineering")
    assert lena.post(f"/api/departments/{eng}/documents", data={"title": "Wrong place", "classification": "project"},
                     files={"file": ("x.md", b"text", "text/markdown")}).status_code == 422
    assert all(d["id"] != doc["id"] for d in lena.get(f"/api/departments/{eng}/documents").json())

    # "Project members": the creator and the members, nobody else in the department.
    assert jonas.get(f"/api/knowledge/projects/{a17['id']}/documents").json() == []
    assert jonas.get(f"/api/documents/{doc['id']}").status_code == 404
    assert lena.patch(f"/api/engineering/projects/{a17['id']}",
                      json={"member_ids": [str(user_id("jonas.becker@bina.example"))]}).status_code == 200
    assert [d["id"] for d in jonas.get(f"/api/knowledge/projects/{a17['id']}/documents").json()] == [doc["id"]]

    version = lena.post(f"/api/documents/{doc['id']}/versions", files={"file": ("c.md", CLAMP + b"\n\nRev D next.", "x")})
    assert version.status_code == 201 and version.json()["current_version"] == 2

    assert lena.post(f"/api/documents/{doc['id']}/archive").json()["status"] == "archived"
    assert lena.get(f"/api/knowledge/projects/{a17['id']}/documents").json() == []
    archived = lena.get(f"/api/knowledge/projects/{a17['id']}/documents?archived=true").json()
    assert [d["id"] for d in archived] == [doc["id"]]
    assert lena.get(f"/api/documents/{doc['id']}").json()["status"] == "archived"   # still readable in its library
    assert lena.post(f"/api/documents/{doc['id']}/versions", files={"file": ("c.md", b"v3", "x")}).status_code == 404
    assert lena.post(f"/api/documents/{doc['id']}/restore").json()["status"] == "active"
    assert lena.post(f"/api/documents/{doc['id']}/restore").status_code == 409

    sheet = _add(lena, a17["id"], "Retest plan.xlsx", _xlsx([["Step", "Owner"], ["Load test", "Jonas"]]),
                 classification="department")
    assert sheet.status_code == 201, sheet.text
    opened = lena.get(f"/api/documents/{sheet.json()['id']}").json()
    assert "Load test | Jonas" in opened["content"] and opened["original_file_name"] == "Retest plan.xlsx"
    assert _add(lena, a17["id"], "junk.xlsx", b"PK\x03\x04 not a workbook").status_code == 422
    assert _library(lena)["document_count"] == 2


def test_a_private_projects_library_is_hidden_from_people_who_cannot_see_the_project(login):
    lena, jonas, sara = (login(f"{n}@bina.example") for n in ("lena.weber", "jonas.becker", "sara.koch"))
    a17 = _library(lena)
    doc = _add(lena, a17["id"], "Supplier contacts.md", b"Cooltech supplier contact: quality desk, extension 42.",
               classification="company").json()
    hits = lambda c: [h["document_id"] for h in c.get("/api/documents-search?q=Cooltech&mode=keyword").json()["hits"]]  # noqa: E731
    assert doc["id"] in hits(sara)                                        # company-wide while the project is

    assert lena.patch(f"/api/engineering/projects/{a17['id']}", json={"access": "private"}).status_code == 200
    for outsider in (jonas, sara):
        assert all(x["code"] != "A17" for x in outsider.get("/api/knowledge/projects").json())
        assert outsider.get(f"/api/knowledge/projects/{a17['id']}/documents").status_code == 404
        assert outsider.get(f"/api/documents/{doc['id']}").status_code == 404
        assert doc["id"] not in hits(outsider)
        assert all(d["id"] != doc["id"] for d in outsider.get("/api/assistant/knowledge").json())
    assert doc["id"] in hits(lena)


def test_the_assistant_reads_the_library_of_the_linked_work_hub_project(login):
    lena = login("lena.weber@bina.example")
    a17 = _library(lena)
    doc = _add(lena, a17["id"], "Clamp design.md", CLAMP).json()
    project = lena.post("/api/assistant/projects", json={"name": "Retrofit", "hub_project_id": a17["id"]}).json()
    assert [d["id"] for d in project["library"]] == [doc["id"]]
    assert _library(lena)["assistant_projects"] == [{"id": project["id"], "name": "Retrofit"}]
    picker = next(d for d in lena.get("/api/assistant/knowledge").json() if d["id"] == doc["id"])
    assert (picker["project_code"], picker["project_name"]) == ("A17", a17["name"])

    scripted.replies.clear()
    scripted.replies.extend([json.dumps({"tool_calls": []}), json.dumps({"summary": "12 degrees.", "claims": []})])
    reply = lena.post("/api/assistant/messages", json={
        "department_id": department_id(lena, "Engineering"), "project_id": project["id"],
        "message": "Which jaw angle does the clamp design use?"})
    assert reply.status_code == 200, reply.text
    assert any(e["source_type"] == "document" and e["source_id"] == doc["id"] for e in reply.json()["evidence"])

    lena.post(f"/api/documents/{doc['id']}/archive")                       # archived: no longer read
    assert lena.get("/api/assistant/projects").json()[0]["library"] == []
