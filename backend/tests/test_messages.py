"""Messages: who may read a chat or channel, sending with files, unread counts, and the vault being readable by its
owner only (not even by the company owner's session or SQL in their tenant)."""

import base64
import os

import pytest
from sqlalchemy import text

from tests.conftest import owner_conn, user_id


def _chat(chats: list, **match) -> dict:
    return next(c for c in chats if all(c[k] == v for k, v in match.items()))


def test_chat_access_and_files(login):
    owner, jonas, sara = login("owner@bina.example"), login("jonas.becker@bina.example"), login("sara.koch@bina.example")
    mine = owner.get("/api/messages/chats").json()["chats"]
    dm = _chat(mine, kind="dm", title="Jonas Becker")
    assert dm["unread"] == 2 and dm["last"]["body"] == "Great. The quote is valid until Friday."

    # A direct chat is its members' only; the same pair always gets the same chat.
    assert sara.get(f"/api/messages/chats/{dm['id']}/messages").status_code == 404
    assert owner.post("/api/messages/direct", json={"user_id": str(user_id("jonas.becker@bina.example"))}).json()["id"] == dm["id"]

    # Channels follow department membership and project visibility: Finance sees no Engineering channel.
    sara_chats = sara.get("/api/messages/chats").json()["chats"]
    assert {(c["team"], c["title"]) for c in sara_chats if c["kind"] == "channel"} == {("Finance", "General")}
    eng = _chat(jonas.get("/api/messages/chats").json()["chats"], kind="channel", team="Engineering", title="General")
    assert sara.get(f"/api/messages/chats/{eng['id']}/messages").status_code == 404
    assert sara.post(f"/api/messages/chats/{eng['id']}/messages", data={"body": "hi"}).status_code == 404

    # A message with a file: the file is a download for chat members only, and counts as unread for the others.
    sent = owner.post(f"/api/messages/chats/{dm['id']}/messages", data={"body": "Signed quote attached."},
                      files=[("files", ("quote.pdf", b"%PDF-1.7 quote", "application/pdf"))])
    assert sent.status_code == 201, sent.text
    file = sent.json()["files"][0]
    got = jonas.get(f"/api/messages/files/{file['id']}")
    assert got.content == b"%PDF-1.7 quote" and got.headers["content-disposition"].startswith("attachment;")
    assert sara.get(f"/api/messages/files/{file['id']}").status_code == 404
    assert [f["name"] for f in jonas.get("/api/messages/files").json()] == ["quote.pdf"]
    assert sara.get("/api/messages/files").json() == []
    assert _chat(owner.get("/api/messages/chats").json()["chats"], id=dm["id"])["unread"] == 0
    assert _chat(jonas.get("/api/messages/chats").json()["chats"], id=dm["id"])["unread"] == 2  # the seeded reply too
    assert jonas.post(f"/api/messages/chats/{dm['id']}/read").status_code == 204
    assert _chat(jonas.get("/api/messages/chats").json()["chats"], id=dm["id"])["unread"] == 0

    assert owner.post(f"/api/messages/chats/{dm['id']}/messages", data={"body": "  "}).status_code == 422
    group = owner.post("/api/messages/groups", json={"user_ids": [str(user_id("sara.koch@bina.example"))]})
    assert group.status_code == 422


def test_vault_is_owner_only(login):
    jonas, owner = login("jonas.becker@bina.example"), login("owner@bina.example")
    b64 = lambda n: base64.b64encode(os.urandom(n)).decode()  # noqa: E731
    assert jonas.get("/api/messages/vault").json()["key"] is None
    item = jonas.post("/api/messages/vault/items", data={"name": "contract.pdf", "label": "Contract", "iv": b64(12),
                                                          "size_bytes": "10"}, files={"file": ("blob", os.urandom(26))})
    assert item.status_code == 409 and item.json()["error"]["code"] == "VAULT_MISSING"
    key = {"salt": b64(16), "check_iv": b64(12), "check_data": b64(29)}
    assert jonas.put("/api/messages/vault/key", json=key).status_code == 201
    assert jonas.put("/api/messages/vault/key", json=key).status_code == 409
    assert jonas.get("/api/messages/vault").json()["key"] == key

    cipher = os.urandom(26)
    item = jonas.post("/api/messages/vault/items", data={"name": "contract.pdf", "label": "Contract", "iv": b64(12),
                                                          "size_bytes": "10"}, files={"file": ("blob", cipher)}).json()
    got = jonas.get(f"/api/messages/vault/items/{item['id']}")
    assert got.content == cipher and len(base64.b64decode(got.headers["x-vault-iv"])) == 12

    # The company owner can neither list nor fetch it, and the row-level policy hides it from SQL in the tenant too.
    assert owner.get("/api/messages/vault").json() == {"key": None, "items": [], "max_file_bytes": 10 * 1024 * 1024}
    assert owner.get(f"/api/messages/vault/items/{item['id']}").status_code == 404
    assert owner.post(f"/api/messages/vault/items/{item['id']}/delete").status_code == 404
    with owner_conn(user_id("owner@bina.example")) as conn:
        assert conn.execute(text("SELECT count(*) FROM core.vault_items")).scalar() == 0

    # Deleting wipes the ciphertext: it cannot be fetched or recovered afterwards.
    assert jonas.post(f"/api/messages/vault/items/{item['id']}/delete").status_code == 204
    assert jonas.get(f"/api/messages/vault/items/{item['id']}").status_code == 404
    assert jonas.get("/api/messages/vault").json()["items"] == []


def test_downgrade_keeps_peoples_messages(demo):
    """Rolling back 0027 would drop chats and vault files: it stops while the seeded messages exist."""
    from tests.conftest import _alembic
    try:
        with pytest.raises(RuntimeError, match="chat_messages has rows"):
            _alembic("downgrade", "0026")
        with owner_conn() as conn:
            assert conn.execute(text("SELECT to_regclass('core.chat_messages')")).scalar() is not None
    finally:
        _alembic("upgrade")
