"""Department documents: versioned, classified, hybrid (keyword + semantic) search.

Visibility:
- company:      every active member of the company
- department:   holders of documents.read in the owning department
- confidential: holders of documents.confidential.read in the owning department
- project:      the lead, the creator and the members of the Work Hub project whose library holds it
A document in a private project's library is in addition readable only by people who may see that project, and
no project document is readable once its project is deleted.
Documents are archived, never deleted (DATA-01). Every upload creates an
immutable version; only the current version is searchable (RAG-02).

Search (RAG-01, OPS-01):
1. keyword candidates: PostgreSQL full-text search over chunk text and title;
2. vector candidates: cosine distance over chunk embeddings of the active model;
3. Reciprocal Rank Fusion of both ranked lists.
Only vectors of the active model and of the query's size are compared (RAG-05).
The visibility predicate is part of both SQL queries, so a restricted chunk is
never a candidate, whatever its similarity. If the query cannot be embedded,
search degrades to keyword-only and says so; it never widens access.
"""

import hashlib
import re
import unicodedata
from datetime import datetime
from urllib.parse import quote
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile
from pydantic import BaseModel, StringConstraints
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from abteilo import audit
from abteilo.ai.embeddings import EmbeddingError, get_embedder, to_pgvector
from abteilo.authz import Principal
from abteilo.config import get_settings
from abteilo.deps import current_principal, load_department, tx
from abteilo.errors import AppError, Conflict, Invalid, NotFound
from abteilo.extract import MAX_ORIGINAL_BYTES, MEDIA_TYPES, extract_text, kind_of
from abteilo.modules import engineering

router = APIRouter(prefix="/api", tags=["documents"])

MAX_DOCUMENT_BYTES = 1_048_576
MAX_CHUNK_CHARS = 1200
RRF_K = 60
CANDIDATES = 20
Classification = Literal["company", "department", "confidential", "project"]
SearchMode = Literal["hybrid", "keyword", "vector"]


class DocumentTooLarge(AppError):
    status_code, code, message = (413, "DOCUMENT_TOO_LARGE",
                                  "Text files are limited to 1 MiB, PDF, Word and Excel files to 10 MiB (and 1 MiB of text).")


class DocumentInvalidEncoding(AppError):
    status_code, code, message = (422, "DOCUMENT_INVALID_ENCODING",
                                  "Documents must be UTF-8 text, Markdown or CSV, PDF, Word (.docx) or Excel (.xlsx).")


class Original(BaseModel):
    """An uploaded PDF, Word or Excel file, kept as it was next to the text extracted from it."""
    file_name: str
    media_type: str
    raw: bytes


class DocumentView(BaseModel):
    id: UUID
    department_id: UUID
    department_name: str
    title: str
    classification: Classification
    current_version: int
    updated_at: datetime
    index_status: Literal["pending", "indexed", "failed"]
    original_file_name: str | None = None     # set when the current version came from a PDF, Word or Excel file
    status: Literal["active", "archived"] = "active"
    project_id: UUID | None = None            # set for a document in a Work Hub project's library
    size_bytes: int = 0                       # of the original file, else of the text


class DocumentContent(DocumentView):
    content: str
    content_sha256: str


class SearchHit(BaseModel):
    chunk_id: UUID
    document_id: UUID
    document_title: str
    department_name: str
    version: int
    chunk_index: int
    content: str
    version_created_at: datetime
    match: Literal["keyword", "semantic", "both"]
    score: float                 # Reciprocal Rank Fusion score
    keyword_rank: int | None     # 1-based position in the keyword list
    vector_rank: int | None      # 1-based position in the vector list
    distance: float | None       # cosine distance of the vector match


class SearchResult(BaseModel):
    hits: list[SearchHit]
    mode: Literal["hybrid", "keyword", "vector"]
    degraded: str | None         # e.g. EMBEDDING_UNAVAILABLE when hybrid fell back to keyword
    embedding_model: str | None


