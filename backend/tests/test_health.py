"""Operational health: the owner's checks say what is broken and what it means; /metrics stays hidden without its
token."""

from pydantic import SecretStr
from sqlalchemy import text

from abteilo import health
from abteilo.config import get_settings
from tests.conftest import owner_conn

OWNER, JONAS = "owner@bina.example", "jonas.becker@bina.example"


def _checks(client):
    r = client.get("/api/admin/health")
    assert r.status_code == 200, r.text
    return {c["name"]: c["status"] for c in r.json()["checks"]}, r.json()["status"]


def test_health_turns_ok_as_services_report_in(login):
    owner = login(OWNER)
    assert login(JONAS).get("/api/admin/health").status_code == 403
    checks, overall = _checks(owner)
    assert checks["Background worker"] == "critical" and checks["Backups"] == "critical" and overall == "critical"

    health.heartbeat("worker")
    with owner_conn() as conn:          # what the backup runner records (it bypasses RLS; the app cannot)
        conn.execute(text("INSERT INTO core.backup_runner VALUES (true, now())"))
        conn.execute(text("INSERT INTO core.backup_runs (started_at, trigger, status, file_name, size_bytes)"
                          " VALUES (now(), 'automatic', 'ok', 'abteilo-x.dump.gpg', 1)"))
    checks, _ = _checks(owner)
    assert checks["Background worker"] == "ok" and checks["Backups"] == "ok" and checks["AI models"] == "ok"


def test_a_down_model_is_a_warning_with_a_fallback_and_critical_without(login):
    owner = login(OWNER)
    assert owner.post("/api/admin/models", json={"code": "vllm_down", "display_name": "vLLM (down)", "provider": "vllm",
                                                  "model_name": "x"}).status_code == 201
    assert owner.put("/api/admin/model-routes", json={"department_id": None, "task_class": "general",
                                                       "profile_code": "vllm_down"}).status_code == 200
    assert owner.put("/api/admin/models/vllm_down/fallback", json={"fallback_code": "scripted"}).status_code == 200
    assert _checks(owner)[0]["AI models"] == "warning"                 # the fallback answers
    assert owner.put("/api/admin/models/vllm_down/fallback", json={"fallback_code": None}).status_code == 200
    assert _checks(owner)[0]["AI models"] == "critical"                # nothing can answer


def test_metrics_need_their_token(app, demo, monkeypatch):
    from fastapi.testclient import TestClient

    client = TestClient(app)
    assert client.get("/metrics").status_code == 404                   # no token configured: not there at all
    monkeypatch.setattr(get_settings(), "metrics_token", SecretStr("scrape-token-for-tests"))
    assert client.get("/metrics", headers={"Authorization": "Bearer wrong"}).status_code == 404
    r = client.get("/metrics", headers={"Authorization": "Bearer scrape-token-for-tests"})
    assert r.status_code == 200 and 'abteilo_seconds_since{what="worker_heartbeat"}' in r.text
    assert "abteilo_http_requests_total" in r.text
