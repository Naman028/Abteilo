"""What a person gives the assistant besides the question: their projects, files and Knowledge documents.

- Assistant projects group a person's chats and give every answer in them the project's instructions, its files and
  the live record of a linked Work Hub project. Like chats, they are private to their owner (RLS in conv).
- Files are read once when they are uploaded (text, Markdown, CSV, PDF, Word); only the text is kept. A file is
  either a project file or attached to one message. An upload that is never sent is removed after a day.
- Knowledge documents are referenced, never copied: each answer opens them again through the document permission
  checks, so a document someone can no longer read stops being used.

Passages of files and documents are document evidence: answers may quote them ("cited"), but they never prove the
current state of a record. Instructions shape tone and length only.
"""

import re
import unicodedata
from datetime import datetime
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, UploadFile
from pydantic import BaseModel, Field, StringConstraints, field_validator
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from abteilo.ai.orchestrator import AnswerContext
from abteilo.ai.tools import Evidence, ProjectArgs, ToolContext, _get_project
from abteilo.authz import Principal
from abteilo.deps import current_principal, tx
from abteilo.errors import AppError, Conflict, NotFound
from abteilo.extract import MAX_ORIGINAL_BYTES, extract_text, kind_of
from abteilo.modules import documents, engineering

router = APIRouter(prefix="/api/assistant", tags=["assistant"])

MAX_PROJECTS = 50
MAX_PROJECT_FILES = 30
MAX_MESSAGE_FILES = 10
MAX_UNSENT_FILES = 30
MAX_TEXT_BYTES = 1_048_576
MAX_CONTEXT_ITEMS = 6
MAX_CONTEXT_CHARS = 8_000
EXTENSIONS = {"txt": "text", "md": "markdown", "csv": "csv", "pdf": "pdf", "docx": "docx", "xlsx": "xlsx"}
_WORD = re.compile(r"[\w-]{4,}", re.UNICODE)
_STOP = {"what", "which", "when", "where", "does", "have", "with", "this", "that", "from", "about", "there", "their",
         "they", "them", "were", "will", "would", "should", "could", "please", "tell", "show", "give", "need", "still",
         "your", "into", "than", "then", "some", "many", "much", "also", "only", "each", "every"}


class FileTypeNotSupported(AppError):
    status_code, code, message = (415, "FILE_TYPE_NOT_SUPPORTED",
                                  "The assistant reads text, Markdown, CSV, PDF, Word (.docx) and Excel (.xlsx) files.")


class FileTooLarge(AppError):
    status_code, code, message = (413, "FILE_TOO_LARGE",
                                  "Files are limited to 10 MB, and to 1 MB of text.")


class FileView(BaseModel):
    id: UUID
    name: str
    kind: str
    size_bytes: int
    created_at: datetime


class HubLink(BaseModel):
    id: UUID
    code: str
    name: str


class LibraryDoc(BaseModel):
    """A document in the linked Work Hub project's Knowledge library that the person may read."""
    id: UUID
    title: str
    classification: str
    current_version: int
    original_file_name: str | None
    updated_at: datetime


class ProjectView(BaseModel):
    id: UUID
    name: str
    description: str
    instructions: str
    hub_project_id: UUID | None
    hub_project: HubLink | None        # None when not linked, or when the person can no longer see it
    chat_count: int
    files: list[FileView]
    library: list[LibraryDoc] = []     # the linked Work Hub project's Knowledge documents, read with every answer
    created_at: datetime
    updated_at: datetime


class ProjectIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=60)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=160)] = ""
    instructions: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    hub_project_id: UUID | None = None


class KnowledgeDoc(BaseModel):
    id: UUID
    title: str
    department_id: UUID
    department_name: str
    classification: str
    current_version: int
    updated_at: datetime
    project_id: UUID | None = None     # set for a document in a Work Hub project's library
    project_code: str | None = None
    project_name: str | None = None


class DocRef(BaseModel):
    id: UUID
    title: str


class Attachments(BaseModel):
    """Files uploaded with POST /api/assistant/files and Knowledge documents, for one message."""
    file_ids: list[UUID] = Field(default_factory=list, max_length=MAX_MESSAGE_FILES)
    document_ids: list[UUID] = Field(default_factory=list, max_length=MAX_MESSAGE_FILES)

    @field_validator("file_ids", "document_ids")
    @classmethod
    def _unique(cls, v: list[UUID]) -> list[UUID]:
        return list(dict.fromkeys(v))