def _visibility(p: Principal, alias: str = "d", active_only: bool = True) -> tuple[str, dict]:
    a = alias
    project_visible, project_params = engineering.visible_projects(p, f"{a}_vp", "doc_vp_")
    status = f"{a}.status = 'active' AND " if active_only else ""
    clause = (
        f"{status}({a}.classification = 'company'"
        f" OR ({a}.classification = 'department' AND {a}.department_id = ANY(CAST(:read_depts AS uuid[])))"
        f" OR ({a}.classification = 'confidential' AND {a}.department_id = ANY(CAST(:conf_depts AS uuid[])))"
        f" OR ({a}.classification = 'project' AND EXISTS (SELECT 1 FROM core.projects {a}_pp"
        f"     WHERE {a}_pp.company_id = {a}.company_id AND {a}_pp.id = {a}.project_id AND ({a}_pp.lead_id = :doc_me"
        f"     OR {a}_pp.created_by = :doc_me OR EXISTS (SELECT 1 FROM core.project_members {a}_pm"
        f"     WHERE {a}_pm.company_id = {a}_pp.company_id AND {a}_pm.project_id = {a}_pp.id AND {a}_pm.user_id = :doc_me)))))"
        f" AND ({a}.project_id IS NULL OR EXISTS (SELECT 1 FROM core.projects {a}_vp WHERE {a}_vp.company_id = {a}.company_id"
        f"     AND {a}_vp.id = {a}.project_id AND {a}_vp.deleted_at IS NULL"
        f"     AND ({a}_vp.access <> 'private' OR {project_visible})))"
    )
    return clause, {
        "read_depts": [str(x) for x in p.departments_with("documents.read")],
        "conf_depts": [str(x) for x in p.departments_with("documents.confidential.read")],
        "doc_me": p.user_id,
        **project_params,
    }


_DOC_COLUMNS = ("d.id, d.department_id, dep.name AS department_name, d.title, d.classification, d.current_version,"
                " d.updated_at, cv.index_status, f.file_name AS original_file_name, d.status, d.project_id,"
                " coalesce(f.size_bytes, cv.size_bytes) AS size_bytes")
_DOC_FROM = (" FROM core.documents d JOIN core.departments dep ON dep.company_id = d.company_id AND dep.id = d.department_id"
             " JOIN core.document_versions cv ON cv.document_id = d.id AND cv.version = d.current_version"
             " LEFT JOIN core.document_files f ON f.version_id = cv.id")
_DOC_SELECT = f"SELECT {_DOC_COLUMNS}{_DOC_FROM}"


def chunk(content: str) -> list[str]:
    """Split text into paragraph-aligned chunks of at most ``MAX_CHUNK_CHARS`` characters for search."""
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", content) if p.strip()]
    chunks: list[str] = []
    current = ""
    for para in paragraphs:
        while len(para) > MAX_CHUNK_CHARS:
            if current:
                chunks.append(current)
                current = ""
            chunks.append(para[:MAX_CHUNK_CHARS])
            para = para[MAX_CHUNK_CHARS:]
        if len(current) + len(para) + 2 > MAX_CHUNK_CHARS and current:
            chunks.append(current)
            current = para
        else:
            current = f"{current}\n\n{para}" if current else para
    if current:
        chunks.append(current)
    return chunks


def _check_content(content: str) -> bytes:
    raw = content.encode("utf-8")
    if not raw.strip():
        raise DocumentInvalidEncoding("The document is empty.")
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise DocumentTooLarge()
    return raw


