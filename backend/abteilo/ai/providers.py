"""Model providers behind one protocol.

A provider takes a system prompt, chat messages and a JSON schema and returns
the model's JSON text plus token counts. Local providers (Ollama, vLLM) read their
URL from server configuration. External providers (Anthropic, OpenAI-compatible)
receive their key and base URL as `credentials`, which the gateway gets from the
one resolver, abteilo.ai.credentials.resolve; they never read a key themselves.

Adding a provider type = implement `ModelProvider` and add it to `PROVIDERS`.
"""

import json
import time
from collections import deque
from collections.abc import Iterator
from dataclasses import dataclass
from typing import TYPE_CHECKING, Protocol

import anthropic
import httpx

from abteilo.config import get_settings

if TYPE_CHECKING:
    from abteilo.ai.credentials import Credentials

EXTERNAL_PROVIDERS = frozenset({"openai_compatible", "anthropic"})


class ProviderError(Exception):
    """Carries a stable, safe code only; never provider response bodies."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class ChatMessage:
    role: str  # "user" | "assistant"
    content: str


@dataclass(frozen=True)
class Completion:
    text: str
    input_tokens: int
    output_tokens: int
    latency_ms: int


class ModelProvider(Protocol):
    def complete_json(
        self, *, model: str, system: str, messages: list[ChatMessage], schema: dict, max_tokens: int, temperature: float,
        credentials: "Credentials | None" = None,
    ) -> Completion: ...


class StreamingProvider(Protocol):
    """Optional: yields text chunks as they are generated, then exactly one Completion (full text and usage).
    Closing the iterator early must stop generation (the HTTP stream is closed)."""

    def stream_json(
        self, *, model: str, system: str, messages: list[ChatMessage], schema: dict, max_tokens: int, temperature: float,
        credentials: "Credentials | None" = None,
    ) -> Iterator[str | Completion]: ...


def _elapsed_ms(start: float) -> int:
    return int((time.monotonic() - start) * 1000)


class OllamaProvider:
    """Local open-source models via Ollama's native chat API with schema-constrained output."""

    def complete_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        settings = get_settings()
        start = time.monotonic()
        try:
            response = httpx.post(
                f"{settings.ollama_url.rstrip('/')}/api/chat",
                json={
                    "model": model,
                    "stream": False,
                    "format": schema,
                    "options": {"temperature": temperature, "num_predict": max_tokens},
                    "messages": [{"role": "system", "content": system}]
                    + [{"role": m.role, "content": m.content} for m in messages],
                },
                timeout=settings.model_timeout_seconds,
            )
        except httpx.TimeoutException as exc:
            raise ProviderError("MODEL_TIMEOUT") from exc
        except httpx.HTTPError as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc
        if response.status_code == 404:
            raise ProviderError("MODEL_NOT_INSTALLED")
        if response.status_code != 200:
            raise ProviderError("MODEL_UNAVAILABLE")
        body = _body(response)
        try:
            return Completion(
                text=(body.get("message") or {}).get("content") or "",
                input_tokens=int(body.get("prompt_eval_count") or 0),
                output_tokens=int(body.get("eval_count") or 0),
                latency_ms=_elapsed_ms(start),
            )
        except _SHAPE_ERRORS as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc


    def stream_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        settings = get_settings()
        start = time.monotonic()
        parts: list[str] = []
        try:
            with httpx.stream(
                "POST", f"{settings.ollama_url.rstrip('/')}/api/chat",
                json={
                    "model": model,
                    "stream": True,
                    "format": schema,
                    "options": {"temperature": temperature, "num_predict": max_tokens},
                    "messages": [{"role": "system", "content": system}]
                    + [{"role": m.role, "content": m.content} for m in messages],
                },
                timeout=settings.model_timeout_seconds,
            ) as response:
                if response.status_code == 404:
                    raise ProviderError("MODEL_NOT_INSTALLED")
                if response.status_code != 200:
                    raise ProviderError("MODEL_UNAVAILABLE")
                for line in response.iter_lines():
                    if not line:
                        continue
                    chunk = json.loads(line)
                    if chunk.get("error"):
                        raise ProviderError("MODEL_UNAVAILABLE")
                    piece = (chunk.get("message") or {}).get("content") or ""
                    if piece:
                        parts.append(piece)
                        yield piece
                    if chunk.get("done"):
                        yield Completion("".join(parts), int(chunk.get("prompt_eval_count") or 0),
                                         int(chunk.get("eval_count") or 0), _elapsed_ms(start))
                        return
        except httpx.TimeoutException as exc:
            raise ProviderError("MODEL_TIMEOUT") from exc
        except (httpx.HTTPError, *_SHAPE_ERRORS) as exc:
            raise ProviderError("MODEL_STREAM_INTERRUPTED") from exc
        raise ProviderError("MODEL_STREAM_INTERRUPTED")  # the stream ended without its final message