# --- reading uploads ---------------------------------------------------------------------------------------------
def _safe_name(name: str | None) -> str:
    base = re.split(r"[\\/]", name or "")[-1]
    base = "".join(ch for ch in base if unicodedata.category(ch)[0] != "C").strip()[:200]
    return base or "file"


async def _read(file: UploadFile) -> tuple[str, str, str, int]:
    """(name, kind, text, size). The extension decides what was meant; the bytes must agree with it."""
    name = _safe_name(file.filename)
    kind = EXTENSIONS.get(name.rsplit(".", 1)[-1].lower() if "." in name else "")
    if kind is None:
        raise FileTypeNotSupported()
    raw = await file.read(MAX_ORIGINAL_BYTES + 1)
    if len(raw) > MAX_ORIGINAL_BYTES:
        raise FileTooLarge()
    found = kind_of(raw)
    if kind in ("pdf", "docx", "xlsx"):
        if found != kind:
            raise FileTypeNotSupported("This file's content does not match its name.")
        content = await run_in_threadpool(extract_text, raw, kind)  # isolated process with a time limit
    else:
        if found != "text" or len(raw) > MAX_TEXT_BYTES:
            raise FileTooLarge() if found == "text" else FileTypeNotSupported("This file's content does not match its name.")
        try:
            content = raw.decode("utf-8-sig", errors="strict")
        except UnicodeDecodeError as exc:
            raise FileTypeNotSupported("Text files must be UTF-8.") from exc
    content = content.replace("\x00", "")
    if len(content) > MAX_TEXT_BYTES:
        raise FileTooLarge()
    return name, kind, content, len(raw)


def _store(conn: Connection, name: str, kind: str, content: str, size: int, project_id: UUID | None) -> FileView:
    row = conn.execute(text(
        "INSERT INTO conv.files (id, company_id, user_id, project_id, name, kind, size_bytes, content)"
        " VALUES (:id, core.current_company_id(), core.current_user_id(), :p, :n, :k, :s, :c)"
        " RETURNING id, name, kind, size_bytes, created_at"),
        {"id": uuid4(), "p": project_id, "n": name, "k": kind, "s": size, "c": content}).mappings().one()
    return FileView(**row)


# --- projects ----------------------------------------------------------------------------------------------------
def _hub_links(conn: Connection, p: Principal, ids: list[UUID]) -> dict[UUID, HubLink]:
    if not ids:
        return {}
    visible, params = engineering.visible_projects(p)
    rows = conn.execute(text(f"SELECT p.id, p.code, p.name FROM core.projects p WHERE p.id = ANY(:ids)"
                             f" AND p.deleted_at IS NULL AND {visible}"), {**params, "ids": ids}).mappings()
    return {r["id"]: HubLink(**r) for r in rows}


def _projects(conn: Connection, p: Principal, project_id: UUID | None = None) -> list[ProjectView]:
    rows = conn.execute(text(
        "SELECT pr.*, (SELECT count(*) FROM conv.conversations c WHERE c.project_id = pr.id) AS chat_count"
        " FROM conv.projects pr WHERE (CAST(:id AS uuid) IS NULL OR pr.id = :id) ORDER BY lower(pr.name)"),
        {"id": project_id}).mappings().all()
    files: dict[UUID, list[FileView]] = {}
    for f in conn.execute(text("SELECT id, project_id, name, kind, size_bytes, created_at FROM conv.files"
                               " WHERE project_id = ANY(:ids) ORDER BY created_at"),
                          {"ids": [r["id"] for r in rows]}).mappings():
        files.setdefault(f["project_id"], []).append(FileView(**f))
    links = _hub_links(conn, p, [r["hub_project_id"] for r in rows if r["hub_project_id"]])
    library: dict[UUID, list[LibraryDoc]] = {}
    if links:
        clause, params = documents._visibility(p)
        for d in conn.execute(text(
                "SELECT d.id, d.project_id, d.title, d.classification, d.current_version, f.file_name AS original_file_name,"
                " d.updated_at FROM core.documents d JOIN core.document_versions cv ON cv.document_id = d.id"
                " AND cv.version = d.current_version LEFT JOIN core.document_files f ON f.version_id = cv.id"
                f" WHERE d.project_id = ANY(:ids) AND {clause} ORDER BY lower(d.title)"),
                {**params, "ids": list(links)}).mappings():
            library.setdefault(d["project_id"], []).append(LibraryDoc(**d))
    return [ProjectView(id=r["id"], name=r["name"], description=r["description"], instructions=r["instructions"],
                        hub_project_id=r["hub_project_id"], hub_project=links.get(r["hub_project_id"]),
                        chat_count=r["chat_count"], files=files.get(r["id"], []),
                        library=library.get(r["hub_project_id"], []) if r["hub_project_id"] in links else [],
                        created_at=r["created_at"], updated_at=r["updated_at"]) for r in rows]