def _insert_version(conn: Connection, p: Principal, doc_id: UUID, version: int, content: str,
                    original: Original | None = None) -> None:
    """Immutable version + chunks (+ the original PDF or Word file); the indexer embeds it later."""
    raw = _check_content(content)
    version_id = uuid4()
    conn.execute(
        text("INSERT INTO core.document_versions (id, company_id, document_id, version, content, content_sha256,"
             " size_bytes, created_by) VALUES (:id, core.current_company_id(), :doc, :ver, :content, :sha, :size, :u)"),
        {"id": version_id, "doc": doc_id, "ver": version, "content": content, "sha": hashlib.sha256(raw).hexdigest(),
         "size": len(raw), "u": p.user_id},
    )
    for i, piece in enumerate(chunk(content)):
        conn.execute(
            text("INSERT INTO core.document_chunks (id, company_id, document_id, version_id, chunk_index, content)"
                 " VALUES (:id, core.current_company_id(), :doc, :v, :i, :c)"),
            {"id": uuid4(), "doc": doc_id, "v": version_id, "i": i, "c": piece},
        )
    if original is not None:
        conn.execute(
            text("INSERT INTO core.document_files (version_id, company_id, file_name, media_type, size_bytes, sha256, data)"
                 " VALUES (:v, core.current_company_id(), :n, :m, :s, :h, :d)"),
            {"v": version_id, "n": original.file_name, "m": original.media_type, "s": len(original.raw),
             "h": hashlib.sha256(original.raw).hexdigest(), "d": original.raw},
        )


def store_document(
    conn: Connection, p: Principal, department_id: UUID, title: str, classification: str, content: str,
    original: Original | None = None, project_id: UUID | None = None,
) -> UUID:
    """Create a document and its first version in a department (``documents.write``), or in the library of one of its
    Work Hub projects."""
    p.require("documents.write", department_id)
    raw = _check_content(content)
    doc_id = uuid4()
    conn.execute(
        text("INSERT INTO core.documents (id, company_id, department_id, title, classification, created_by, project_id)"
             " VALUES (:id, core.current_company_id(), :d, :t, :c, :u, :pr)"),
        {"id": doc_id, "d": department_id, "t": title, "c": classification, "u": p.user_id, "pr": project_id},
    )
    _insert_version(conn, p, doc_id, 1, content, original)
    audit.record(conn, p.company_id, p.user_id, "documents.uploaded", "document", doc_id,
                 {"classification": classification, "size_bytes": len(raw)})
    return doc_id


def add_version(conn: Connection, p: Principal, document_id: UUID, content: str, original: Original | None = None) -> None:
    """Store ``content`` as the next version of a document the caller can read and write.

    The document row is locked, so two uploads at once get consecutive version numbers. 409 when the
    content is byte-for-byte the current version (a new version would change nothing)."""
    doc = open_document(conn, p, document_id)
    p.require("documents.write", doc.department_id)
    row = conn.execute(text("SELECT current_version FROM core.documents WHERE id = :id FOR UPDATE"),
                       {"id": document_id}).one()
    if hashlib.sha256(_check_content(content)).hexdigest() == doc.content_sha256:
        raise Conflict("This file is identical to the current version.")
    _insert_version(conn, p, document_id, row.current_version + 1, content, original)
    conn.execute(text("UPDATE core.documents SET current_version = current_version + 1, updated_at = now() WHERE id = :id"),
                 {"id": document_id})
    audit.record(conn, p.company_id, p.user_id, "documents.version_added", "document", document_id,
                 {"version": row.current_version + 1})


def open_document(conn: Connection, p: Principal, document_id: UUID, active_only: bool = True) -> DocumentContent:
    """Permission is re-checked every time a document is opened (evidence invariant). Archived documents open only
    with ``active_only=False`` (reading them in their library); they are never evidence."""
    clause, params = _visibility(p, active_only=active_only)
    row = conn.execute(
        text(f"SELECT {_DOC_COLUMNS}, cv.content, cv.content_sha256{_DOC_FROM} WHERE d.id = :id AND {clause}"),
        {"id": document_id, **params},
    ).mappings().first()
    if row is None:
        raise NotFound()
    return DocumentContent(**row)


