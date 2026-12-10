"""Model gateway: route -> profile (+ fallbacks) -> policy check -> provider -> validated JSON.

Every call is recorded in core.ai_runs with metadata only (no prompt or answer
content). External providers are refused unless the owner has enabled external
AI for the company.

Fallback: a profile may name another profile to use while it is unavailable (down, not installed, overloaded,
not configured). The chain is at most MAX_CHAIN long; a model that just failed is skipped for DOWN_SECONDS, so
people do not each wait for its timeout. Every attempt is recorded, so the owner sees which model answered.
"""

import json
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import TypeVar
from uuid import UUID, uuid4

from pydantic import BaseModel, ValidationError
from sqlalchemy import Connection, text

from abteilo import health
from abteilo.ai import credentials
from abteilo.ai.providers import EXTERNAL_PROVIDERS, PROVIDERS, ChatMessage, Completion, ProviderError
from abteilo.authz import Principal
from abteilo.config import get_settings
from abteilo.db import transaction
from abteilo.errors import AppError

T = TypeVar("T", bound=BaseModel)


class ModelUnavailable(AppError):
    status_code, code, message = 503, "MODEL_UNAVAILABLE", "The AI model is not available right now."


class ModelBusy(AppError):
    status_code, code, message = 503, "MODEL_BUSY", "The AI model is busy with other requests. Try again in a moment."


@lru_cache(maxsize=1)
def _slots() -> threading.BoundedSemaphore:
    return threading.BoundedSemaphore(max(1, get_settings().max_concurrent_generations))


@contextmanager
def _generation_slot():
    """Bounded inference concurrency: one local GPU serves a few generations at a time; others queue briefly."""
    if not _slots().acquire(timeout=get_settings().generation_queue_seconds):
        raise ModelBusy()
    try:
        yield
    finally:
        _slots().release()


# Failures where another model may well succeed. Refusals and invalid output are answers, not outages.
FALLBACK_CODES = frozenset({"MODEL_UNAVAILABLE", "MODEL_TIMEOUT", "MODEL_NOT_INSTALLED", "PROVIDER_NOT_CONFIGURED",
                            "MODEL_RATE_LIMITED", "MODEL_STREAM_INTERRUPTED", "MODEL_NOT_FOUND", "PROVIDER_AUTH_FAILED",
                            "PROVIDER_KEY_UNREADABLE"})
MAX_CHAIN = 3
DOWN_SECONDS = 30.0
# shortcut: remembered per API process, so each process probes a failed model once; share it if this scales out.
_down_until: dict[tuple[UUID, str], float] = {}


class _ProviderDown(ModelUnavailable):
    """A provider outage that the next profile in the chain may cover."""


class ExternalAiDisabled(AppError):
    status_code, code, message = 409, "EXTERNAL_AI_DISABLED", "This model uses an external provider, which is disabled for your company."


@dataclass(frozen=True)
class Profile:
    code: str
    display_name: str
    provider: str
    model_name: str
    max_output_tokens: int
    temperature: float
    fallback: "Profile | None" = None
    # Set on the head of a chain when the routed profile itself may not be used here (an external model while
    # external AI is off): the code of that routed profile, so a reply can say a fallback answered.
    stands_in_for: str | None = None


_PROFILE_SQL = ("SELECT code, display_name, provider, model_name, max_output_tokens, temperature, enabled, fallback_code"
                " FROM core.model_profiles WHERE code = :c")


def _usable(conn: Connection, row) -> bool:
    if not row.enabled:
        return False
    if row.provider in EXTERNAL_PROVIDERS and not conn.execute(text("SELECT external_ai_enabled FROM core.company_settings")).scalar():
        return False
    return not (row.provider == "scripted" and get_settings().environment not in ("development", "test"))