def _one(conn: Connection, p: Principal, project_id: UUID) -> ProjectView:
    found = _projects(conn, p, project_id)
    if not found:
        raise NotFound()
    return found[0]


def _check(conn: Connection, p: Principal, body: ProjectIn, project_id: UUID | None) -> None:
    if conn.execute(text("SELECT 1 FROM conv.projects WHERE lower(name) = lower(:n) AND id IS DISTINCT FROM :id"),
                    {"n": body.name, "id": project_id}).first():
        raise Conflict("You already have a project with this name.", code="PROJECT_NAME_TAKEN")
    if body.hub_project_id and body.hub_project_id not in _hub_links(conn, p, [body.hub_project_id]):
        raise NotFound("That Work Hub project does not exist or you cannot see it.")


@router.get("/projects", response_model=list[ProjectView])
def api_projects(p: Principal = Depends(current_principal)):
    """Your assistant projects, with their files and chat counts."""
    p.require("ai.chat.use")
    with tx(p) as conn:
        return _projects(conn, p)


@router.post("/projects", response_model=ProjectView, status_code=201)
def api_create_project(body: ProjectIn, p: Principal = Depends(current_principal)):
    p.require("ai.chat.use")
    with tx(p) as conn:
        if conn.execute(text("SELECT count(*) FROM conv.projects")).scalar_one() >= MAX_PROJECTS:
            raise Conflict(f"You can have up to {MAX_PROJECTS} projects.", code="PROJECT_LIMIT")
        _check(conn, p, body, None)
        project_id = uuid4()
        conn.execute(text(
            "INSERT INTO conv.projects (id, company_id, user_id, name, description, instructions, hub_project_id)"
            " VALUES (:id, core.current_company_id(), core.current_user_id(), :n, :d, :i, :h)"),
            {"id": project_id, "n": body.name, "d": body.description, "i": body.instructions, "h": body.hub_project_id})
        return _one(conn, p, project_id)


@router.put("/projects/{project_id}", response_model=ProjectView)
def api_update_project(project_id: UUID, body: ProjectIn, p: Principal = Depends(current_principal)):
    p.require("ai.chat.use")
    with tx(p) as conn:
        _one(conn, p, project_id)
        _check(conn, p, body, project_id)
        conn.execute(text("UPDATE conv.projects SET name = :n, description = :d, instructions = :i, hub_project_id = :h,"
                          " updated_at = now() WHERE id = :id"),
                     {"id": project_id, "n": body.name, "d": body.description, "i": body.instructions,
                      "h": body.hub_project_id})
        return _one(conn, p, project_id)


@router.delete("/projects/{project_id}", status_code=204)
def api_delete_project(project_id: UUID, p: Principal = Depends(current_principal)):
    """Delete a project with its instructions and files. Its chats are kept and leave the project."""
    with tx(p) as conn:
        if conn.execute(text("DELETE FROM conv.projects WHERE id = :id RETURNING id"), {"id": project_id}).first() is None:
            raise NotFound()


@router.post("/projects/{project_id}/files", response_model=FileView, status_code=201)
async def api_add_project_file(project_id: UUID, file: UploadFile = File(...), p: Principal = Depends(current_principal)):
    """Add a file to a project. Every chat in the project can quote it."""
    p.require("ai.chat.use")
    name, kind, content, size = await _read(file)

    def store() -> FileView:
        with tx(p) as conn:
            if not conn.execute(text("SELECT 1 FROM conv.projects WHERE id = :id FOR UPDATE"), {"id": project_id}).first():
                raise NotFound()
            if conn.execute(text("SELECT count(*) FROM conv.files WHERE project_id = :id"),
                            {"id": project_id}).scalar_one() >= MAX_PROJECT_FILES:
                raise Conflict(f"A project holds up to {MAX_PROJECT_FILES} files.", code="PROJECT_FILE_LIMIT")
            conn.execute(text("UPDATE conv.projects SET updated_at = now() WHERE id = :id"), {"id": project_id})
            return _store(conn, name, kind, content, size, project_id)
    return await run_in_threadpool(store)


@router.delete("/projects/{project_id}/files/{file_id}", status_code=204)
def api_remove_project_file(project_id: UUID, file_id: UUID, p: Principal = Depends(current_principal)):
    with tx(p) as conn:
        if conn.execute(text("DELETE FROM conv.files WHERE id = :f AND project_id = :p RETURNING id"),
                        {"f": file_id, "p": project_id}).first() is None:
            raise NotFound()