# --- hybrid search ------------------------------------------------------------------------------
_HIT_SELECT = (
    "SELECT c.id AS chunk_id, d.id AS document_id, d.title AS document_title, dep.name AS department_name, v.version,"
    " c.chunk_index, c.content, v.created_at AS version_created_at"
)
_HIT_FROM = (
    " FROM core.document_chunks c"
    " JOIN core.document_versions v ON v.id = c.version_id"
    " JOIN core.documents d ON d.id = c.document_id AND d.current_version = v.version"
    " JOIN core.departments dep ON dep.company_id = d.company_id AND dep.id = d.department_id"
)
_DEPT_FILTER = " AND (CAST(:dept AS uuid) IS NULL OR d.department_id = :dept OR d.classification = 'company')"


# Question words and fillers (English and German). Without this, "how"/"wie" match nearly every
# chunk and the keyword list adds noise to rank fusion (measured in eval/retrieval.py).
_STOPWORDS = frozenset("""
a an and are as at be been before by can did do does for from get goes has have how i if in is it its many may
much my need of often on or our own per should that the there this to was we what when which who why will with
you your ab auf bei bis das dem den der des die darf ein eine einem einen einer für habe hat ich im in ist kann
mein meine mit muss müssen oder pro sie sind und unser von wann warum was welche wer werden wie wir wird zu zum zur
""".split())


def _keyword_candidates(conn: Connection, p: Principal, query: str, department_id: UUID | None,
                        require_all_terms: bool = False, not_indexed_only: bool = False) -> list[dict]:
    """OR-matching maximises recall (keyword-only search, fallback). Inside hybrid search the keyword
    list is a precision signal: every meaningful term must match (AND), and semantics come from vectors.
    ``not_indexed_only`` limits the search to versions the worker has not embedded yet."""
    terms = [t for t in re.findall(r"\w{2,}", query.lower()) if t not in _STOPWORDS][:12]
    if not terms:
        return []
    clause, params = _visibility(p)
    pending = " AND v.index_status <> 'indexed'" if not_indexed_only else ""
    return [dict(r) for r in conn.execute(
        text(f"{_HIT_SELECT}{_HIT_FROM}, websearch_to_tsquery('simple', :q) q"
             f" WHERE (c.tsv || to_tsvector('simple', d.title)) @@ q AND {clause}{_DEPT_FILTER}{pending}"
             " ORDER BY ts_rank(c.tsv || to_tsvector('simple', d.title), q) DESC, c.id LIMIT :n"),
        {"q": " ".join(terms) if require_all_terms else " or ".join(terms), "dept": department_id, "n": CANDIDATES, **params},
    ).mappings()]


def _vector_candidates(conn: Connection, p: Principal, vector: list[float], model: str,
                       department_id: UUID | None) -> list[dict]:
    stored = conn.execute(text(
        "SELECT DISTINCT embedding_dims FROM core.document_versions"
        " WHERE embedding_model = :m AND index_status = 'indexed' AND embedding_dims IS NOT NULL"
    ), {"m": model}).scalars().all()
    if stored and len(vector) not in stored:
        raise EmbeddingError("EMBEDDING_DIMENSION_MISMATCH")  # degrade to keyword search, never a database error
    clause, params = _visibility(p)
    return [dict(r) for r in conn.execute(
        text(f"{_HIT_SELECT}, c.embedding <=> CAST(:qv AS vector) AS distance{_HIT_FROM}"
             f" WHERE c.embedding_model = :model AND c.embedding_dims = :dims AND {clause}{_DEPT_FILTER}"
             " AND c.embedding <=> CAST(:qv AS vector) <= :max_d"
             " ORDER BY distance, c.id LIMIT :n"),
        {"qv": to_pgvector(vector), "model": model, "dims": len(vector), "max_d": get_settings().vector_max_distance,
         "dept": department_id, "n": CANDIDATES, **params},
    ).mappings()]