def resolve_profile(conn: Connection, department_id: UUID | None, task_class: str) -> Profile:
    """Department route first, then the company default route; then its fallbacks that may be used here."""
    row = conn.execute(
        text(
            "SELECT mp.code, mp.display_name, mp.provider, mp.model_name, mp.max_output_tokens, mp.temperature, mp.enabled,"
            " mp.fallback_code"
            " FROM core.model_routes r JOIN core.model_profiles mp ON mp.company_id = r.company_id AND mp.code = r.profile_code"
            " WHERE r.task_class = :t AND (r.department_id = :d OR r.department_id IS NULL)"
            " ORDER BY r.department_id IS NULL LIMIT 1"
        ),
        {"t": task_class, "d": department_id},
    ).first()
    if row is None or not row.enabled:
        raise ModelUnavailable("No enabled model is routed for this work. Ask the owner to configure one.")
    # The routed profile and its fallbacks, in order; a disabled or not-allowed one is passed over, never used. A
    # routed external model while external AI is off is passed over too, so its local fallback answers (the
    # health page promises this); with no usable fallback the request is refused as before.
    rows, seen, code = [row] if _usable(conn, row) else [], {row.code}, row.fallback_code
    while code and len(seen) < MAX_CHAIN and code not in seen:
        nxt = conn.execute(text(_PROFILE_SQL), {"c": code}).first()
        if nxt is None:
            break
        seen.add(nxt.code)
        if _usable(conn, nxt):
            rows.append(nxt)
        code = nxt.fallback_code
    if not rows:
        raise ExternalAiDisabled() if row.provider in EXTERNAL_PROVIDERS else ModelUnavailable()
    profile = None
    for r in reversed(rows):
        profile = Profile(r.code, r.display_name, r.provider, r.model_name, r.max_output_tokens, float(r.temperature),
                          profile)
    return profile if rows[0].code == row.code else replace(profile, stands_in_for=row.code)


def _attempts(p: Principal, profile: Profile) -> list[Profile]:
    """The chain in order, without models that failed in the last DOWN_SECONDS (all of them if every one did)."""
    chain = []
    while profile is not None:
        chain.append(profile)
        profile = profile.fallback
    now = time.monotonic()
    return [x for x in chain if _down_until.get((p.company_id, x.code), 0) <= now] or chain


def _mark_down(p: Principal, profile: Profile) -> None:
    _down_until[(p.company_id, profile.code)] = time.monotonic() + DOWN_SECONDS


def complete(
    p: Principal,
    profile: Profile,
    *,
    output_model: type[T],
    system: str,
    messages: list[ChatMessage],
    stage: str,
    task_class: str,
    department_id: UUID | None,
    conversation_id: UUID | None,
    max_tokens: int | None = None,
    schema: dict | None = None,
    answered: list[Profile] | None = None,
) -> T:
    """`schema` constrains generation (may be stricter); `output_model` validates the result. Falls back along the
    profile's chain while a model is unavailable. `answered`, when given, receives the profile that produced the
    result, which differs from `profile` after a fallback."""
    attempts = _attempts(p, profile)
    for i, candidate in enumerate(attempts):
        try:
            result = _complete_one(p, candidate, output_model=output_model, system=system, messages=messages,
                                   stage=stage, task_class=task_class, department_id=department_id,
                                   conversation_id=conversation_id, max_tokens=max_tokens, schema=schema)
            if answered is not None:
                answered.append(candidate)
            return result
        except _ProviderDown:
            _mark_down(p, candidate)
            if i == len(attempts) - 1:
                raise
    raise ModelUnavailable()  # unreachable: the chain always holds the routed profile


def _credentials(p: Principal, profile: Profile) -> credentials.Credentials | None:
    """External providers get their key and base URL from the one resolver; local providers need none."""
    if profile.provider not in EXTERNAL_PROVIDERS:
        return None
    with transaction(p.company_id, p.user_id) as conn:
        creds = credentials.resolve(conn, profile.provider)
    if creds is None:
        raise ProviderError("PROVIDER_NOT_CONFIGURED")
    return creds


def _complete_one(p, profile, *, output_model, system, messages, stage, task_class, department_id, conversation_id,
                  max_tokens, schema):
    provider = PROVIDERS[profile.provider]
    status, error_code, completion = "ok", None, None
    try:
        creds = _credentials(p, profile)
        with _generation_slot():
            completion = provider.complete_json(
                model=profile.model_name,
                system=system,
                messages=messages,
                schema=schema or output_model.model_json_schema(),
                max_tokens=min(max_tokens or profile.max_output_tokens, profile.max_output_tokens),
                temperature=profile.temperature,
                credentials=creds,
            )
        try:
            return output_model.model_validate(json.loads(completion.text))
        except (ValueError, ValidationError) as exc:
            status, error_code = "invalid_output", "MODEL_INVALID_OUTPUT"
            raise ModelUnavailable("The model returned an invalid response.") from exc
    except ProviderError as exc:
        status, error_code = "error", exc.code
        raise (_ProviderDown() if exc.code in FALLBACK_CODES else ModelUnavailable()) from exc
    except ModelBusy:
        # Every generation slot was taken: not an answer. Recorded so health and metrics see the saturation; no
        # fallback, since the other profiles share the same slots.
        status, error_code = "error", "MODEL_BUSY"
        raise
    finally:
        _record_run(p, profile, stage, task_class, department_id, conversation_id, status, error_code, completion)


