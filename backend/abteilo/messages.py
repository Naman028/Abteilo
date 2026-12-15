"""Messages: direct and group chats, team channels, files shared in them, and a personal encrypted vault.

Who reads what:
- a direct or group chat: its members only (`core.chat_members`);
- a department's General channel: the department's members, and people who manage every department;
- a Work Hub project's channel: whoever may see the project (``engineering.visible_projects``), while it is not deleted.
Channels are made the first time someone who may read them lists their chats.

Files shared in a chat are stored with the message (up to ``MAX_FILE_BYTES``) and served only as downloads. The vault
stores what the browser encrypted (AES-GCM, key derived from a passphrase the server never sees): ciphertext, IV and a
check value. Only its owner reads it (row-level policy), and deleting wipes the ciphertext.
"""

import base64
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile
from pydantic import BaseModel, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from abteilo import audit
from abteilo.authz import Principal
from abteilo.deps import current_principal, tx
from abteilo.errors import Conflict, Invalid, NotFound
from abteilo.extract import MAX_ORIGINAL_BYTES
from abteilo.modules import engineering

router = APIRouter(prefix="/api/messages", tags=["messages"])

MAX_FILE_BYTES = MAX_ORIGINAL_BYTES
MAX_FILES = 10
PAGE = 200
VaultLabel = Literal["Confidential", "Restricted", "Personal data", "Contract"]


class Person(BaseModel):
    user_id: UUID
    name: str
    title: str | None
    presence: Literal["available", "away", "offline"]


class LastMessage(BaseModel):
    author_name: str
    mine: bool
    body: str
    files: int
    at: datetime


class ChatView(BaseModel):
    id: UUID
    kind: Literal["dm", "group", "channel"]
    title: str
    team: str | None
    team_id: UUID | None
    project_code: str | None
    members: list[Person]
    member_count: int
    last: LastMessage | None
    unread: int


class ChatList(BaseModel):
    chats: list[ChatView]
    people: list[Person]
    max_file_bytes: int


class FileView(BaseModel):
    id: UUID
    name: str
    media_type: str
    size_bytes: int


class MessageView(BaseModel):
    id: UUID
    author_id: UUID
    author_name: str
    mine: bool
    body: str
    created_at: datetime
    files: list[FileView]


class SharedFile(FileView):
    chat_id: UUID
    chat_title: str
    shared_by: str
    mine: bool
    created_at: datetime


class NewDirect(BaseModel):
    user_id: UUID


class NewGroup(BaseModel):
    user_ids: list[UUID]
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] = ""


class VaultKey(BaseModel):
    salt: str
    check_iv: str
    check_data: str


class VaultItem(BaseModel):
    id: UUID
    name: str
    label: VaultLabel
    media_type: str
    size_bytes: int
    created_at: datetime


class Vault(BaseModel):
    key: VaultKey | None
    items: list[VaultItem]
    max_file_bytes: int


def _b64(data: bytes) -> str:
    return base64.b64encode(bytes(data)).decode()


def _unb64(value: str, length: int | None = None, field: str = "value") -> bytes:
    try:
        raw = base64.b64decode(value, validate=True)
    except ValueError as exc:
        raise Invalid(f"{field} is not valid base64.") from exc
    if length is not None and len(raw) != length:
        raise Invalid(f"{field} has the wrong length.")
    return raw


def _visible(p: Principal) -> tuple[str, dict]:
    """SQL condition (on chat alias ``c``) for the chats the person may read."""
    projects, params = engineering.visible_projects(p, "vp", "msg_vp_")
    sql = (
        "((c.kind IN ('dm', 'group') AND EXISTS (SELECT 1 FROM core.chat_members cm WHERE cm.chat_id = c.id AND cm.user_id = :msg_me))"
        " OR (c.kind = 'channel' AND c.project_id IS NULL AND (:msg_all OR c.department_id = ANY(CAST(:msg_depts AS uuid[]))))"
        " OR (c.kind = 'channel' AND c.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM core.projects vp"
        f"   WHERE vp.company_id = c.company_id AND vp.id = c.project_id AND vp.deleted_at IS NULL AND {projects})))"
    )
    return sql, {**params, "msg_me": p.user_id, "msg_all": p.has_company_wide("department.manage"),
                 "msg_depts": [str(d) for d in p.member_departments]}


