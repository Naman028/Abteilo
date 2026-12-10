"""Operational health: plain-language checks for the owner console, the worker's heartbeat, and a token-protected
metrics endpoint that a hosted monitoring service (Prometheus, Grafana, an uptime checker) can scrape and alert on.

Checks answer one question each, "is this working, and if not, what does it mean for people?":
background worker, backups, AI models (with their fallbacks), search index. Nothing here returns tenant content.
"""

import secrets
import threading
from collections import Counter
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel
from sqlalchemy import Connection, text

from abteilo.ai import credentials
from abteilo.ai.providers import EXTERNAL_PROVIDERS
from abteilo.authz import Principal
from abteilo.config import get_settings
from abteilo.db import transaction
from abteilo.deps import current_principal, tx
from abteilo.errors import NotFound

router = APIRouter(prefix="/api/admin", tags=["admin"])
public_router = APIRouter(include_in_schema=False)

WORKER_STALE_SECONDS = 180
RUNNER_STALE_SECONDS = 120
BACKUP_STALE_HOURS = 26
INDEX_STALE_MINUTES = 15
MAX_CHAIN = 3

Status = Literal["ok", "warning", "critical"]
_RANK = {"ok": 0, "warning": 1, "critical": 2}


class Check(BaseModel):
    name: str
    status: Status
    message: str


class Health(BaseModel):
    status: Status
    checks: list[Check]


def heartbeat(service: str) -> None:
    """A long-running service records that it is alive (see core.service_heartbeats)."""
    with transaction() as conn:
        conn.execute(text("INSERT INTO core.service_heartbeats VALUES (:s, now())"
                          " ON CONFLICT (service) DO UPDATE SET last_seen_at = now()"), {"s": service})


def _age_seconds(conn: Connection, sql: str) -> float | None:
    return conn.execute(text(f"SELECT extract(epoch FROM now() - ({sql}))")).scalar()


def _worker(conn: Connection) -> Check:
    age = _age_seconds(conn, "SELECT last_seen_at FROM core.service_heartbeats WHERE service = 'worker'")
    if age is not None and age < WORKER_STALE_SECONDS:
        return Check(name="Background worker", status="ok", message="Running.")
    return Check(name="Background worker", status="critical",
                 message="Not running: new documents are not made searchable by meaning, and chat retention does not run.")


def _backups(conn: Connection) -> Check:
    mode = conn.execute(text("SELECT backup_mode FROM core.company_settings")).scalar()
    runner = _age_seconds(conn, "SELECT last_seen_at FROM core.backup_runner")
    last = conn.execute(text("SELECT status, extract(epoch FROM now() - finished_at) / 3600 FROM core.backup_runs"
                             " ORDER BY finished_at DESC LIMIT 1")).first()
    last_ok = conn.execute(text("SELECT extract(epoch FROM now() - max(finished_at)) / 3600 FROM core.backup_runs"
                                " WHERE status = 'ok'")).scalar()
    if runner is None or runner > RUNNER_STALE_SECONDS:
        return Check(name="Backups", status="critical", message="The backup runner is not running: no backups are being taken.")
    if last is not None and last[0] == "failed":
        return Check(name="Backups", status="critical", message="The latest backup failed.")
    if mode == "automatic" and (last_ok is None or last_ok > BACKUP_STALE_HOURS):
        return Check(name="Backups", status="warning", message="No successful backup in the last day.")
    return Check(name="Backups", status="ok",
                 message="No backup yet (manual mode)." if last_ok is None
                 else "Last backup less than an hour ago." if last_ok < 1 else f"Last backup {int(last_ok)} h ago.")


def _reachable(url: str) -> bool:
    try:
        return httpx.get(url, timeout=2).status_code == 200
    except httpx.HTTPError:
        return False


