"""Diagnostic traces for L2 runs (`--trace`): what the planner proposed, which calls survived validation, how each
graph subject resolved, and which needs the evidence covered before and after verification.

The tracer wraps functions inside this evaluation process only. It returns every wrapped function's result
unchanged, so the assistant's prompts, retrieval, permissions and coverage decisions are exactly those of the
code under test. Traces contain the seeded evaluation data and stay in eval/results/ (git-ignored); they are
refused for sealed runs, whose questions and answers must not be written out.
"""

import hashlib
import json
import platform
import subprocess
import sys
import time
import urllib.request
from datetime import UTC, datetime
from importlib import metadata
from pathlib import Path


class Tracer:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def take(self) -> list[dict]:
        events, self.events = self.events, []
        return events

    def install(self) -> None:
        from abteilo.ai import gateway, orchestrator
        from abteilo.intelligence import graph_source, sufficiency

        complete, plan, resolve, resolve_one = gateway.complete, orchestrator._plan, graph_source._resolve, graph_source._resolve_one
        precheck, postcheck = sufficiency.precheck, sufficiency.postcheck

        def traced_complete(*args, **kwargs):
            result = complete(*args, **kwargs)
            if kwargs.get("stage") == "plan":   # the raw proposal, including calls validation later drops
                self.events.append({"event": "plan_proposed", "plan": result.model_dump(mode="json")})
            return result

        def traced_plan(*args, **kwargs):
            planned, needs = plan(*args, **kwargs)
            self.events.append({"event": "plan_accepted",
                                "calls": [{"tool": name, "arguments": a.model_dump(mode="json")} for name, a in planned],
                                "needs": [n.model_dump() for n in needs]})
            return planned, needs

        def traced_resolve_one(conn, access, s, *args):
            row = resolve_one(conn, access, s, *args)
            self.events.append({"event": "resolve_attempt", "text": s, "match": _row(row)})
            return row

        def traced_resolve(conn, access, subject):
            row = resolve(conn, access, subject)
            self.events.append({"event": "resolve", "subject": subject, "normalised": graph_source._normalise(subject),
                                "root": _row(row)})
            return row

        def traced_precheck(needs, evidence):
            result = precheck(needs, evidence)
            self.events.append({"event": "precheck", "coverage": _coverage(result)})
            return result

        def traced_postcheck(needs, evidence, claims, question=""):
            result = postcheck(needs, evidence, claims, question)
            self.events.append({"event": "postcheck", "coverage": _coverage(result)})
            return result

        anchor_entities, anchored_lookup = graph_source.anchor_entities, orchestrator._anchored_lookup
        requirement, question_outcome = sufficiency.requirement, sufficiency.question_outcome

        def traced_anchor_entities(conn, access, question):
            start = time.perf_counter()
            anchors = anchor_entities(conn, access, question)
            self.events.append({"event": "anchors", "names": [a.name for a in anchors],
                                "ms": round((time.perf_counter() - start) * 1000, 2)})
            return anchors

        def traced_anchored_lookup(ctx, anchor):
            start = time.perf_counter()
            found = anchored_lookup(ctx, anchor)
            self.events.append({"event": "anchored_lookup", "anchor": anchor.label, "items": len(found),
                                "ms": round((time.perf_counter() - start) * 1000, 2)})
            return found

        def traced_requirement(question, names=()):
            req = requirement(question, names)
            self.events.append({"event": "requirement", "requirement": None if req is None else {
                "kinds": sorted(req.kinds), "names": list(req.names), "attributes": sorted(req.attributes),
                "collection": req.collection, "period": req.period, "past": req.past}})
            return req

        def traced_question_outcome(req, evidence, claims):
            result = question_outcome(req, evidence, claims)
            self.events.append({"event": "question_outcome", "outcome": result})
            return result

        gateway.complete, orchestrator._plan = traced_complete, traced_plan
        graph_source._resolve, graph_source._resolve_one = traced_resolve, traced_resolve_one
        sufficiency.precheck, sufficiency.postcheck = traced_precheck, traced_postcheck
        graph_source.anchor_entities, orchestrator._anchored_lookup = traced_anchor_entities, traced_anchored_lookup
        sufficiency.requirement, sufficiency.question_outcome = traced_requirement, traced_question_outcome


def _row(row) -> dict | None:
    return None if row is None else {"kind": row.kind, "label": row.label}


def _coverage(coverage) -> list[dict]:
    return [{"need": c.need.model_dump(), "covered": c.covered, "evidence_ids": list(c.evidence_ids)} for c in coverage]


def evidence_summary(body: dict) -> list[dict]:
    return [{k: e.get(k) for k in ("id", "kind", "title", "source_type", "freshness", "content")}
            for e in body.get("evidence", [])]


def run_metadata(cases_path: str, company_id) -> dict:
    """What a rerun must match to be comparable. No connection strings, passwords or tokens."""
    from sqlalchemy import text

    from abteilo.ai.evidence import VERIFIER_VERSION
    from abteilo.config import get_settings
    from abteilo.db import transaction

    root = Path(__file__).resolve().parents[2]

    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True).stdout.strip()

    settings = get_settings()
    with transaction(company_id) as conn:
        server = conn.execute(text("SHOW server_version")).scalar()
        profiles = [dict(r._mapping) for r in conn.execute(text(
            "SELECT DISTINCT r.task_class, p.provider, p.model_name, p.temperature, p.max_output_tokens"
            " FROM core.model_routes r JOIN core.model_profiles p ON p.code = r.profile_code"
            " AND p.company_id = r.company_id ORDER BY r.task_class"))]
    return {
        "git_head": git("rev-parse", "HEAD"), "git_dirty_paths": git("status", "--porcelain").splitlines(),
        "python": sys.version.split()[0], "platform": platform.platform(),
        "packages": {n: metadata.version(n) for n in ("fastapi", "sqlalchemy", "psycopg", "pydantic")},
        "postgresql": server, "verifier_version": VERIFIER_VERSION,
        "embedding_model": settings.embedding_model, "model_routes": profiles,
        "ollama": _ollama(settings.ollama_url),
        "cases_sha256": hashlib.sha256(Path(cases_path).read_bytes()).hexdigest(),
        "started_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def _ollama(url: str) -> dict:
    try:
        with urllib.request.urlopen(f"{url}/api/version", timeout=5) as r:
            version = json.load(r).get("version")
        with urllib.request.urlopen(f"{url}/api/tags", timeout=5) as r:
            models = {m["name"]: m["digest"] for m in json.load(r).get("models", [])}
        return {"version": version, "model_digests": models}
    except OSError as exc:
        return {"error": type(exc).__name__}
