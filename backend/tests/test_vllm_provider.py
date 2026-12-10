"""The local vLLM provider: schema-constrained requests, streaming, safe errors, and no external-AI gate."""

import json

import httpx
import pytest

from abteilo.ai import providers
from abteilo.ai.providers import ChatMessage, Completion, ProviderError
from abteilo.config import get_settings

SCHEMA = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}
ARGS = dict(model="Qwen/Qwen2.5-3B-Instruct-AWQ", system="Answer.", messages=[ChatMessage("user", "hi")], schema=SCHEMA,
            max_tokens=64, temperature=0.1)


def _serve(monkeypatch, handler):
    """Route the provider's HTTP calls to an in-process handler (no network, no GPU)."""
    monkeypatch.setattr(get_settings(), "vllm_url", "http://vllm.test/v1")
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(providers.httpx, "post", lambda url, **kw: httpx.Client(transport=transport).post(url, **kw))
    monkeypatch.setattr(providers.httpx, "stream",
                        lambda method, url, **kw: httpx.Client(transport=transport).stream(method, url, **kw))


def test_vllm_requests_schema_output_and_streams_until_done(monkeypatch):
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append(body)
        assert request.url.path == "/v1/chat/completions"
        assert body["response_format"] == {"type": "json_schema", "json_schema": {"name": "reply", "schema": SCHEMA}}
        if body.get("stream"):
            events = [{"choices": [{"delta": {"content": '{"ok": '}}]}, {"choices": [{"delta": {"content": "true}"}}]},
                      {"choices": [], "usage": {"prompt_tokens": 12, "completion_tokens": 5}}]
            return httpx.Response(200, text="".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n")
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": true}'}}],
                                         "usage": {"prompt_tokens": 12, "completion_tokens": 5}})

    _serve(monkeypatch, handler)
    done = providers.PROVIDERS["vllm"].complete_json(**ARGS)
    assert (done.text, done.input_tokens, done.output_tokens) == ('{"ok": true}', 12, 5)
    *pieces, final = list(providers.PROVIDERS["vllm"].stream_json(**ARGS))
    assert "".join(pieces) == '{"ok": true}' and isinstance(final, Completion) and final.output_tokens == 5
    assert "vllm" not in providers.EXTERNAL_PROVIDERS          # local: never behind the external-AI opt-in


def test_vllm_errors_are_safe_codes(monkeypatch):
    _serve(monkeypatch, lambda request: httpx.Response(404, json={"error": "model not served"}))
    with pytest.raises(ProviderError, match="MODEL_NOT_INSTALLED"):
        providers.PROVIDERS["vllm"].complete_json(**ARGS)
    _serve(monkeypatch, lambda request: httpx.Response(200, text='data: {"choices": [{"delta": {"content": "{"}}]}\n\n'))
    with pytest.raises(ProviderError, match="MODEL_STREAM_INTERRUPTED"):   # stream ended without [DONE]
        list(providers.PROVIDERS["vllm"].stream_json(**ARGS))
    monkeypatch.setattr(get_settings(), "vllm_url", None)
    with pytest.raises(ProviderError, match="PROVIDER_NOT_CONFIGURED"):
        providers.PROVIDERS["vllm"].complete_json(**ARGS)