@router.post("/files", response_model=FileView, status_code=201)
async def api_upload(file: UploadFile = File(...), p: Principal = Depends(current_principal)):
    """Read a file for the next message. Send its id with the message; unsent files are removed after a day."""
    p.require("ai.chat.use")
    name, kind, content, size = await _read(file)

    def store() -> FileView:
        with tx(p) as conn:
            if conn.execute(text("SELECT count(*) FROM conv.files WHERE project_id IS NULL AND message_id IS NULL")
                            ).scalar_one() >= MAX_UNSENT_FILES:
                raise Conflict("Send or remove the files you attached before adding more.", code="TOO_MANY_UPLOADS")
            return _store(conn, name, kind, content, size, None)
    return await run_in_threadpool(store)


@router.delete("/files/{file_id}", status_code=204)
def api_discard_upload(file_id: UUID, p: Principal = Depends(current_principal)):
    """Remove a file that was uploaded but not sent."""
    with tx(p) as conn:
        if conn.execute(text("DELETE FROM conv.files WHERE id = :f AND project_id IS NULL AND message_id IS NULL"
                             " RETURNING id"), {"f": file_id}).first() is None:
            raise NotFound()


@router.get("/knowledge", response_model=list[KnowledgeDoc])
def api_knowledge(p: Principal = Depends(current_principal)):
    """Knowledge documents you may read, to add to a message."""
    p.require("ai.chat.use")
    with tx(p) as conn:
        clause, params = documents._visibility(p)
        rows = conn.execute(text(
            "SELECT d.id, d.title, d.department_id, dep.name AS department_name, d.classification, d.current_version,"
            " d.updated_at, d.project_id, pr.code AS project_code, pr.name AS project_name FROM core.documents d"
            " JOIN core.departments dep ON dep.id = d.department_id LEFT JOIN core.projects pr ON pr.id = d.project_id"
            f" WHERE {clause} ORDER BY pr.code NULLS LAST, dep.name, lower(d.title) LIMIT 300"), params).mappings()
        return [KnowledgeDoc(**r) for r in rows]


@router.get("/hub-projects", response_model=list[HubLink])
def api_hub_projects(p: Principal = Depends(current_principal)):
    """Work Hub projects you can see, to link to an assistant project."""
    p.require("ai.chat.use")
    with tx(p) as conn:
        visible, params = engineering.visible_projects(p)
        rows = conn.execute(text(f"SELECT p.id, p.code, p.name FROM core.projects p WHERE p.deleted_at IS NULL"
                                 f" AND p.status <> 'archived' AND {visible} ORDER BY p.code LIMIT 300"), params).mappings()
        return [HubLink(**r) for r in rows]


# --- context for one answer --------------------------------------------------------------------------------------
def files_of_messages(conn: Connection, message_ids: list[UUID]) -> dict[UUID, list[FileView]]:
    found: dict[UUID, list[FileView]] = {}
    for f in conn.execute(text("SELECT id, message_id, name, kind, size_bytes, created_at FROM conv.files"
                               " WHERE message_id = ANY(:ids) ORDER BY created_at"), {"ids": message_ids}).mappings():
        found.setdefault(f["message_id"], []).append(FileView(**f))
    return found


def claim_uploads(conn: Connection, file_ids: list[UUID], message_id: UUID) -> None:
    """Attach the sent files to the stored user message."""
    if file_ids:
        conn.execute(text("UPDATE conv.files SET message_id = :m WHERE id = ANY(:ids)"
                          " AND project_id IS NULL AND message_id IS NULL"), {"m": message_id, "ids": file_ids})


def _words(question: str) -> set[str]:
    return {w for w in (m.lower() for m in _WORD.findall(question)) if w not in _STOP}


def _passages(source: tuple[str, str, str | None, str, datetime | None, bool], words: set[str]):
    """Scored passages of one source: (score, now, Evidence)."""
    name, source_type, source_id, content, as_of, now = source
    label = {"attachment": "attached file", "project_file": "project file", "document": "Knowledge"}[source_type]
    name_hits = sum(w in name.lower() for w in words)
    parts = documents.chunk(content) or [content[:documents.MAX_CHUNK_CHARS]]
    for i, part in enumerate(parts):
        hits = sum(w in part.lower() for w in words) + 2 * name_hits
        title = f"{name} ({label}{f', part {i + 1}' if len(parts) > 1 else ''})"
        yield hits, now, i, Evidence("document", title, source_type, source_id, part, as_of, freshness="current_version")


