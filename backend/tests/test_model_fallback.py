"""Model fallback chain: a down model hands over to the next one, a just-failed model is skipped, external
fallbacks still need the owner's opt-in, and the console refuses loops and over-long chains."""

import json

import pytest
from sqlalchemy import text

from abteilo.ai import gateway
from abteilo.ai.providers import PROVIDERS
from tests.conftest import department_id, owner_conn

OWNER, JONAS = "owner@bina.example", "jonas.becker@bina.example"


@pytest.fixture(autouse=True)
def _fresh_health():
    gateway._down_until.clear()
    yield
    gateway._down_until.clear()


def _ask(client, dept, path="/api/assistant/messages"):
    PROVIDERS["scripted"].replies.clear()
    PROVIDERS["scripted"].replies.extend([json.dumps({"tool_calls": []}), json.dumps({"summary": "ok", "claims": []})])
    return client.post(path, json={"department_id": dept, "message": "What is blocked?"})


def _runs():
    with owner_conn() as conn:
        return conn.execute(text("SELECT profile_code, status, error_code FROM core.ai_runs ORDER BY created_at")).all()


def _down_primary(owner, fallback="scripted"):
    """Route general work to a vLLM profile with no server configured (PROVIDER_NOT_CONFIGURED)."""
    assert owner.post("/api/admin/models", json={"code": "vllm_down", "display_name": "vLLM (down)", "provider": "vllm",
                                                  "model_name": "x"}).status_code == 201
    assert owner.put("/api/admin/model-routes", json={"department_id": None, "task_class": "general",
                                                       "profile_code": "vllm_down"}).status_code == 200
    return owner.put("/api/admin/models/vllm_down/fallback", json={"fallback_code": fallback})


def test_a_down_model_hands_over_and_is_skipped_while_down(login):
    owner, jonas = login(OWNER), login(JONAS)
    eng = department_id(jonas, "Engineering")
    assert _down_primary(owner).json()["fallback_code"] == "scripted"

    reply = _ask(jonas, eng)
    assert reply.status_code == 200
    # The reply names the model that wrote it, not the routed one that was down.
    assert reply.json()["model_profile"] == "Scripted test model"
    assert reply.json()["answered_by"] == {"profile": "Scripted test model", "provider": "scripted", "model": "scripted",
                                           "external": False, "fallback": True}
    first = _runs()
    assert [r.profile_code for r in first][:2] == ["vllm_down", "scripted"]
    assert first[0].status == "error" and first[0].error_code in gateway.FALLBACK_CODES and first[1].status == "ok"
    stream = _ask(jonas, eng, "/api/assistant/messages/stream")              # the down model is skipped now
    assert stream.status_code == 200 and "event: final" in stream.text
    final = json.loads(stream.text.split("event: final\ndata: ", 1)[1].split("\n", 1)[0])
    assert final["answered_by"]["fallback"] is True                            # streamed replies say so too
    assert [r for r in _runs()[len(first):] if r.profile_code == "vllm_down"] == []

    gateway._down_until.clear()                                                # streaming falls back too
    assert "event: final" in _ask(jonas, eng, "/api/assistant/messages/stream").text


def test_an_external_fallback_still_needs_the_owners_opt_in(login):
    owner, jonas = login(OWNER), login(JONAS)
    eng = department_id(jonas, "Engineering")
    assert owner.post("/api/admin/models", json={"code": "cloud_backup", "display_name": "Cloud", "provider": "anthropic",
                                                  "model_name": "claude-opus-5-5"}).status_code == 201
    assert _down_primary(owner, "cloud_backup").status_code == 200
    r = _ask(jonas, eng)
    assert r.status_code == 503                                                # no silent route to an external API
    assert [x.profile_code for x in _runs()] == ["vllm_down"]


def test_an_external_route_with_external_ai_off_is_answered_by_its_local_fallback(login):
    owner, jonas = login(OWNER), login(JONAS)
    eng = department_id(jonas, "Engineering")
    assert owner.post("/api/admin/models", json={"code": "cloud_first", "display_name": "Cloud", "provider": "anthropic",
                                                  "model_name": "claude-opus-5-5"}).status_code == 201
    assert owner.put("/api/admin/models/cloud_first/fallback", json={"fallback_code": "scripted"}).status_code == 200
    assert owner.put("/api/admin/model-routes", json={"department_id": None, "task_class": "general",
                                                       "profile_code": "cloud_first"}).status_code == 200
    r = _ask(jonas, eng)                                                       # external AI is off for this company
    assert r.status_code == 200
    assert r.json()["answered_by"]["profile"] == "Scripted test model" and r.json()["answered_by"]["fallback"] is True
    assert {x.profile_code for x in _runs()} == {"scripted"}                   # nothing was sent to the external API


def test_the_console_refuses_loops_and_long_chains(login):
    owner = login(OWNER)
    for code in ("a_model", "b_model", "c_model", "d_model"):
        assert owner.post("/api/admin/models", json={"code": code, "display_name": code, "provider": "ollama",
                                                      "model_name": "qwen2.5:7b"}).status_code == 201
    fb = lambda code, to: owner.put(f"/api/admin/models/{code}/fallback", json={"fallback_code": to})  # noqa: E731
    assert fb("a_model", "a_model").json()["error"]["code"] == "MODEL_FALLBACK_LOOP"
    assert fb("a_model", "b_model").status_code == 200 and fb("b_model", "c_model").status_code == 200
    assert fb("c_model", "a_model").json()["error"]["code"] == "MODEL_FALLBACK_LOOP"
    assert fb("c_model", "d_model").json()["error"]["code"] == "MODEL_FALLBACK_TOO_LONG"     # a -> b -> c -> d
    assert fb("a_model", None).json()["fallback_code"] is None
    assert fb("a_model", "missing").status_code == 404
