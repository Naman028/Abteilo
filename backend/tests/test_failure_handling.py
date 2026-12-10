"""Failure handling found in the failure-mode research (docs/FAILURE_MODES.md): a malformed reply, a refused write
or a busy GPU stays contained, is recorded truthfully, and never stops other work."""

import io
import threading
import zipfile

import httpx
import pytest
from sqlalchemy import text

from abteilo import graph_extraction
from abteilo.ai import embeddings, gateway
from abteilo.ai.embeddings import EmbeddingError
from abteilo.ai.providers import PROVIDERS, ChatMessage, OllamaProvider, ProviderError
from abteilo.indexer import index_all
from tests.conftest import department_id, owner_conn
from tests.test_hybrid_retrieval import FakeEmbedder

OWNER, JONAS, LENA = "owner@bina.example", "jonas.becker@bina.example", "lena.weber@bina.example"


def _html_200(monkeypatch, module):
    """A proxy in front of the model server answers 200 with an HTML page."""
    page = httpx.Response(200, text="<html>Gateway</html>", request=httpx.Request("POST", "http://model"))
    monkeypatch.setattr(module.httpx, "post", lambda *a, **k: page)


def test_a_reply_that_is_not_json_is_an_outage_not_a_crash(monkeypatch):
    from abteilo.ai import providers

    _html_200(monkeypatch, providers)
    with pytest.raises(ProviderError, match="MODEL_UNAVAILABLE"):      # a fallback code: the next model answers
        OllamaProvider().complete_json(model="m", system="s", messages=[ChatMessage("user", "q")], schema={},
                                       max_tokens=64, temperature=0.0)
    assert "MODEL_UNAVAILABLE" in gateway.FALLBACK_CODES
    _html_200(monkeypatch, embeddings)
    with pytest.raises(EmbeddingError, match="EMBEDDING_INVALID_RESPONSE"):
        embeddings.OllamaEmbedder("m").embed_documents(["text"])


class _RefusedEmbedder(FakeEmbedder):
    """Vectors the database refuses (NaN) for one document only."""

    def embed_documents(self, texts):
        return [[float("nan")] * 32 if "Salary" in t else self._vec(t) for t in texts]


def test_a_refused_write_fails_one_version_and_indexing_goes_on(demo):
    run = index_all(_RefusedEmbedder())
    assert (run.indexed, run.retried) == (6, 1)
    with owner_conn() as conn:
        refused = conn.execute(text(
            "SELECT v.index_status, v.index_attempts, v.index_error_code FROM core.document_versions v"
            " JOIN core.documents d ON d.id = v.document_id WHERE d.title = 'Salary Bands 2026'")).one()
    assert tuple(refused) == ("pending", 1, "INDEX_WRITE_FAILED")       # counted as an attempt, retried later


def test_an_unexpected_extraction_error_fails_that_version_only(demo, monkeypatch):
    real, seen = graph_extraction.extract_version, []

    def flaky(company_id, version):
        seen.append(version["id"])
        if len(seen) == 1:
            raise RuntimeError("malformed")
        return 0

    monkeypatch.setattr(graph_extraction, "extract_version", flaky)
    run = graph_extraction.extract_company(demo)
    assert run.failed == 1 and run.done == len(seen) - 1 and len(seen) > 1
    with owner_conn() as conn:
        row = conn.execute(text("SELECT status, error_code FROM core.graph_extraction_runs WHERE document_version_id = :v"),
                           {"v": seen[0]}).one()
    assert tuple(row) == ("failed", "EXTRACTION_FAILED")              # recorded, so it is not picked first forever
    monkeypatch.setattr(graph_extraction, "extract_version", real)


@pytest.fixture()
def busy(monkeypatch):
    """Every generation slot is taken and nobody waits for one."""
    slot = threading.BoundedSemaphore(1)
    slot.acquire()
    settings = gateway.get_settings().model_copy(update={"generation_queue_seconds": 0.0})
    monkeypatch.setattr(gateway, "_slots", lambda: slot)
    monkeypatch.setattr(gateway, "get_settings", lambda: settings)
    yield
    slot.release()


def test_a_busy_model_is_recorded_as_busy(login, busy):
    jonas = login(JONAS)
    r = jonas.post("/api/assistant/messages", json={"department_id": department_id(jonas, "Engineering"),
                                                    "message": "What is blocked?"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "MODEL_BUSY"
    with owner_conn() as conn:
        row = conn.execute(text("SELECT status, error_code FROM core.ai_runs ORDER BY created_at DESC LIMIT 1")).one()
    assert tuple(row) == ("error", "MODEL_BUSY")                      # not "ok": health and metrics see it


def test_a_busy_model_still_gives_the_records_only_report(login, busy):
    lena = login(LENA)
    PROVIDERS["scripted"].replies.clear()
    reply = lena.post("/api/assistant/messages", json={"department_id": department_id(lena, "Engineering"),
                                                       "message": "Make me a Word report of the project progress"}).json()
    assert reply["report"]["complete"] is True
    docx = lena.get(f"/api/reports/{reply['report']['id']}", params={"format": "docx"}).content
    xml = zipfile.ZipFile(io.BytesIO(docx)).read("word/document.xml").decode()
    assert "The AI narrative could not be written" in xml and "A17" in xml


def test_stopped_answers_are_not_counted_as_model_failures(login):
    owner = login(OWNER)
    with owner_conn() as conn:
        for _ in range(5):
            conn.execute(text(
                "INSERT INTO core.ai_runs (id, company_id, profile_code, provider, model_name, task_class, stage, status,"
                " error_code, latency_ms) SELECT gen_random_uuid(), id, 'scripted', 'scripted', 'scripted', 'general',"
                " 'answer', 'error', 'CLIENT_CANCELLED', 0 FROM core.companies"))
    models = next(c for c in owner.get("/api/admin/health").json()["checks"] if c["name"] == "AI models")
    assert "failed" not in models["message"]