def fuse(keyword: list[dict], vector: list[dict], limit: int) -> list[SearchHit]:
    """Reciprocal Rank Fusion: score = sum over lists of 1 / (RRF_K + rank)."""
    merged: dict[UUID, dict] = {}
    for rank, row in enumerate(keyword, start=1):
        merged[row["chunk_id"]] = {**row, "keyword_rank": rank, "vector_rank": None, "distance": None,
                                   "score": 1 / (RRF_K + rank)}
    for rank, row in enumerate(vector, start=1):
        entry = merged.setdefault(row["chunk_id"], {**row, "keyword_rank": None, "score": 0.0})
        entry.update(vector_rank=rank, distance=round(float(row["distance"]), 4))
        entry["score"] += 1 / (RRF_K + rank)
    hits = []
    for entry in merged.values():
        match = "both" if entry["keyword_rank"] and entry["vector_rank"] else ("keyword" if entry["keyword_rank"] else "semantic")
        hits.append(SearchHit(**{k: v for k, v in entry.items() if k in SearchHit.model_fields and k != "match"},
                              match=match))
    hits.sort(key=lambda h: (-h.score, h.keyword_rank or 10**6, h.vector_rank or 10**6))
    return hits[:limit]


def hybrid_search(conn: Connection, p: Principal, query: str, department_id: UUID | None = None, limit: int = 6,
                  mode: SearchMode = "hybrid", query_vector: list[float] | None = None,
                  query_error: str | None = None) -> SearchResult:
    """`query_vector` / `query_error` let callers embed the query before opening a transaction."""
    limit = min(limit, 20)
    embedder = get_embedder() if mode != "keyword" else None
    keyword: list[dict] = []
    vector: list[dict] = []
    degraded = None
    if mode != "keyword":
        if embedder is None:
            degraded = "EMBEDDINGS_DISABLED"
        elif query_error:
            degraded = query_error
        else:
            try:
                qv = query_vector or embedder.embed_query(query)
                vector = _vector_candidates(conn, p, qv, embedder.model, department_id)
            except EmbeddingError as exc:
                degraded = exc.code  # fall back to keyword-only; access rules are unchanged
    if mode == "keyword" or (mode == "hybrid" and degraded):
        keyword = _keyword_candidates(conn, p, query, department_id)                       # recall-oriented
    elif mode == "hybrid":
        keyword = _keyword_candidates(conn, p, query, department_id, require_all_terms=True)  # precision signal
        # A version the worker has not embedded yet has no vector to be found by meaning: until it has,
        # it competes on any query term, so a document uploaded a moment ago is not invisible.
        seen = {r["chunk_id"] for r in keyword}
        keyword += [r for r in _keyword_candidates(conn, p, query, department_id, not_indexed_only=True)
                    if r["chunk_id"] not in seen]
    effective = "keyword" if mode == "keyword" or (degraded and mode == "hybrid") else mode
    return SearchResult(hits=fuse(keyword, vector, limit), mode=effective, degraded=degraded,
                        embedding_model=embedder.model if embedder and not degraded else None)


def search_documents(conn: Connection, p: Principal, query: str, department_id: UUID | None = None,
                     limit: int = 6) -> list[SearchHit]:
    """Hybrid search returning only the hits (see ``hybrid_search``)."""
    return hybrid_search(conn, p, query, department_id, limit).hits


# --- routes ------------------------------------------------------------------------------
@router.get("/departments/{department_id}/documents", response_model=list[DocumentView])
def api_list_documents(department_id: UUID, p: Principal = Depends(current_principal)):
    """Documents of a department the person may read, most recently changed first."""
    with tx(p) as conn:
        load_department(conn, department_id, "documents")
        clause, params = _visibility(p)
        rows = conn.execute(
            text(f"{_DOC_SELECT} WHERE d.department_id = :d AND d.project_id IS NULL AND {clause}"
                 " ORDER BY d.updated_at DESC LIMIT 200"),
            {"d": department_id, **params},
        ).mappings()
        return [DocumentView(**r) for r in rows]


