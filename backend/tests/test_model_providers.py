"""AI providers and profiles: model discovery, admin-entered API keys (encrypted, write-only, one resolver, saved
key over environment), profiles flagged when their model is no longer offered, and codes that never change.

Every provider call is answered in-process (httpx.MockTransport). Keys are fake test values."""

import json
import logging

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from abteilo.ai import credentials, discovery, gateway, providers
from abteilo.ai.providers import ProviderError
from abteilo.config import get_settings
from abteilo.db import transaction
from tests.conftest import owner_conn

OWNER = "owner@bina.example"
ANTHROPIC_KEY = "sk-ant-TEST" + "a1B2c3D4e5" * 4 + "Zq9x"
OPENAI_KEY = "sk-TEST" + "f6G7h8J9k0" * 3 + "Wv7y"


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    """No key from the developer's environment, and no profile left marked down by another test."""
    monkeypatch.setattr(get_settings(), "anthropic_api_key", None)
    monkeypatch.setattr(get_settings(), "openai_compatible_url", None)
    monkeypatch.setattr(get_settings(), "openai_compatible_api_key", None)
    monkeypatch.setattr(get_settings(), "ollama_url", "http://ollama.test")
    monkeypatch.setattr(get_settings(), "vllm_url", "http://vllm.test/v1")
    gateway._down_until.clear()
    yield
    gateway._down_until.clear()


def _serve(monkeypatch, handler):
    """Answer every provider HTTP call (discovery and chat) with `handler`; returns the requests seen."""
    seen: list[httpx.Request] = []

    def record(request):
        seen.append(request)
        return handler(request)

    transport = httpx.MockTransport(record)
    monkeypatch.setattr(httpx, "stream", lambda method, url, **kw: httpx.Client(transport=transport).stream(method, url, **kw))
    monkeypatch.setattr(providers.httpx, "post", lambda url, **kw: httpx.Client(transport=transport).post(url, **kw))
    return seen


def _enable_external_ai(owner):
    assert owner.put("/api/admin/settings", json={"chat_retention_days": None, "external_ai_enabled": True,
                                                  "confirm_processing_agreement": True}).status_code == 200


# --- discovery ------------------------------------------------------------------------------------------------
def test_discovery_reads_each_providers_own_list(monkeypatch):
    def handler(request):
        url = str(request.url)
        if url == "http://ollama.test/api/tags":
            return httpx.Response(200, json={"models": [{"name": "local-b:7b"}, {"name": "local-a"}, {"name": "bad name"}]})
        if url == "http://vllm.test/v1/models":
            return httpx.Response(200, json={"object": "list", "data": [{"id": "org/served-model"}]})
        if url == "https://llm.example.test/v1/models":
            assert request.headers["authorization"] == f"Bearer {OPENAI_KEY}"
            return httpx.Response(200, json={"data": [{"id": "chat-x"}, {"id": "chat-x"}, {"id": 7}]})
        assert request.url.host == "api.anthropic.com" and request.url.path == "/v1/models"
        assert request.headers["x-api-key"] == ANTHROPIC_KEY and request.headers["anthropic-version"]
        if "after_id" not in request.url.params:           # two pages: the second starts after the first's last id
            return httpx.Response(200, json={"data": [{"id": "claude-test-b"}], "has_more": True, "last_id": "claude-test-b"})
        assert request.url.params["after_id"] == "claude-test-b"
        return httpx.Response(200, json={"data": [{"id": "claude-test-a"}], "has_more": False, "last_id": "claude-test-a"})

    seen = _serve(monkeypatch, handler)
    assert discovery.list_models("ollama") == ["local-a", "local-b:7b"]          # unusable names are left out
    assert discovery.list_models("vllm") == ["org/served-model"]
    openai = credentials.Credentials(SecretStr(OPENAI_KEY), "https://llm.example.test/v1", "saved")
    assert discovery.list_models("openai_compatible", openai) == ["chat-x"]
    claude = credentials.Credentials(SecretStr(ANTHROPIC_KEY), None, "environment")
    assert discovery.list_models("anthropic", claude) == ["claude-test-a", "claude-test-b"]
    assert len(seen) == 5


