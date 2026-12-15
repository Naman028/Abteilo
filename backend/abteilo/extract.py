"""Text from uploaded documents: plain text, PDF, Word (.docx) or Excel (.xlsx).

Uploaded files are untrusted. PDF, Word and Excel parsing runs in a separate Python process with a time limit, so a
malformed or hostile file (endless loops, decompression bombs, parser crashes) can stall or crash only that
process, never the API. The kind is decided from the file's bytes, never from its name or the browser's type.

Run as `python -I -m abteilo.extract pdf|docx|xlsx` with the file on stdin: exit 0 with UTF-8 text on stdout, 3 when the
file has no text (a scanned PDF), 2 when it cannot be read or is over the page or unpacked-size limits.
"""

import io
import re
import subprocess
import sys
import zipfile
from typing import Literal

from abteilo.errors import AppError

MAX_ORIGINAL_BYTES = 10 * 1024 * 1024
MAX_PDF_PAGES = 300
MAX_DOCX_UNPACKED_BYTES = 60 * 1024 * 1024
EXTRACT_SECONDS = 30
# Address-space cap of the extraction process: a decompression bomb ends that process with MemoryError instead of
# pushing the container past its limit. Applied where the platform supports it (Linux, macOS).
EXTRACT_MEMORY_BYTES = 768 * 1024 * 1024
MEDIA_TYPES = {"pdf": "application/pdf",
               "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
               "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
Kind = Literal["text", "pdf", "docx", "xlsx"]


class DocumentUnreadable(AppError):
    status_code, code, message = (422, "DOCUMENT_UNREADABLE",
                                  "This file could not be read. Upload text, Markdown, CSV, PDF, Word (.docx) or Excel (.xlsx).")


class DocumentNoText(AppError):
    status_code, code, message = (422, "DOCUMENT_NO_TEXT", "No text was found in this file. A scanned PDF (pictures "
                                  "of pages) needs text recognition before it can be uploaded.")


def kind_of(raw: bytes) -> Kind:
    """PDF, Word, Excel or text, from the bytes alone."""
    if raw.startswith(b"%PDF-"):
        return "pdf"
    if raw.startswith(b"\xd0\xcf\x11\xe0"):
        raise DocumentUnreadable("Old Word files (.doc) are not supported. Save the file as .docx or PDF.")
    if raw.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                names = z.namelist()
                if "word/document.xml" in names:
                    return "docx"
                if "xl/workbook.xml" in names:
                    return "xlsx"
        except zipfile.BadZipFile:
            pass
        raise DocumentUnreadable()   # another zip: a presentation, an archive
    return "text"


def extract_text(raw: bytes, kind: Kind) -> str:
    """The text of a PDF, Word or Excel file, read in an isolated process with a time limit."""
    try:
        done = subprocess.run([sys.executable, "-I", "-m", "abteilo.extract", kind], input=raw, capture_output=True,
                              timeout=EXTRACT_SECONDS)
    except subprocess.TimeoutExpired as exc:
        raise DocumentUnreadable("Reading this file took too long.") from exc
    if done.returncode == 3:
        raise DocumentNoText()
    if done.returncode != 0:
        raise DocumentUnreadable()
    return done.stdout.decode("utf-8")


def _pdf(raw: bytes) -> str:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw))
    if reader.is_encrypted and not reader.decrypt(""):   # opens without a password, or not at all
        sys.exit(2)
    if len(reader.pages) > MAX_PDF_PAGES:
        sys.exit(2)
    return "\n\n".join((page.extract_text() or "").strip() for page in reader.pages)


def _docx(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as z:          # refuse a zip bomb before parsing any XML
        if sum(i.file_size for i in z.infolist()) > MAX_DOCX_UNPACKED_BYTES:
            sys.exit(2)
    import docx

    document = docx.Document(io.BytesIO(raw))
    parts = [p.text for p in document.paragraphs]
    # shortcut: tables follow the paragraphs instead of sitting where they were; fine for search and answers.
    parts += [" | ".join(cell.text.strip() for cell in row.cells) for table in document.tables for row in table.rows]
    return "\n\n".join(part for part in parts if part.strip())


_XL = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
_R_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def _xlsx(raw: bytes) -> str:
    """Each sheet's name, then its rows with the cells' values joined by " | ". Values only: formulas show their last
    computed result, and formatting is ignored."""
    from lxml import etree

    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, huge_tree=False)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:          # refuse a zip bomb before parsing any XML
        if sum(i.file_size for i in z.infolist()) > MAX_DOCX_UNPACKED_BYTES:
            sys.exit(2)
        names = set(z.namelist())

        def xml(name: str):
            return etree.fromstring(z.read(name), parser)

        shared = ["".join(si.itertext()) for si in xml("xl/sharedStrings.xml").iter(f"{_XL}si")] \
            if "xl/sharedStrings.xml" in names else []
        targets = {}
        if "xl/_rels/workbook.xml.rels" in names:
            for rel in xml("xl/_rels/workbook.xml.rels").iter(f"{_REL}Relationship"):
                target = rel.get("Target", "").lstrip("/")
                targets[rel.get("Id")] = target if target.startswith("xl/") else f"xl/{target}"
        parts = []
        for sheet in xml("xl/workbook.xml").iter(f"{_XL}sheet"):
            path = targets.get(sheet.get(_R_ID))
            if path not in names:
                continue
            rows = []
            for row in xml(path).iter(f"{_XL}row"):
                cells = []
                for c in row.iter(f"{_XL}c"):
                    kind, v = c.get("t"), c.find(f"{_XL}v")
                    if kind == "inlineStr":
                        value = "".join(c.find(f"{_XL}is").itertext()) if c.find(f"{_XL}is") is not None else ""
                    elif kind == "s" and v is not None and (v.text or "").isdigit() and int(v.text) < len(shared):
                        value = shared[int(v.text)]
                    elif kind == "b" and v is not None:
                        value = "TRUE" if v.text == "1" else "FALSE"
                    else:
                        value = (v.text or "") if v is not None else ""
                    if value.strip():
                        cells.append(value.strip())
                if cells:
                    rows.append(" | ".join(cells))
            if rows:
                parts.append(f"Sheet: {sheet.get('name', '')}\n" + "\n".join(rows))
        return "\n\n".join(parts)


def _limit_memory() -> None:
    try:
        import resource
    except ImportError:            # Windows development machines: the time limit still applies
        return
    resource.setrlimit(resource.RLIMIT_AS, (EXTRACT_MEMORY_BYTES, EXTRACT_MEMORY_BYTES))


def _main() -> None:
    _limit_memory()
    raw = sys.stdin.buffer.read()
    try:
        text = {"pdf": _pdf, "docx": _docx, "xlsx": _xlsx}[sys.argv[1]](raw)
    except SystemExit:
        raise
    except Exception:
        sys.exit(2)
    text = re.sub(r"\n{3,}", "\n\n", text.replace("\x00", ""))
    if not text.strip():
        sys.exit(3)
    sys.stdout.buffer.write(text.encode("utf-8"))


if __name__ == "__main__":
    _main()