def _safe_file_name(name: str | None, kind: str) -> str:
    """The uploaded file's own name, without folders or control characters, for showing and downloading."""
    base = re.split(r"[\\/]", name or "")[-1]
    base = "".join(ch for ch in base if unicodedata.category(ch)[0] != "C").strip()[:200]
    return base or f"document.{kind}"


async def _read_upload(file: UploadFile) -> tuple[str, Original | None]:
    """Text (from a text file, or extracted from a PDF, Word or Excel file) and, for those, the original."""
    raw = await file.read(MAX_ORIGINAL_BYTES + 1)
    if len(raw) > MAX_ORIGINAL_BYTES:
        raise DocumentTooLarge()
    kind = kind_of(raw)
    if kind != "text":
        content = await run_in_threadpool(extract_text, raw, kind)   # an isolated process with a time limit
        if len(content.encode("utf-8")) > MAX_DOCUMENT_BYTES:
            raise DocumentTooLarge()
        return content, Original(file_name=_safe_file_name(file.filename, kind), media_type=MEDIA_TYPES[kind], raw=raw)
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise DocumentTooLarge()
    try:
        content = raw.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise DocumentInvalidEncoding() from exc
    if "\x00" in content:
        raise DocumentInvalidEncoding()
    return content, None


@router.post("/departments/{department_id}/documents", response_model=DocumentView, status_code=201)
async def api_upload_document(
    department_id: UUID,
    title: Annotated[str, Form(min_length=2, max_length=200)],
    classification: Annotated[Classification, Form()],
    file: UploadFile = File(...),
    p: Principal = Depends(current_principal),
):
    """Upload a document with a classification: UTF-8 text or Markdown (max 1 MiB), or PDF or Word .docx (max 10 MiB;
    its text is extracted for search and answers, and the original is kept for download)."""
    if classification == "project":
        raise Invalid('"Project members" is for documents in a Work Hub project\'s library.')
    content, original = await _read_upload(file)
    title = title.strip()
    if len(title) < 2:
        raise Invalid("The title needs at least two visible characters.")
    with tx(p) as conn:
        load_department(conn, department_id, "documents")
        doc_id = store_document(conn, p, department_id, title, classification, content, original)
        return open_document(conn, p, doc_id)


@router.post("/documents/{document_id}/versions", response_model=DocumentView, status_code=201)
async def api_add_version(document_id: UUID, file: UploadFile = File(...), p: Principal = Depends(current_principal)):
    """Upload a new version (text, Markdown, PDF or Word). The previous version stays stored but is no longer searched."""
    content, original = await _read_upload(file)
    with tx(p) as conn:
        add_version(conn, p, document_id, content, original)
        return open_document(conn, p, document_id)


@router.get("/documents/{document_id}", response_model=DocumentContent)
def api_open_document(document_id: UUID, p: Principal = Depends(current_principal)):
    """Open the current version of a document, also an archived one. Permission is re-checked on every open."""
    with tx(p) as conn:
        return open_document(conn, p, document_id, active_only=False)


@router.get("/documents/{document_id}/original")
def api_download_original(document_id: UUID, p: Principal = Depends(current_principal)):
    """Download the original PDF, Word or Excel file of the current version. Permission is re-checked like any open;
    404 when the version came from a text upload. Each download is audited."""
    with tx(p) as conn:
        doc = open_document(conn, p, document_id, active_only=False)
        row = conn.execute(text(
            "SELECT f.file_name, f.media_type, f.data FROM core.document_files f JOIN core.document_versions v"
            " ON v.id = f.version_id WHERE v.document_id = :d AND v.version = :v"),
            {"d": document_id, "v": doc.current_version}).first()
        if row is None:
            raise NotFound()
        audit.record(conn, p.company_id, p.user_id, "documents.original_downloaded", "document", document_id,
                     {"version": doc.current_version})
    ascii_name = row.file_name.encode("ascii", "replace").decode().replace('"', "'").replace("?", "_")
    return Response(bytes(row.data), media_type=row.media_type, headers={
        "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(row.file_name)}"})