def test_discovery_failures_are_stable_codes_without_the_providers_words(monkeypatch):
    creds = credentials.Credentials(SecretStr(OPENAI_KEY), "https://llm.example.test/v1", "saved")
    for response, code in [
        (httpx.Response(401, json={"error": "invalid key sk-leak"}), "PROVIDER_AUTH_FAILED"),
        (httpx.Response(302, headers={"location": "https://elsewhere.test/"}), "PROVIDER_UNAVAILABLE"),  # never followed
        (httpx.Response(200, text="<html>sk-leak</html>"), "DISCOVERY_INVALID_RESPONSE"),
        (httpx.Response(200, content=b"x" * (discovery.MAX_BYTES + 1)), "DISCOVERY_RESPONSE_TOO_LARGE"),
    ]:
        _serve(monkeypatch, lambda request, r=response: r)
        with pytest.raises(ProviderError) as err:
            discovery.list_models("openai_compatible", creds)
        assert err.value.code == code and "sk-leak" not in str(err.value)
    with pytest.raises(ProviderError, match="PROVIDER_NOT_CONFIGURED"):
        discovery.list_models("anthropic", None)


# --- keys -----------------------------------------------------------------------------------------------------
def test_sealed_keys_open_only_for_their_company_provider_and_url(monkeypatch, demo):
    blob = credentials.seal(demo, "openai_compatible", "https://a.test/v1", OPENAI_KEY)
    assert OPENAI_KEY.encode() not in blob and OPENAI_KEY[-4:].encode() not in blob[13:-16]
    assert credentials.unseal(demo, "openai_compatible", "https://a.test/v1", blob) == OPENAI_KEY
    for company, url in [("00000000-0000-0000-0000-000000000001", "https://a.test/v1"), (demo, "https://b.test/v1")]:
        with pytest.raises(ProviderError, match="PROVIDER_KEY_UNREADABLE"):
            credentials.unseal(company, "openai_compatible", url, blob)
    monkeypatch.setattr(get_settings(), "secrets_key", SecretStr(""))          # changed or lost server key
    with pytest.raises(ProviderError, match="PROVIDER_KEY_UNREADABLE"):
        credentials.unseal(demo, "openai_compatible", "https://a.test/v1", blob)


def test_saving_a_key_is_refused_without_a_secrets_key(login, monkeypatch):
    owner = login(OWNER)
    for value, code in [(None, "SECRETS_KEY_NOT_CONFIGURED"), (SecretStr("too-short"), "SECRETS_KEY_INVALID")]:
        monkeypatch.setattr(get_settings(), "secrets_key", value)
        r = owner.put("/api/admin/model-providers/anthropic/key", json={"api_key": ANTHROPIC_KEY})
        assert r.status_code == 409 and r.json()["error"]["code"] == code
    with owner_conn() as conn:
        assert conn.execute(text("SELECT count(*) FROM core.provider_credentials")).scalar() == 0