# A body that parses but has another shape (a list, a string where an object belongs, a non-numeric count).
_SHAPE_ERRORS = (ValueError, AttributeError, TypeError, IndexError, KeyError)


def _body(response: httpx.Response) -> dict:
    """The provider's JSON object. A 200 that is not one (a proxy's HTML page, a cut-off body) is an outage, not an
    answer: it raises a ProviderError, so the gateway records it and falls back."""
    try:
        body = response.json()
    except ValueError as exc:
        raise ProviderError("MODEL_UNAVAILABLE") from exc
    if not isinstance(body, dict):
        raise ProviderError("MODEL_UNAVAILABLE")
    return body


def _vllm_request(model, system, messages, schema, max_tokens, temperature, stream: bool) -> dict:
    body = {
        "model": model,
        "max_tokens": max_tokens,
        "temperature": temperature,
        # Structured output: the server constrains generation to the schema, as Ollama's `format` does.
        "response_format": {"type": "json_schema", "json_schema": {"name": "reply", "schema": schema}},
        "messages": [{"role": "system", "content": system}] + [{"role": m.role, "content": m.content} for m in messages],
    }
    if stream:
        body |= {"stream": True, "stream_options": {"include_usage": True}}
    return body


class VllmProvider:
    """Open-source models served by vLLM inside your own network (local, not external). vLLM batches many requests
    on one GPU, so concurrent users wait far less than with one-at-a-time serving. Speaks the OpenAI chat API."""

    def complete_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        settings = get_settings()
        if not settings.vllm_url:
            raise ProviderError("PROVIDER_NOT_CONFIGURED")
        start = time.monotonic()
        try:
            response = httpx.post(f"{settings.vllm_url.rstrip('/')}/chat/completions",
                                  json=_vllm_request(model, system, messages, schema, max_tokens, temperature, False),
                                  timeout=settings.model_timeout_seconds)
        except httpx.TimeoutException as exc:
            raise ProviderError("MODEL_TIMEOUT") from exc
        except httpx.HTTPError as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc
        if response.status_code == 404:
            raise ProviderError("MODEL_NOT_INSTALLED")
        if response.status_code != 200:
            raise ProviderError("MODEL_UNAVAILABLE")
        body = _body(response)
        try:
            usage = body.get("usage") or {}
            return Completion(((body.get("choices") or [{}])[0].get("message") or {}).get("content") or "",
                              int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0),
                              _elapsed_ms(start))
        except _SHAPE_ERRORS as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc

    def stream_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        settings = get_settings()
        if not settings.vllm_url:
            raise ProviderError("PROVIDER_NOT_CONFIGURED")
        start = time.monotonic()
        parts: list[str] = []
        usage: dict = {}
        try:
            with httpx.stream("POST", f"{settings.vllm_url.rstrip('/')}/chat/completions",
                              json=_vllm_request(model, system, messages, schema, max_tokens, temperature, True),
                              timeout=settings.model_timeout_seconds) as response:
                if response.status_code == 404:
                    raise ProviderError("MODEL_NOT_INSTALLED")
                if response.status_code != 200:
                    raise ProviderError("MODEL_UNAVAILABLE")
                for line in response.iter_lines():
                    if not line.startswith("data: "):
                        continue
                    data = line[6:]
                    if data == "[DONE]":
                        yield Completion("".join(parts), int(usage.get("prompt_tokens") or 0),
                                         int(usage.get("completion_tokens") or 0), _elapsed_ms(start))
                        return
                    chunk = json.loads(data)
                    usage = chunk.get("usage") or usage
                    for choice in chunk.get("choices") or []:
                        piece = (choice.get("delta") or {}).get("content") or ""
                        if piece:
                            parts.append(piece)
                            yield piece
        except httpx.TimeoutException as exc:
            raise ProviderError("MODEL_TIMEOUT") from exc
        except (httpx.HTTPError, *_SHAPE_ERRORS) as exc:
            raise ProviderError("MODEL_STREAM_INTERRUPTED") from exc
        raise ProviderError("MODEL_STREAM_INTERRUPTED")  # the stream ended without [DONE]