def _ensure_channels(conn, p: Principal) -> None:
    """A General channel for every department the person may read, and a channel for every project they may see."""
    all_teams = p.has_company_wide("department.manage")
    conn.execute(text(
        "INSERT INTO core.chats (id, company_id, kind, department_id) SELECT gen_random_uuid(), d.company_id, 'channel', d.id"
        " FROM core.departments d WHERE d.status = 'active' AND (:all OR d.id = ANY(CAST(:depts AS uuid[])))"
        " ON CONFLICT DO NOTHING"), {"all": all_teams, "depts": [str(d) for d in p.member_departments]})
    projects, params = engineering.visible_projects(p, "p", "ch_")
    conn.execute(text(
        "INSERT INTO core.chats (id, company_id, kind, department_id, project_id)"
        " SELECT gen_random_uuid(), p.company_id, 'channel', p.department_id, p.id FROM core.projects p"
        f" WHERE p.deleted_at IS NULL AND {projects} ON CONFLICT DO NOTHING"), params)


def _presence(conn) -> dict[UUID, str]:
    rows = conn.execute(text(
        "SELECT user_id, max(last_seen_at) > now() - interval '5 minutes' AS on, max(last_seen_at) > now() - interval '30 minutes' AS near"
        " FROM core.sessions WHERE company_id = core.current_company_id() AND revoked_at IS NULL AND expires_at > now()"
        " GROUP BY user_id")).all()
    return {r.user_id: "available" if r.on else "away" if r.near else "offline" for r in rows}


def _people(conn) -> list[Person]:
    presence = _presence(conn)
    rows = conn.execute(text(
        "SELECT u.id, u.display_name, m.title FROM core.memberships m JOIN core.users u ON u.id = m.user_id"
        " WHERE m.company_id = core.current_company_id() AND m.status = 'active' AND u.status = 'active'"
        " ORDER BY u.display_name LIMIT 2000")).all()
    return [Person(user_id=r.id, name=r.display_name, title=r.title, presence=presence.get(r.id, "offline")) for r in rows]


def _chats(conn, p: Principal, chat_id: UUID | None = None) -> list[ChatView]:
    visible, params = _visible(p)
    rows = conn.execute(text(
        "SELECT c.id, c.kind, c.name, d.id AS department_id, d.name AS team, pr.code AS project_code, pr.name AS project_name,"
        " c.last_message_at, r.last_read_at,"
        " (SELECT count(*) FROM core.chat_messages m WHERE m.chat_id = c.id AND m.author_id <> :msg_me"
        "   AND m.created_at > coalesce(r.last_read_at, '-infinity')) AS unread"
        " FROM core.chats c LEFT JOIN core.projects pr ON pr.company_id = c.company_id AND pr.id = c.project_id"
        " LEFT JOIN core.departments d ON d.company_id = c.company_id AND d.id = coalesce(pr.department_id, c.department_id)"
        " LEFT JOIN core.chat_reads r ON r.chat_id = c.id AND r.user_id = :msg_me"
        f" WHERE {visible} AND (CAST(:only AS uuid) IS NULL OR c.id = :only)"
        " ORDER BY c.last_message_at DESC NULLS LAST, c.created_at LIMIT 500"), {**params, "only": chat_id}).all()
    if not rows:
        return []
    ids = [r.id for r in rows]
    presence = _presence(conn)
    members: dict[UUID, list[Person]] = {}
    for m in conn.execute(text(
            "SELECT cm.chat_id, u.id, u.display_name, ms.title FROM core.chat_members cm JOIN core.users u ON u.id = cm.user_id"
            " JOIN core.memberships ms ON ms.company_id = cm.company_id AND ms.user_id = cm.user_id"
            " WHERE cm.chat_id = ANY(CAST(:ids AS uuid[])) ORDER BY u.display_name"), {"ids": [str(i) for i in ids]}):
        members.setdefault(m.chat_id, []).append(
            Person(user_id=m.id, name=m.display_name, title=m.title, presence=presence.get(m.id, "offline")))
    last = {r.chat_id: r for r in conn.execute(text(
        "SELECT DISTINCT ON (m.chat_id) m.chat_id, m.author_id, u.display_name, m.body, m.created_at,"
        " (SELECT count(*) FROM core.chat_files f WHERE f.message_id = m.id) AS files"
        " FROM core.chat_messages m JOIN core.users u ON u.id = m.author_id WHERE m.chat_id = ANY(CAST(:ids AS uuid[]))"
        " ORDER BY m.chat_id, m.created_at DESC"), {"ids": [str(i) for i in ids]})}
    counts = dict(conn.execute(text(
        "SELECT c.id, CASE WHEN c.kind <> 'channel' THEN (SELECT count(*) FROM core.chat_members cm WHERE cm.chat_id = c.id)"
        " ELSE (SELECT count(*) FROM (SELECT ra.user_id FROM core.role_assignments ra WHERE ra.company_id = c.company_id"
        "   AND ra.department_id = c.department_id AND ra.revoked_at IS NULL UNION SELECT pm.user_id FROM core.project_members pm"
        "   WHERE pm.company_id = c.company_id AND pm.project_id = c.project_id) people) END"
        " FROM core.chats c WHERE c.id = ANY(CAST(:ids AS uuid[]))"), {"ids": [str(i) for i in ids]}).all())
    out = []
    for r in rows:
        people = members.get(r.id, [])
        others = [m for m in people if m.user_id != p.user_id]
        if r.kind == "dm":
            title = others[0].name if others else p.display_name
        elif r.kind == "group":
            title = r.name or ", ".join(m.name for m in others) or "Group chat"
        else:
            title = f"{r.project_code} {r.project_name}" if r.project_code else "General"
        lm = last.get(r.id)
        out.append(ChatView(
            id=r.id, kind=r.kind, title=title, team=r.team, team_id=r.department_id, project_code=r.project_code,
            members=people, member_count=counts.get(r.id, len(people)), unread=r.unread,
            last=LastMessage(author_name=lm.display_name, mine=lm.author_id == p.user_id, body=lm.body[:200], files=lm.files,
                             at=lm.created_at) if lm else None))
    return out