def test_a_key_never_leaves_the_server_except_to_its_provider(login, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    owner = login(OWNER)
    responses = []
    chat_seen = []

    def handler(request):
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "chat-x"}]})
        if request.url.path != "/v1/chat/completions":                  # local servers asked by the status page
            return httpx.Response(503)
        chat_seen.append(request.headers["authorization"])               # the provider is the one place it goes
        return httpx.Response(404, json={"error": {"code": "model_not_found", "message": "no model; key " + OPENAI_KEY}})

    _serve(monkeypatch, handler)
    bad = owner.put("/api/admin/model-providers/openai_compatible/key",
                    json={"api_key": OPENAI_KEY + " ", "base_url": "http://llm.example.test/v1"})   # http: not local
    responses.append(bad)
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "PROVIDER_URL_INVALID"
    responses.append(owner.put("/api/admin/model-providers/anthropic/key", json={"api_key": OPENAI_KEY}))
    assert responses[-1].json()["error"]["code"] == "PROVIDER_KEY_FORMAT"     # an OpenAI key is no Claude key

    saved = owner.put("/api/admin/model-providers/openai_compatible/key",
                      json={"api_key": f"  {OPENAI_KEY}\n", "base_url": "https://llm.example.test/v1/"})
    responses.append(saved)
    assert saved.status_code == 200
    assert saved.json()["key"]["last4"] == "Wv7y" and saved.json()["key"]["base_url"] == "https://llm.example.test/v1"
    assert saved.json()["key_source"] == "saved" and saved.json()["key"]["set_by"]

    off = owner.get("/api/admin/model-providers/openai_compatible/models")   # external AI is off: nothing is sent
    responses.append(off)
    assert off.json()["error_code"] == "EXTERNAL_AI_DISABLED" and chat_seen == []
    _enable_external_ai(owner)
    found = owner.get("/api/admin/model-providers/openai_compatible/models")
    responses.append(found)
    assert found.json()["models"] == ["chat-x"] and found.json()["error_code"] is None

    created = owner.post("/api/admin/models", json={"display_name": "Hosted chat", "provider": "openai_compatible",
                                                    "model_name": "chat-gone"})
    responses.append(created)
    tested = owner.post(f"/api/admin/models/{created.json()['code']}/test")
    responses.append(tested)
    assert tested.json() == {"ok": False, "error_code": "MODEL_NOT_FOUND", "latency_ms": None}
    assert chat_seen == [f"Bearer {OPENAI_KEY}"]
    responses += [owner.get("/api/admin/model-providers"), owner.get("/api/admin/models"), owner.get("/api/admin/audit"),
                  owner.get("/api/admin/audit.csv"), owner.delete("/api/admin/model-providers/openai_compatible/key")]
    assert responses[-1].status_code == 200 and responses[-1].json()["key"] is None

    for r in responses:
        assert OPENAI_KEY not in r.text and "sk-TEST" not in r.text
    for record in caplog.records:
        assert OPENAI_KEY not in record.getMessage()
    with owner_conn() as conn:
        audit = conn.execute(text("SELECT action, details::text FROM core.audit_events WHERE resource_type = 'model_provider'"
                                  " ORDER BY occurred_at")).all()
        assert [a.action for a in audit] == ["model.provider_key_set", "model.provider_key_removed"]
        assert all(OPENAI_KEY not in a.details and "Wv7y" in a.details for a in audit)
        assert conn.execute(text("SELECT count(*) FROM core.audit_events WHERE details::text LIKE '%sk-TEST%'")).scalar() == 0


def test_a_saved_key_wins_over_the_environment_and_keeps_its_own_url(login, monkeypatch, demo):
    owner = login(OWNER)
    env_key = "sk-ant-TEST" + "e" * 36
    monkeypatch.setattr(get_settings(), "anthropic_api_key", SecretStr(env_key))
    monkeypatch.setattr(get_settings(), "openai_compatible_url", "https://env.example.test/v1")
    monkeypatch.setattr(get_settings(), "openai_compatible_api_key", SecretStr(OPENAI_KEY + "env"))

    def resolved(provider):
        with transaction(demo) as conn:
            return credentials.resolve(conn, provider)

    assert (resolved("anthropic").api_key.get_secret_value(), resolved("anthropic").source) == (env_key, "environment")
    assert owner.put("/api/admin/model-providers/anthropic/key", json={"api_key": ANTHROPIC_KEY}).status_code == 200
    assert owner.put("/api/admin/model-providers/openai_compatible/key",
                     json={"api_key": OPENAI_KEY, "base_url": "https://saved.example.test/v1"}).status_code == 200
    assert (resolved("anthropic").api_key.get_secret_value(), resolved("anthropic").source) == (ANTHROPIC_KEY, "saved")
    openai = resolved("openai_compatible")              # the saved key travels only with the URL it was saved with
    assert (openai.api_key.get_secret_value(), openai.base_url) == (OPENAI_KEY, "https://saved.example.test/v1")
    assert "sk-" not in repr(openai)

    assert owner.delete("/api/admin/model-providers/anthropic/key").json()["key_source"] == "environment"
    assert resolved("anthropic").api_key.get_secret_value() == env_key
    assert owner.delete("/api/admin/model-providers/anthropic/key").status_code == 404