class OpenAICompatibleProvider:
    """Any OpenAI-compatible chat endpoint (OpenAI itself, or another service with the same API)."""

    def complete_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        settings = get_settings()
        if credentials is None or not credentials.base_url:
            raise ProviderError("PROVIDER_NOT_CONFIGURED")
        start = time.monotonic()
        instruction = system + "\n\nRespond with a single JSON object matching this JSON schema:\n" + json.dumps(schema)
        try:
            response = httpx.post(
                f"{credentials.base_url.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {credentials.api_key.get_secret_value()}"},
                json={
                    "model": model,
                    "max_tokens": max_tokens,
                    "temperature": temperature,
                    "response_format": {"type": "json_object"},
                    "messages": [{"role": "system", "content": instruction}]
                    + [{"role": m.role, "content": m.content} for m in messages],
                },
                timeout=settings.model_timeout_seconds,
                follow_redirects=False,
            )
        except httpx.TimeoutException as exc:
            raise ProviderError("MODEL_TIMEOUT") from exc
        except httpx.HTTPError as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc
        if response.status_code == 429:
            raise ProviderError("MODEL_RATE_LIMITED")
        if response.status_code in (401, 403):
            raise ProviderError("PROVIDER_AUTH_FAILED")
        if response.status_code == 404 or _names_missing_model(response):
            raise ProviderError("MODEL_NOT_FOUND")
        if response.status_code != 200:
            raise ProviderError("MODEL_UNAVAILABLE")
        body = _body(response)
        try:
            usage = body.get("usage") or {}
            choices = body.get("choices") or [{}]
            return Completion(
                text=(choices[0].get("message") or {}).get("content") or "",
                input_tokens=int(usage.get("prompt_tokens") or 0),
                output_tokens=int(usage.get("completion_tokens") or 0),
                latency_ms=_elapsed_ms(start),
            )
        except _SHAPE_ERRORS as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc


def _names_missing_model(response: httpx.Response) -> bool:
    """OpenAI-style services answer an unknown model with 400/404 and error code `model_not_found`. Only that code
    is read; the body itself is never passed on."""
    if response.status_code not in (400, 404):
        return False
    try:
        error = response.json().get("error")
        return isinstance(error, dict) and error.get("code") == "model_not_found"
    except (ValueError, AttributeError):
        return False


# Models that accept the server-side refusal fallback.
_FALLBACK_MODELS = frozenset({"claude-opus-5-5", "claude-opus-5", "claude-fable-5-1"})


class AnthropicProvider:
    """Claude for heavy work, only when the owner has enabled external AI."""

    def complete_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        settings = get_settings()
        if credentials is None:
            raise ProviderError("PROVIDER_NOT_CONFIGURED")
        client = anthropic.Anthropic(
            api_key=credentials.api_key.get_secret_value(), base_url=credentials.base_url,
            timeout=settings.model_timeout_seconds, max_retries=1,
        )
        params = dict(
            model=model,
            max_tokens=max_tokens,
            system=system,
            messages=[{"role": m.role, "content": m.content} for m in messages],
            output_config={"format": {"type": "json_schema", "schema": schema}},
        )
        start = time.monotonic()
        try:
            if model in _FALLBACK_MODELS:
                response = client.beta.messages.create(
                    **params, betas=["server-side-fallback-2026-07-01"], fallbacks="default"
                )
            else:
                response = client.messages.create(**params)
        except anthropic.RateLimitError as exc:
            raise ProviderError("MODEL_RATE_LIMITED") from exc
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
            raise ProviderError("PROVIDER_AUTH_FAILED") from exc
        except anthropic.NotFoundError as exc:      # the provider does not know this model (or this key cannot use it)
            raise ProviderError("MODEL_NOT_FOUND") from exc
        except anthropic.APIStatusError as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc
        except anthropic.APIConnectionError as exc:
            raise ProviderError("MODEL_UNAVAILABLE") from exc
        if response.stop_reason == "refusal":
            raise ProviderError("MODEL_REFUSED")
        text = "".join(block.text for block in response.content if block.type == "text")
        return Completion(text, response.usage.input_tokens, response.usage.output_tokens, _elapsed_ms(start))


class ScriptedProvider:
    """Deterministic provider for tests and offline demos: returns queued JSON replies."""

    def __init__(self) -> None:
        self.replies: deque[str] = deque()
        self.calls: list[dict] = []

    def complete_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        self.calls.append({"model": model, "system": system, "messages": messages, "schema": schema})
        if not self.replies:
            raise ProviderError("MODEL_UNAVAILABLE")
        return Completion(self.replies.popleft(), 10, 10, 1)

    def stream_json(self, *, model, system, messages, schema, max_tokens, temperature, credentials=None):
        """Streams the queued reply in small chunks, so incremental parsing is exercised in tests."""
        text = self.complete_json(model=model, system=system, messages=messages, schema=schema, max_tokens=max_tokens,
                                  temperature=temperature).text
        for i in range(0, len(text), 17):
            yield text[i:i + 17]
        yield Completion(text, 10, 10, 1)


PROVIDERS: dict[str, ModelProvider] = {
    "ollama": OllamaProvider(),
    "vllm": VllmProvider(),
    "openai_compatible": OpenAICompatibleProvider(),
    "anthropic": AnthropicProvider(),
    "scripted": ScriptedProvider(),
}