def stream(
    p: Principal,
    profile: Profile,
    *,
    output_model: type[T],
    system: str,
    messages: list[ChatMessage],
    stage: str,
    task_class: str,
    department_id: UUID | None,
    conversation_id: UUID | None,
    max_tokens: int | None = None,
    schema: dict | None = None,
    answered: list[Profile] | None = None,
) -> Iterator[str | T]:
    """Like `complete`, but yields text chunks while the model generates, then exactly one validated
    `output_model` instance. Providers without native streaming deliver the whole text as one chunk.
    Closing the iterator early cancels generation and is recorded as CLIENT_CANCELLED. Falls back along the chain
    only while nothing has been sent yet: text already shown is never mixed with another model's. `answered` as in
    `complete`, filled before the validated instance is yielded."""
    attempts = _attempts(p, profile)
    for i, candidate in enumerate(attempts):
        sent = False
        try:
            for item in _stream_one(p, candidate, output_model=output_model, system=system, messages=messages,
                                    stage=stage, task_class=task_class, department_id=department_id,
                                    conversation_id=conversation_id, max_tokens=max_tokens, schema=schema):
                sent = sent or isinstance(item, str)
                if answered is not None and not isinstance(item, str):
                    answered.append(candidate)
                yield item
            return
        except _ProviderDown:
            _mark_down(p, candidate)
            if sent or i == len(attempts) - 1:
                raise


def _stream_one(p, profile, *, output_model, system, messages, stage, task_class, department_id, conversation_id,
                max_tokens, schema):
    provider = PROVIDERS[profile.provider]
    status, error_code, completion = "ok", None, None
    args = dict(model=profile.model_name, system=system, messages=messages, schema=schema or output_model.model_json_schema(),
                max_tokens=min(max_tokens or profile.max_output_tokens, profile.max_output_tokens),
                temperature=profile.temperature)
    try:
        args["credentials"] = _credentials(p, profile)
        with _generation_slot():
            chunks = provider.stream_json(**args) if hasattr(provider, "stream_json") else _whole(provider, args)
            try:
                for item in chunks:
                    if isinstance(item, Completion):
                        completion = item
                    else:
                        yield item
            finally:
                close = getattr(chunks, "close", None)
                if close:
                    close()   # stops a provider stream that is still running (client went away)
        if completion is None:
            raise ProviderError("MODEL_STREAM_INTERRUPTED")
        try:
            parsed = output_model.model_validate(json.loads(completion.text))
        except (ValueError, ValidationError) as exc:
            status, error_code = "invalid_output", "MODEL_INVALID_OUTPUT"
            raise ModelUnavailable("The model returned an invalid response.") from exc
        yield parsed
    except ProviderError as exc:
        status, error_code = "error", exc.code
        raise (_ProviderDown() if exc.code in FALLBACK_CODES else ModelUnavailable()) from exc
    except ModelBusy:
        # Every generation slot was taken: not an answer. Recorded so health and metrics see the saturation; no
        # fallback, since the other profiles share the same slots.
        status, error_code = "error", "MODEL_BUSY"
        raise
    except GeneratorExit:
        status, error_code = "error", "CLIENT_CANCELLED"
        raise
    finally:
        _record_run(p, profile, stage, task_class, department_id, conversation_id, status, error_code, completion)


def _whole(provider, args: dict) -> Iterator[str | Completion]:
    completion = provider.complete_json(**args)
    yield completion.text
    yield completion


def _record_run(p, profile, stage, task_class, department_id, conversation_id, status, error_code, completion) -> None:
    health.observe_model(profile.provider, status)
    with transaction(p.company_id, p.user_id) as conn:
        conn.execute(
            text(
                "INSERT INTO core.ai_runs (id, company_id, user_id, department_id, conversation_id, profile_code, provider,"
                " model_name, task_class, stage, status, error_code, input_tokens, output_tokens, latency_ms)"
                " VALUES (:id, :c, :u, :d, :conv, :pc, :prov, :m, :tc, :st, :s, :e, :it, :ot, :lat)"
            ),
            {
                "id": uuid4(), "c": p.company_id, "u": p.user_id, "d": department_id, "conv": conversation_id,
                "pc": profile.code, "prov": profile.provider, "m": profile.model_name, "tc": task_class, "st": stage,
                "s": status, "e": error_code,
                "it": completion.input_tokens if completion else 0,
                "ot": completion.output_tokens if completion else 0,
                "lat": completion.latency_ms if completion else 0,
            },
        )