def build(conn: Connection, p: Principal, question: str, conversation_id: UUID | None, project_id: UUID | None,
          attach: Attachments) -> tuple[AnswerContext, list[DocRef]]:
    """The context for one answer, read in the asker's transaction (RLS: only their own files and projects). Raises
    NotFound when a file or document given with this message is not theirs or no longer readable."""
    sources: list[tuple[str, str, str | None, str, datetime | None, bool]] = []
    files = conn.execute(text("SELECT id, name, content, created_at FROM conv.files WHERE id = ANY(:ids)"
                              " AND project_id IS NULL AND message_id IS NULL"), {"ids": attach.file_ids}).all()
    if len(files) != len(attach.file_ids):
        raise NotFound("An attached file is no longer available. Attach it again.")
    sources += [(f.name, "attachment", str(f.id), f.content, f.created_at, True) for f in files]
    refs: list[DocRef] = []
    for doc_id in attach.document_ids:
        try:
            doc = documents.open_document(conn, p, doc_id)
        except AppError as exc:
            raise NotFound("A Knowledge document you added is not available to you.") from exc
        refs.append(DocRef(id=doc.id, title=doc.title))
        sources.append((doc.title, "document", str(doc.id), doc.content, doc.updated_at, True))
    instructions, hub_id = "", None
    if conversation_id is not None:
        # Earlier messages' files and documents stay in the chat's context; documents are opened again (INT-06).
        for f in conn.execute(text("SELECT f.id, f.name, f.content, f.created_at FROM conv.files f"
                                   " JOIN conv.messages m ON m.id = f.message_id WHERE m.conversation_id = :c"
                                   " ORDER BY f.created_at DESC LIMIT 20"), {"c": conversation_id}):
            sources.append((f.name, "attachment", str(f.id), f.content, f.created_at, False))
        earlier = conn.execute(text("SELECT DISTINCT (d->>'id')::uuid FROM conv.messages m,"
                                    " jsonb_array_elements(m.payload->'documents') d WHERE m.conversation_id = :c"
                                    " AND m.role = 'user'"), {"c": conversation_id}).scalars().all()
        for doc_id in [d for d in earlier if d not in attach.document_ids][:10]:
            try:
                doc = documents.open_document(conn, p, doc_id)
            except AppError:
                continue          # no longer readable: no longer used
            sources.append((doc.title, "document", str(doc.id), doc.content, doc.updated_at, False))
    if project_id is not None:
        project = conn.execute(text("SELECT instructions, hub_project_id FROM conv.projects WHERE id = :id"),
                               {"id": project_id}).first()
        if project is not None:
            instructions, hub_id = project.instructions, project.hub_project_id
            for f in conn.execute(text("SELECT id, name, content, created_at FROM conv.files WHERE project_id = :id"),
                                  {"id": project_id}):
                sources.append((f.name, "project_file", str(f.id), f.content, f.created_at, False))
    if hub_id is not None and hub_id in _hub_links(conn, p, [hub_id]):
        # The linked Work Hub project's Knowledge library, opened with the person's own permissions (INT-06).
        clause, params = documents._visibility(p)
        lib = conn.execute(text(f"SELECT d.id FROM core.documents d WHERE d.project_id = :pr AND {clause}"
                                " ORDER BY d.updated_at DESC LIMIT 20"), {**params, "pr": hub_id}).scalars().all()
        for doc_id in lib:
            if doc_id in attach.document_ids:
                continue
            doc = documents.open_document(conn, p, doc_id)
            sources.append((doc.title, "document", str(doc.id), doc.content, doc.updated_at, False))
    words = _words(question)
    scored = sorted((x for s in sources for x in _passages(s, words)), key=lambda x: (-x[1], -x[0], x[2]))
    chosen: list[Evidence] = []
    seen_now: set[str | None] = set()
    total = 0
    for score, now, _, ev in scored:
        # Each file or document given with this message contributes at least its best passage; anything else only
        # when the question's words appear in it.
        if not (score > 0 or (now and ev.source_id not in seen_now)):
            continue
        if len(chosen) >= MAX_CONTEXT_ITEMS or total + len(ev.content) > MAX_CONTEXT_CHARS:
            continue
        chosen.append(ev)
        seen_now.add(ev.source_id)
        total += len(ev.content)
    if hub_id is not None:
        link = _hub_links(conn, p, [hub_id]).get(hub_id)
        if link is not None:     # still visible to this person
            chosen += _get_project(ToolContext(conn, p, None, question), ProjectArgs(project_code=link.code))
    distinct = {s[2] for s in sources}
    return AnswerContext(tuple(chosen), instructions, len(distinct)), refs