def _chat(conn, p: Principal, chat_id: UUID) -> ChatView:
    found = _chats(conn, p, chat_id)
    if not found:
        raise NotFound()
    return found[0]


def _messages(conn, p: Principal, chat_id: UUID, after: datetime | None = None) -> list[MessageView]:
    rows = conn.execute(text(
        "SELECT * FROM (SELECT m.id, m.author_id, u.display_name, m.body, m.created_at FROM core.chat_messages m"
        " JOIN core.users u ON u.id = m.author_id WHERE m.chat_id = :c AND (CAST(:after AS timestamptz) IS NULL OR m.created_at > :after)"
        " ORDER BY m.created_at DESC LIMIT :n) x ORDER BY created_at"), {"c": chat_id, "after": after, "n": PAGE}).all()
    files: dict[UUID, list[FileView]] = {}
    if rows:
        for f in conn.execute(text("SELECT id, message_id, name, media_type, size_bytes FROM core.chat_files"
                                   " WHERE message_id = ANY(CAST(:ids AS uuid[])) ORDER BY created_at, name"),
                              {"ids": [str(r.id) for r in rows]}):
            files.setdefault(f.message_id, []).append(FileView(id=f.id, name=f.name, media_type=f.media_type, size_bytes=f.size_bytes))
    return [MessageView(id=r.id, author_id=r.author_id, author_name=r.display_name, mine=r.author_id == p.user_id, body=r.body,
                        created_at=r.created_at, files=files.get(r.id, [])) for r in rows]


@router.get("/chats", response_model=ChatList)
def api_chats(p: Principal = Depends(current_principal)):
    """Your chats and channels with unread counts, and the people you can start a chat with."""
    with tx(p) as conn:
        _ensure_channels(conn, p)
        return ChatList(chats=_chats(conn, p), people=_people(conn), max_file_bytes=MAX_FILE_BYTES)