@router.post("/documents/{document_id}/archive", response_model=DocumentView)
def api_archive_document(document_id: UUID, p: Principal = Depends(current_principal)):
    """Archive a document. It stays stored but is no longer listed or searched. Requires ``documents.write``."""
    with tx(p) as conn:
        doc = open_document(conn, p, document_id)
        p.require("documents.write", doc.department_id)
        conn.execute(text("UPDATE core.documents SET status = 'archived', updated_at = now() WHERE id = :id"),
                     {"id": document_id})
        audit.record(conn, p.company_id, p.user_id, "documents.archived", "document", document_id)
        return doc.model_copy(update={"status": "archived"})


@router.post("/documents/{document_id}/restore", response_model=DocumentView)
def api_restore_document(document_id: UUID, p: Principal = Depends(current_principal)):
    """Make an archived document active again: listed, searched and used by the assistant. Requires
    ``documents.write``. 409 when it is not archived."""
    with tx(p) as conn:
        doc = open_document(conn, p, document_id, active_only=False)
        p.require("documents.write", doc.department_id)
        if doc.status != "archived":
            raise Conflict("This document is not archived.")
        conn.execute(text("UPDATE core.documents SET status = 'active', updated_at = now() WHERE id = :id"),
                     {"id": document_id})
        audit.record(conn, p.company_id, p.user_id, "documents.restored", "document", document_id)
        return open_document(conn, p, document_id)


# --- project libraries -------------------------------------------------------------------------------------------
class AssistantProjectLink(BaseModel):
    id: UUID
    name: str


class ProjectLibrary(BaseModel):
    id: UUID
    code: str
    name: str
    department_id: UUID
    department_name: str
    lead_name: str | None
    status: str
    document_count: int                  # active documents you may read
    can_write: bool                      # you may add, version and archive documents here
    assistant_projects: list[AssistantProjectLink]   # your own assistant projects that read this library


def _library_project(conn: Connection, p: Principal, project_id: UUID):
    """The Work Hub project, when the person may see it, else 404."""
    visible, params = engineering.visible_projects(p)
    row = conn.execute(text(f"SELECT p.id, p.code, p.department_id FROM core.projects p WHERE p.id = :id"
                            f" AND p.deleted_at IS NULL AND {visible}"), {**params, "id": project_id}).first()
    if row is None:
        raise NotFound()
    return row


@router.get("/knowledge/projects", response_model=list[ProjectLibrary])
def api_project_libraries(p: Principal = Depends(current_principal)):
    """Every Work Hub project you may see, each with its own document library."""
    with tx(p) as conn:
        visible, params = engineering.visible_projects(p)
        clause, doc_params = _visibility(p)
        rows = conn.execute(text(
            "SELECT p.id, p.code, p.name, p.department_id, dep.name AS department_name, lu.display_name AS lead_name,"
            f" p.status, (SELECT count(*) FROM core.documents d WHERE d.project_id = p.id AND {clause}) AS document_count"
            " FROM core.projects p JOIN core.departments dep ON dep.company_id = p.company_id AND dep.id = p.department_id"
            " LEFT JOIN core.users lu ON lu.id = p.lead_id"
            f" WHERE p.deleted_at IS NULL AND {visible} ORDER BY p.code LIMIT 300"), {**params, **doc_params}).mappings().all()
        links: dict[UUID, list[AssistantProjectLink]] = {}
        for a in conn.execute(text("SELECT id, name, hub_project_id FROM conv.projects WHERE hub_project_id = ANY(:ids)"
                                   " ORDER BY lower(name)"), {"ids": [r["id"] for r in rows]}).mappings():
            links.setdefault(a["hub_project_id"], []).append(AssistantProjectLink(id=a["id"], name=a["name"]))
        writable = set(p.departments_with("documents.write"))
        return [ProjectLibrary(**r, can_write=r["department_id"] in writable or p.has_company_wide("documents.write"),
                               assistant_projects=links.get(r["id"], [])) for r in rows]