# --- profiles -------------------------------------------------------------------------------------------------
def test_a_profile_whose_model_is_no_longer_offered_is_flagged_not_blocked(login, monkeypatch):
    owner = login(OWNER)
    offered = {"models": [{"name": "local-a"}, {"name": "local-b"}]}
    _serve(monkeypatch, lambda request: httpx.Response(200, json=offered))
    code = owner.post("/api/admin/models", json={"display_name": "Fast answers", "provider": "ollama",
                                                 "model_name": "local-a"}).json()["code"]
    flag = lambda: next(m for m in owner.get("/api/admin/models").json() if m["code"] == code)  # noqa: E731
    assert flag()["model_listed"] is None                                     # nothing checked yet: no claim
    assert owner.get("/api/admin/model-providers/ollama/models").json()["models"] == ["local-a", "local-b"]
    assert flag()["model_listed"] is True

    offered["models"] = [{"name": "local-b"}]
    assert owner.get("/api/admin/model-providers/ollama/models").json()["error_code"] is None
    profile = flag()
    assert profile["model_listed"] is False and profile["enabled"] and profile["models_checked_at"]
    assert owner.patch(f"/api/admin/models/{code}", json={"model_name": "typed/any-model@2"}).status_code == 200


def test_a_profile_code_never_changes_and_is_never_reused(login):
    owner = login(OWNER)
    made = owner.post("/api/admin/models", json={"display_name": "Länge Dokumente!", "provider": "ollama",
                                                 "model_name": "local-a", "max_output_tokens": 32000})
    assert made.status_code == 201 and made.json()["code"] == "lange_dokumente" and made.json()["removable"]
    code = made.json()["code"]
    assert owner.patch(f"/api/admin/models/{code}", json={"code": "renamed"}).status_code == 422
    assert owner.patch(f"/api/admin/models/{code}", json={"provider": "anthropic"}).status_code == 422
    assert owner.patch(f"/api/admin/models/{code}", json={"display_name": "Long documents", "model_name": "local-b",
                                                          "purpose": "Heavy work", "max_output_tokens": 4000}).json()["code"] == code
    with pytest.raises(DBAPIError, match="never changes"), owner_conn() as conn:
        conn.execute(text("UPDATE core.model_profiles SET code = 'renamed' WHERE code = :c"), {"c": code})

    assert owner.post("/api/admin/models", json={"display_name": "long DOCUMENTS", "provider": "ollama",
                                                 "model_name": "x"}).json()["error"]["code"] == "MODEL_PROFILE_NAME_TAKEN"
    builtin = owner.delete("/api/admin/models/general_local")
    assert builtin.status_code == 409 and builtin.json()["error"]["code"] == "MODEL_PROFILE_BUILT_IN"
    assert owner.put("/api/admin/models/scripted/fallback", json={"fallback_code": code}).status_code == 200
    assert all(m["code"] != code for m in owner.delete(f"/api/admin/models/{code}").json())
    assert next(m for m in owner.get("/api/admin/models").json() if m["code"] == "scripted")["fallback_code"] is None
    again = owner.post("/api/admin/models", json={"display_name": "Länge Dokumente", "provider": "ollama", "model_name": "x"})
    assert again.json()["code"] == "lange_dokumente_2"                       # the removed profile keeps its code
    with owner_conn() as conn:
        assert conn.execute(text("SELECT enabled FROM core.model_profiles WHERE code = :c"), {"c": code}).scalar() is False
        assert json.loads(conn.execute(text("SELECT details::text FROM core.audit_events WHERE action = 'model.profile_removed'"))
                          .scalar())["fallbacks_cleared"] == ["scripted"]


def test_the_daily_check_refreshes_lists_and_asks_external_providers_only_when_allowed(login, monkeypatch, demo):
    owner = login(OWNER)
    assert owner.put("/api/admin/model-providers/anthropic/key", json={"api_key": ANTHROPIC_KEY}).status_code == 200

    def handler(request):
        if request.url.host == "ollama.test":
            return httpx.Response(200, json={"models": [{"name": "local-model:1"}]})
        if request.url.host == "vllm.test":
            return httpx.Response(503)                                   # vLLM down: its last list is kept
        return httpx.Response(200, json={"data": [{"id": "hosted-model-1"}], "has_more": False, "last_id": None})

    seen = _serve(monkeypatch, handler)
    run = discovery.refresh_all()
    assert run.failed == 1 and not [r for r in seen if r.url.host == "api.anthropic.com"]   # external AI is off
    with transaction(demo) as conn:
        assert discovery.cached(conn)["ollama"].models == ["local-model:1"]
    _enable_external_ai(owner)
    discovery.refresh_all()
    with transaction(demo) as conn:
        assert discovery.cached(conn)["anthropic"].models == ["hosted-model-1"]