@router.post("/direct", response_model=ChatView)
def api_direct(body: NewDirect, p: Principal = Depends(current_principal)):
    """The direct chat with one person, made the first time."""
    if body.user_id == p.user_id:
        raise Invalid("Choose someone other than yourself.")
    key = ":".join(sorted((str(p.user_id), str(body.user_id))))
    with tx(p) as conn:
        if conn.execute(text("SELECT 1 FROM core.memberships WHERE company_id = core.current_company_id() AND user_id = :u"
                             " AND status = 'active'"), {"u": body.user_id}).first() is None:
            raise NotFound()
        chat_id = conn.execute(text("SELECT id FROM core.chats WHERE kind = 'dm' AND dm_key = :k"), {"k": key}).scalar()
        if chat_id is None:
            chat_id = uuid4()
            conn.execute(text("INSERT INTO core.chats (id, company_id, kind, dm_key, created_by) VALUES (:i, :c, 'dm', :k, :u)"
                              " ON CONFLICT DO NOTHING"), {"i": chat_id, "c": p.company_id, "k": key, "u": p.user_id})
            chat_id = conn.execute(text("SELECT id FROM core.chats WHERE kind = 'dm' AND dm_key = :k"), {"k": key}).scalar_one()
            conn.execute(text("INSERT INTO core.chat_members (company_id, chat_id, user_id) VALUES (:c, :i, :a), (:c, :i, :b)"
                              " ON CONFLICT DO NOTHING"), {"c": p.company_id, "i": chat_id, "a": p.user_id, "b": body.user_id})
        return _chat(conn, p, chat_id)


@router.post("/groups", response_model=ChatView, status_code=201)
def api_group(body: NewGroup, p: Principal = Depends(current_principal)):
    """A group chat with you and at least two other people."""
    others = {u for u in body.user_ids if u != p.user_id}
    if len(others) < 2 or len(others) > 50:
        raise Invalid("Choose between 2 and 50 other people for a group chat.")
    with tx(p) as conn:
        found = conn.execute(text("SELECT count(*) FROM core.memberships WHERE company_id = core.current_company_id()"
                                  " AND status = 'active' AND user_id = ANY(CAST(:u AS uuid[]))"),
                             {"u": [str(u) for u in others]}).scalar_one()
        if found != len(others):
            raise NotFound()
        chat_id = uuid4()
        conn.execute(text("INSERT INTO core.chats (id, company_id, kind, name, created_by) VALUES (:i, :c, 'group', :n, :u)"),
                     {"i": chat_id, "c": p.company_id, "n": body.name or None, "u": p.user_id})
        for u in (p.user_id, *others):
            conn.execute(text("INSERT INTO core.chat_members (company_id, chat_id, user_id) VALUES (:c, :i, :u)"),
                         {"c": p.company_id, "i": chat_id, "u": u})
        return _chat(conn, p, chat_id)


@router.get("/chats/{chat_id}/messages", response_model=list[MessageView])
def api_messages(chat_id: UUID, after: datetime | None = Query(None), p: Principal = Depends(current_principal)):
    """The latest messages of a chat you may read (``after`` returns only newer ones, for polling)."""
    with tx(p) as conn:
        _chat(conn, p, chat_id)
        return _messages(conn, p, chat_id, after)


@router.post("/chats/{chat_id}/read", status_code=204)
def api_read(chat_id: UUID, p: Principal = Depends(current_principal)):
    """Mark the chat read up to now."""
    with tx(p) as conn:
        _chat(conn, p, chat_id)
        conn.execute(text("INSERT INTO core.chat_reads (company_id, chat_id, user_id, last_read_at) VALUES (:c, :i, :u, now())"
                          " ON CONFLICT (chat_id, user_id) DO UPDATE SET last_read_at = now()"),
                     {"c": p.company_id, "i": chat_id, "u": p.user_id})