@router.get("/knowledge/projects/{project_id}/documents", response_model=list[DocumentView])
def api_project_documents(project_id: UUID, archived: bool = False, p: Principal = Depends(current_principal)):
    """The project library's documents you may read: active ones, or with ``archived`` the archived ones."""
    with tx(p) as conn:
        _library_project(conn, p, project_id)
        clause, params = _visibility(p, active_only=False)
        rows = conn.execute(text(
            f"{_DOC_SELECT} WHERE d.project_id = :pr AND d.status = :st AND {clause} ORDER BY lower(d.title) LIMIT 300"),
            {"pr": project_id, "st": "archived" if archived else "active", **params}).mappings()
        return [DocumentView(**r) for r in rows]


@router.post("/knowledge/projects/{project_id}/documents", response_model=DocumentView, status_code=201)
async def api_add_project_document(
    project_id: UUID,
    classification: Annotated[Classification, Form()] = "project",
    title: Annotated[str, Form(max_length=200)] = "",
    file: UploadFile = File(...),
    p: Principal = Depends(current_principal),
):
    """Add a document to a Work Hub project's library (``documents.write`` in the project's department). The title
    defaults to the file name. 409 when the library already has an active document with this title."""
    content, original = await _read_upload(file)
    title = title.strip() or re.sub(r"\.[^.]+$", "", _safe_file_name(file.filename, "txt")).strip()
    if len(title) < 2:
        raise Invalid("The title needs at least two visible characters.")
    with tx(p) as conn:
        project = _library_project(conn, p, project_id)
        p.require("documents.write", project.department_id)
        if classification == "project" and not conn.execute(text(
                "SELECT 1 FROM core.projects p WHERE p.id = :id AND (p.lead_id = :u OR p.created_by = :u OR EXISTS ("
                " SELECT 1 FROM core.project_members m WHERE m.project_id = p.id AND m.user_id = :u))"),
                {"id": project_id, "u": p.user_id}).first():
            raise Invalid("Only the project's lead and members can read a \"Project members\" document, and you are"
                          " not one of them. Choose who can read it, or ask the lead to add you.")
        if conn.execute(text("SELECT 1 FROM core.documents WHERE project_id = :pr AND status = 'active'"
                             " AND lower(title) = lower(:t)"), {"pr": project_id, "t": title}).first():
            raise Conflict(f'{project.code} already has "{title}". Use New version on it instead.',
                           code="DOCUMENT_TITLE_TAKEN")
        doc_id = store_document(conn, p, project.department_id, title, classification, content, original, project_id)
        return open_document(conn, p, doc_id)


@router.get("/documents-search", response_model=SearchResult)
def api_search(q: Annotated[str, StringConstraints(min_length=2, max_length=300)], department_id: UUID | None = None,
               mode: SearchMode = Query("hybrid"), p: Principal = Depends(current_principal)):
    # Embed the query before opening a transaction, so no pooled connection waits on the model.
    """Search documents (hybrid, keyword or vector). Only documents the person may read are candidates; when the
    query cannot be embedded, search falls back to keywords and says so."""
    embedder = get_embedder() if mode != "keyword" else None
    vector, error = None, None
    if embedder is not None:
        try:
            vector = embedder.embed_query(q)
        except EmbeddingError as exc:
            error = exc
    with tx(p) as conn:
        return hybrid_search(conn, p, q, department_id, limit=10, mode=mode, query_vector=vector,
                             query_error=error.code if error else None)
