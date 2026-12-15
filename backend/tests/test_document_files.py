"""PDF and Word uploads: text extracted in an isolated process, the original kept and downloadable only by people
who may read the document, and unreadable or unsupported files refused with a clear reason."""

import io
import zipfile

import docx
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from sqlalchemy import text

from tests.conftest import department_id, owner_conn

LENA, SARA = "lena.weber@bina.example", "sara.koch@bina.example"


def _pdf(lines: list[str]) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    for i, line in enumerate(lines):
        c.drawString(72, 760 - 18 * i, line)
    if not lines:
        c.rect(72, 600, 200, 100)             # a page with a shape and no text, like a scan
    c.showPage()
    c.save()
    return buf.getvalue()


def _docx() -> bytes:
    d = docx.Document()
    d.add_paragraph("Supplier review for the A17 cooling module.")
    table = d.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = "Part", "Heat sink HX-40"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def _upload(client, dept, name, raw, classification="department"):
    return client.post(f"/api/departments/{dept}/documents", data={"title": f"Upload {name}", "classification": classification},
                       files={"file": (name, raw, "application/octet-stream")})


def test_pdf_and_word_text_is_searchable_and_the_original_downloadable(login):
    lena, sara = login(LENA), login(SARA)
    eng = department_id(lena, "Engineering")
    pdf = _pdf(["Thermal validation report", "The cooling module exceeded the limit at 85 C."])
    up = _upload(lena, eng, "C:\\Users\\x\\..\\report.pdf", pdf)
    assert up.status_code == 201, up.text
    doc = lena.get(f"/api/documents/{up.json()['id']}").json()
    assert doc["original_file_name"] == "report.pdf" and "exceeded the limit at 85" in doc["content"]
    found = lena.get("/api/documents-search", params={"q": "cooling module limit", "mode": "keyword"}).json()
    assert up.json()["id"] in {h["document_id"] for h in found["hits"]}

    got = lena.get(f"/api/documents/{up.json()['id']}/original")
    assert got.status_code == 200 and got.content == pdf and got.headers["content-type"] == "application/pdf"
    assert got.headers["content-disposition"].startswith('attachment; filename="report.pdf"')
    assert sara.get(f"/api/documents/{up.json()['id']}/original").status_code == 404     # Finance may not read it
    with owner_conn() as conn:
        assert conn.execute(text("SELECT count(*) FROM core.audit_events WHERE action = 'documents.original_downloaded'")).scalar() == 1

    word = _upload(lena, eng, "review.docx", _docx())
    assert word.status_code == 201, word.text
    content = lena.get(f"/api/documents/{word.json()['id']}").json()["content"]
    assert "A17 cooling module" in content and "Heat sink HX-40" in content      # paragraphs and tables


def test_unreadable_or_unsupported_files_are_refused_with_a_reason(login):
    lena = login(LENA)
    eng = department_id(lena, "Engineering")
    cases = {
        "scan.pdf": (_pdf([]), "DOCUMENT_NO_TEXT"),
        "broken.pdf": (b"%PDF-1.7\n this is not a real PDF", "DOCUMENT_UNREADABLE"),
        "old.doc": (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 64, "DOCUMENT_UNREADABLE"),
    }
    slides = io.BytesIO()
    with zipfile.ZipFile(slides, "w") as z:                 # a presentation renamed to .docx
        z.writestr("ppt/presentation.xml", "<presentation/>")
    cases["renamed.docx"] = (slides.getvalue(), "DOCUMENT_UNREADABLE")
    sheet = io.BytesIO()
    with zipfile.ZipFile(sheet, "w") as z:                  # a workbook without any sheet
        z.writestr("xl/workbook.xml", "<workbook/>")
    cases["empty.xlsx"] = (sheet.getvalue(), "DOCUMENT_NO_TEXT")
    for name, (raw, code) in cases.items():
        r = _upload(lena, eng, name, raw)
        assert (r.status_code, r.json()["error"]["code"]) == (422, code), name
    text_upload = _upload(lena, eng, "notes.md", b"# Notes\nplain text still works")
    assert text_upload.status_code == 201 and text_upload.json()["original_file_name"] is None
    assert lena.get(f"/api/documents/{text_upload.json()['id']}/original").status_code == 404


def test_request_size_limits_admit_a_5_mb_upload_and_bound_every_other_body(login):
    lena = login(LENA)
    eng = department_id(lena, "Engineering")
    buf = io.BytesIO()                                       # a real 5 MB PDF: text plus a large metadata field
    c = canvas.Canvas(buf, pagesize=A4)
    c.setSubject("x" * (5 * 1024 * 1024))
    c.drawString(72, 760, "Large supplier contract for the A17 cooling module.")
    c.showPage()
    c.save()
    big = buf.getvalue()
    assert len(big) > 5 * 1024 * 1024
    up = _upload(lena, eng, "contract.pdf", big)
    assert up.status_code == 201, up.text

    # Other routes keep the 2 MB limit, also when the body is sent without Content-Length (chunked).
    def chunks():
        for _ in range(3):
            yield b"x" * (1024 * 1024)
    r = lena.post("/api/auth/login", content=chunks(), headers={"content-type": "application/json"})
    assert (r.status_code, r.json()["error"]["code"]) == (413, "PAYLOAD_TOO_LARGE")