@router.post("/chats/{chat_id}/messages", response_model=MessageView, status_code=201)
async def api_send(chat_id: UUID, body: Annotated[str, Form(max_length=4000)] = "",
                   files: list[UploadFile] = File(default_factory=list), p: Principal = Depends(current_principal)):
    """Post a message with up to 10 files. Files are kept with the message and shared with everyone in the chat."""
    body = body.strip()
    if len(files) > MAX_FILES:
        raise Invalid(f"Send at most {MAX_FILES} files at once.")
    loaded = []
    for f in files:
        data = await f.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise Invalid(f"{f.filename} is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB.", "FILE_TOO_LARGE")
        name = (f.filename or "file").replace("\\", "/").rsplit("/", 1)[-1].strip()[:200] or "file"
        loaded.append((name, (f.content_type or "application/octet-stream")[:120], data))
    if not body and not loaded:
        raise Invalid("Write a message or attach a file.")
    with tx(p) as conn:
        _chat(conn, p, chat_id)
        message_id = uuid4()
        conn.execute(text("INSERT INTO core.chat_messages (id, company_id, chat_id, author_id, body) VALUES (:i, :c, :ch, :u, :b)"),
                     {"i": message_id, "c": p.company_id, "ch": chat_id, "u": p.user_id, "b": body})
        for name, media_type, data in loaded:
            conn.execute(text("INSERT INTO core.chat_files (id, company_id, chat_id, message_id, name, media_type, size_bytes, data)"
                              " VALUES (:i, :c, :ch, :m, :n, :t, :s, :d)"),
                         {"i": uuid4(), "c": p.company_id, "ch": chat_id, "m": message_id, "n": name, "t": media_type,
                          "s": len(data), "d": data})
        conn.execute(text("UPDATE core.chats SET last_message_at = now() WHERE id = :i"), {"i": chat_id})
        conn.execute(text("INSERT INTO core.chat_reads (company_id, chat_id, user_id, last_read_at) VALUES (:c, :i, :u, now())"
                          " ON CONFLICT (chat_id, user_id) DO UPDATE SET last_read_at = now()"),
                     {"c": p.company_id, "i": chat_id, "u": p.user_id})
        return next(m for m in _messages(conn, p, chat_id) if m.id == message_id)


@router.get("/files", response_model=list[SharedFile])
def api_files(q: Annotated[str, Query(max_length=100)] = "", p: Principal = Depends(current_principal)):
    """Every file shared in the chats and channels you may read, newest first."""
    with tx(p) as conn:
        _ensure_channels(conn, p)
        titles = {c.id: c.title if c.kind != "channel" else f"{c.team} / {c.title}" for c in _chats(conn, p)}
        if not titles:
            return []
        rows = conn.execute(text(
            "SELECT f.id, f.chat_id, f.name, f.media_type, f.size_bytes, f.created_at, u.display_name, m.author_id"
            " FROM core.chat_files f JOIN core.chat_messages m ON m.id = f.message_id JOIN core.users u ON u.id = m.author_id"
            " WHERE f.chat_id = ANY(CAST(:ids AS uuid[])) AND (:q = '' OR f.name ILIKE '%' || :q || '%')"
            " ORDER BY f.created_at DESC LIMIT 500"), {"ids": [str(i) for i in titles], "q": q.strip()}).all()
    return [SharedFile(id=r.id, chat_id=r.chat_id, chat_title=titles[r.chat_id], name=r.name, media_type=r.media_type,
                       size_bytes=r.size_bytes, shared_by=r.display_name, mine=r.author_id == p.user_id, created_at=r.created_at)
            for r in rows]


def _download(name: str, media_type: str, data: bytes) -> Response:
    ascii_name = name.encode("ascii", "replace").decode().replace('"', "'").replace("?", "_")
    # Always a download, never rendered by the browser as a page of this site.
    return Response(bytes(data), media_type=media_type if "/" in media_type else "application/octet-stream", headers={
        "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}",
        "Content-Security-Policy": "sandbox; default-src 'none'"})


@router.get("/files/{file_id}")
def api_file(file_id: UUID, p: Principal = Depends(current_principal)):
    """Download a shared file, if you may read the chat it was shared in."""
    with tx(p) as conn:
        row = conn.execute(text("SELECT chat_id, name, media_type, data FROM core.chat_files WHERE id = :i"), {"i": file_id}).first()
        if row is None:
            raise NotFound()
        _chat(conn, p, row.chat_id)
    return _download(row.name, row.media_type, row.data)


# --- Vault ----------------------------------------------------------------------------------------------------------

def _vault_items(conn) -> list[VaultItem]:
    return [VaultItem(**r) for r in conn.execute(text(
        "SELECT id, name, label, media_type, size_bytes, created_at FROM core.vault_items WHERE deleted_at IS NULL"
        " ORDER BY created_at DESC LIMIT 1000")).mappings()]


@router.get("/vault", response_model=Vault)
def api_vault(p: Principal = Depends(current_principal)):
    """Your vault: its passphrase check (salt, IV, encrypted check value) and the list of files. Never any key."""
    with tx(p) as conn:
        key = conn.execute(text("SELECT salt, check_iv, check_data FROM core.vault_keys WHERE user_id = :u"), {"u": p.user_id}).first()
        return Vault(key=VaultKey(salt=_b64(key.salt), check_iv=_b64(key.check_iv), check_data=_b64(key.check_data)) if key else None,
                     items=_vault_items(conn), max_file_bytes=MAX_FILE_BYTES)