def _models(conn: Connection) -> Check:
    settings = get_settings()
    external_ok = bool(conn.execute(text("SELECT external_ai_enabled FROM core.company_settings")).scalar())
    profiles = {r.code: r for r in conn.execute(text(
        "SELECT code, display_name, provider, enabled, fallback_code FROM core.model_profiles"))}
    reach: dict[str, bool] = {}
    saved = credentials.saved_keys(conn)          # a key saved in the console counts as configured

    def usable(code: str) -> bool:
        prof = profiles[code]
        if not prof.enabled:
            return False
        if prof.provider not in reach:
            reach[prof.provider] = (
                _reachable(f"{settings.ollama_url.rstrip('/')}/api/tags") if prof.provider == "ollama"
                else bool(settings.vllm_url) and _reachable(f"{settings.vllm_url.rstrip('/')}/models") if prof.provider == "vllm"
                else external_ok and (prof.provider in saved or credentials.environment_has(prof.provider))
                if prof.provider in EXTERNAL_PROVIDERS
                else True)                                                                  # scripted (tests)
        return reach[prof.provider]

    worst, notes = "ok", []
    for code in conn.execute(text("SELECT DISTINCT profile_code FROM core.model_routes ORDER BY 1")).scalars():
        chain, cur = [], code
        while cur and cur in profiles and len(chain) < MAX_CHAIN and cur not in chain:
            chain.append(cur)
            cur = profiles[cur].fallback_code
        if usable(chain[0]):
            continue
        cover = next((c for c in chain[1:] if usable(c)), None)
        if cover:
            worst = max(worst, "warning", key=_RANK.get)
            notes.append(f"{profiles[code].display_name} is not reachable; {profiles[cover].display_name} answers instead.")
        else:
            worst = "critical"
            notes.append(f"No model can answer work routed to {profiles[code].display_name}.")
    # A person stopping an answer (CLIENT_CANCELLED) is not a model failure, so it counts on neither side.
    failed, total = conn.execute(text("SELECT count(*) FILTER (WHERE status <> 'ok'), count(*) FROM core.ai_runs"
                                      " WHERE created_at > now() - interval '1 hour'"
                                      " AND error_code IS DISTINCT FROM 'CLIENT_CANCELLED'")).one()
    if total >= 5 and failed / total >= 0.2:
        worst = max(worst, "warning", key=_RANK.get)
        notes.append(f"{failed} of {total} model calls failed in the last hour.")
    return Check(name="AI models", status=worst, message=" ".join(notes) or "Every routed model is reachable.")


def _index(conn: Connection) -> Check:
    stale, failed = conn.execute(text(
        "SELECT count(*) FILTER (WHERE index_status = 'pending' AND created_at < now() - make_interval(mins => :m)),"
        " count(*) FILTER (WHERE index_status = 'failed') FROM core.document_versions"), {"m": INDEX_STALE_MINUTES}).one()
    if not get_settings().embedding_model:
        return Check(name="Search index", status="ok", message="Keyword search only (no embedding model configured).")
    if stale or failed:
        return Check(name="Search index", status="warning",
                     message=f"{stale} document versions waiting over {INDEX_STALE_MINUTES} min, {failed} failed; "
                             "they are found by keyword until indexed.")
    return Check(name="Search index", status="ok", message="Up to date.")


@router.get("/health", response_model=Health)
def api_health(p: Principal = Depends(current_principal)):
    """Is everything working? Plain-language checks for the worker, backups, AI models and the search index, each
    saying what a problem means for people. Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        checks = [_worker(conn), _backups(conn), _models(conn), _index(conn)]
    return Health(status=max((c.status for c in checks), key=_RANK.get), checks=checks)


# --- metrics for hosted monitoring --------------------------------------------------------------------------------
# shortcut: counters live in each API process (Prometheus sums them per instance); fine for any number of processes
# that are scraped individually.
_lock = threading.Lock()
_http: Counter = Counter()
_http_seconds: Counter = Counter()
_models_count: Counter = Counter()


def observe_http(status: int, seconds: float) -> None:
    with _lock:
        _http[f"{status // 100}xx"] += 1
        _http_seconds["sum"] += seconds


def observe_model(provider: str, status: str) -> None:
    with _lock:
        _models_count[(provider, status)] += 1


@public_router.get("/metrics")
def metrics(request: Request):
    """Prometheus text format, only with `Authorization: Bearer <ABTEILO_METRICS_TOKEN>`; 404 otherwise, so the
    endpoint does not reveal itself. Installation-wide numbers only, no tenant content."""
    token = get_settings().metrics_token
    if token is None or not secrets.compare_digest(request.headers.get("authorization", "").encode(),
                                                   f"Bearer {token.get_secret_value()}".encode()):
        raise NotFound()
    with transaction() as conn:
        worker = _age_seconds(conn, "SELECT last_seen_at FROM core.service_heartbeats WHERE service = 'worker'")
        runner = _age_seconds(conn, "SELECT last_seen_at FROM core.backup_runner")
        backup = _age_seconds(conn, "SELECT max(finished_at) FROM core.backup_runs WHERE status = 'ok'")
    lines = ["# TYPE abteilo_http_requests_total counter"]
    with _lock:
        lines += [f'abteilo_http_requests_total{{status="{k}"}} {v}' for k, v in sorted(_http.items())]
        lines += ["# TYPE abteilo_http_request_seconds_sum counter", f"abteilo_http_request_seconds_sum {_http_seconds['sum']:.3f}",
                  "# TYPE abteilo_model_calls_total counter"]
        lines += [f'abteilo_model_calls_total{{provider="{p}",status="{s}"}} {v}' for (p, s), v in sorted(_models_count.items())]
    lines += ["# TYPE abteilo_seconds_since gauge"]
    lines += [f'abteilo_seconds_since{{what="{name}"}} {-1 if age is None else round(age)}'
              for name, age in (("worker_heartbeat", worker), ("backup_runner_heartbeat", runner), ("last_good_backup", backup))]
    return PlainTextResponse("\n".join(lines) + "\n")