@router.put("/vault/key", status_code=201)
def api_vault_key(body: VaultKey, p: Principal = Depends(current_principal)):
    """Set up the vault once: the salt and the check value encrypted with the passphrase's key."""
    salt, iv, check = _unb64(body.salt, 16, "salt"), _unb64(body.check_iv, 12, "check_iv"), _unb64(body.check_data, None, "check_data")
    if not 16 <= len(check) <= 64:
        raise Invalid("check_data has the wrong length.")
    try:
        with tx(p) as conn:
            conn.execute(text("INSERT INTO core.vault_keys (company_id, user_id, salt, check_iv, check_data) VALUES (:c, :u, :s, :i, :d)"),
                         {"c": p.company_id, "u": p.user_id, "s": salt, "i": iv, "d": check})
            audit.record(conn, p.company_id, p.user_id, "vault.created", "user", p.user_id)
    except IntegrityError as exc:
        raise Conflict("Your vault is already set up.", "VAULT_EXISTS") from exc


@router.post("/vault/items", response_model=VaultItem, status_code=201)
async def api_vault_add(name: Annotated[str, Form(min_length=1, max_length=200)], label: Annotated[VaultLabel, Form()],
                        iv: Annotated[str, Form(max_length=32)], size_bytes: Annotated[int, Form(ge=0, le=MAX_FILE_BYTES)],
                        media_type: Annotated[str, Form(max_length=120)] = "application/octet-stream",
                        file: UploadFile = File(...), p: Principal = Depends(current_principal)):
    """Store a file the browser encrypted. The server keeps the ciphertext as it came and cannot read it."""
    data = await file.read(MAX_FILE_BYTES + 64)
    if len(data) > MAX_FILE_BYTES + 16 or len(data) < 16:
        raise Invalid(f"The encrypted file must be between 16 bytes and {MAX_FILE_BYTES // (1024 * 1024)} MB.", "FILE_TOO_LARGE")
    with tx(p) as conn:
        if conn.execute(text("SELECT 1 FROM core.vault_keys WHERE user_id = :u"), {"u": p.user_id}).first() is None:
            raise Conflict("Set up your vault first.", "VAULT_MISSING")
        item_id = uuid4()
        conn.execute(text("INSERT INTO core.vault_items (id, company_id, owner_id, name, label, media_type, size_bytes, iv, ciphertext)"
                          " VALUES (:i, :c, :u, :n, :l, :t, :s, :v, :d)"),
                     {"i": item_id, "c": p.company_id, "u": p.user_id, "n": name.strip(), "l": label, "t": media_type or "application/octet-stream",
                      "s": size_bytes, "v": _unb64(iv, 12, "iv"), "d": data})
        return next(i for i in _vault_items(conn) if i.id == item_id)


@router.get("/vault/items/{item_id}")
def api_vault_get(item_id: UUID, p: Principal = Depends(current_principal)):
    """The ciphertext of one of your vault files; its IV travels in the ``X-Vault-IV`` header."""
    with tx(p) as conn:
        row = conn.execute(text("SELECT iv, ciphertext FROM core.vault_items WHERE id = :i AND deleted_at IS NULL"), {"i": item_id}).first()
    if row is None:
        raise NotFound()
    return Response(bytes(row.ciphertext), media_type="application/octet-stream", headers={"X-Vault-IV": _b64(row.iv)})


@router.post("/vault/items/{item_id}/delete", status_code=204)
def api_vault_delete(item_id: UUID, p: Principal = Depends(current_principal)):
    """Delete a vault file for good: its ciphertext is wiped, so it cannot be recovered."""
    with tx(p) as conn:
        done = conn.execute(text("UPDATE core.vault_items SET ciphertext = '\\x', deleted_at = now()"
                                 " WHERE id = :i AND deleted_at IS NULL RETURNING 1"), {"i": item_id}).first()
        if done is None:
            raise NotFound()
        audit.record(conn, p.company_id, p.user_id, "vault.item_deleted", "vault_item", item_id)
