"""Google Gemini implementation of ``LLMProvider`` (google-genai SDK, Gemini Developer API).

Notes:
* Function calling is declarative only — automatic function calling is disabled; the agent runtime
  executes tools itself through the authorizing ``ToolExecutor``.
* The model's raw ``Content`` is round-tripped on tool turns so thought signatures are preserved.
* Thinking is kept low: Gemini 3.x gets ``thinking_level`` (a level the model rejects falls back to "low", then
  to the model default, and the working choice is remembered); Gemini 2.5 gets ``thinking_budget``. Thinking
  tokens count against ``max_output_tokens``, so every call asks for at least ``MIN_OUTPUT_TOKENS``.
* Calls are short and never block a turn for long: a per-call deadline, one quick retry on 429/5xx, then the
  caller's deterministic fallback. MAX_TOKENS and empty answers are failures too.
* A circuit breaker turns sustained outages (and quota exhaustion: 429 with a ``retryDelay``) into instant
  ``LLMUnavailable`` so customers get the deterministic fallback instead of waiting on timeouts; it half-opens
  by itself, so the platform recovers when the quota returns.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import re
import time
from collections.abc import AsyncIterator
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.core import metrics
from app.llm.base import (
    ChatMessage,
    LLMError,
    LLMProvider,
    LLMResponse,
    LLMTimeout,
    LLMUnavailable,
    StreamChunk,
    ToolCallRequest,
    ToolSpec,
    Usage,
)
from app.llm.embeddings import retry_delay_seconds
from app.llm.usage import current_tracker

log = logging.getLogger(__name__)

RETRYABLE_STATUS = {408, 429, 500, 502, 503, 504}
QUICK_RETRY_STATUS = {429, 500, 502, 503, 504}
MIN_OUTPUT_TOKENS = 1024
THINKING_LEVELS = ("minimal", "low", "medium", "high")
LEVEL_TO_BUDGET = {"minimal": 0, "low": 512, "medium": 2048, "high": 8192}  # Gemini 2.5 equivalents
DEFINITIVE_COOLDOWN_S = 600.0  # wrong model / rejected key: fail fast for 10 minutes, then try again
_OMIT = "omit"


def model_family(model: str) -> str:
    """"2.5" (thinking_budget), "3" (thinking_level; also the *-latest aliases) or "other" (no thinking config)."""
    m = model.lower().removeprefix("models/")
    if m.startswith("gemini-2.5"):
        return "2.5"
    major = re.match(r"gemini-(\d+)", m)
    if (major and int(major.group(1)) >= 3) or re.match(r"gemini-(flash|flash-lite|pro)-latest$", m):
        return "3"
    return "other"


class CircuitBreaker:
    def __init__(self, threshold: int = 5, cooldown_s: float = 30.0):
        self.threshold = threshold
        self.cooldown_s = cooldown_s
        self.failures = 0
        self.opened_at: float | None = None
        self.open_for: float = cooldown_s
        self.reason: str | None = None

    @property
    def is_open(self) -> bool:
        return self.opened_at is not None and time.monotonic() - self.opened_at < self.open_for

    def check(self) -> None:
        if self.opened_at is None:
            return
        if time.monotonic() - self.opened_at >= self.open_for:
            self.opened_at = None  # half-open: let one request through
            self.failures = self.threshold - 1
            return
        raise LLMUnavailable(f"Gemini circuit open ({self.reason or 'repeated failures'})")

    def success(self) -> None:
        self.failures = 0
        self.opened_at = None
        self.reason = None

    def failure(self, reason: str | None = None) -> None:
        self.failures += 1
        if self.failures >= self.threshold:
            self.trip(self.cooldown_s, reason or "repeated failures")

    def trip(self, seconds: float, reason: str) -> None:
        """Open now for ``seconds`` (quota cooldown, definitive configuration errors)."""
        self.opened_at = time.monotonic()
        self.open_for = max(seconds, 0.0)
        self.failures = self.threshold
        self.reason = reason


def _api_code(exc: BaseException) -> int | None:
    return exc.code if isinstance(exc, genai_errors.APIError) else None


def describe_error(exc: BaseException) -> str:
    """Short, key-free description for logs and /ready."""
    code = _api_code(exc)
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError)) or "timeout" in type(exc).__name__.lower():
        return "timed out"
    if code is None:
        return type(exc).__name__
    msg = str(getattr(exc, "message", "") or "").strip().split("\n")[0][:140]
    label = {400: "bad request", 401: "API key rejected", 403: "permission denied", 404: "model not found",
             429: "quota exhausted", 500: "server error", 503: "overloaded", 504: "deadline exceeded"}.get(code, "")
    return f"{code} {label}".strip() + (f": {msg}" if msg and code in (400, 403, 404) else "")


class GeminiProvider(LLMProvider):
    name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        fast_model: str | None = None,
        timeout_s: float = 20.0,
        fast_timeout_s: float | None = None,
        max_retries: int = 1,
        thinking_budget: int | None = None,
        thinking_level: str | None = None,
    ):
        self.model = model
        self.fast_model = fast_model or model
        self.timeout_s = timeout_s
        self.fast_timeout_s = fast_timeout_s or timeout_s
        self.max_retries = max(0, max_retries)
        self.thinking_budget = thinking_budget
        self.thinking_level = (thinking_level or "").lower() or None
        self.breaker = CircuitBreaker()
        self._thinking_choice: dict[str, str] = {}  # model -> level that works / _OMIT
        self.validated: bool | None = None  # None = not checked yet
        self.last_error: str | None = None
        self._last_error_at = 0.0
        self._last_ok_at = 0.0
        # Retries are ours (bounded, quota-aware); the SDK must not add its own slow ones.
        self.client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(timeout=int(max(timeout_s, self.fast_timeout_s) * 1000),
                                           retry_options=types.HttpRetryOptions(attempts=1)),
        )

    # -- health ----------------------------------------------------------------------------------
    def health_status(self) -> str:
        if self.breaker.is_open:
            return f"error: {self.breaker.reason or 'unavailable'}"
        if self.last_error and self._last_error_at >= self._last_ok_at:
            return f"error: {self.last_error}"
        if self.validated or self._last_ok_at:
            return "ok"
        return "unverified"

    async def validate(self, timeout_s: float = 8.0) -> str:
        """Check the configured model(s) exist for this key (``models.get``; no quota used). Never raises."""
        try:
            for model in dict.fromkeys([self.model, self.fast_model]):
                await asyncio.wait_for(self.client.aio.models.get(model=model), timeout=timeout_s)
        except Exception as exc:  # noqa: BLE001 — a startup check must never crash the app
            self.validated = False
            self._note_error(describe_error(exc))
            if _api_code(exc) in (400, 401, 403, 404):
                self.breaker.trip(DEFINITIVE_COOLDOWN_S, self.last_error or "invalid configuration")
            log.warning("Gemini model check failed for %s: %s — chat uses the deterministic fallback until it "
                        "works", self.model, self.last_error)
        else:
            self.validated = True
            self._note_ok()
            log.info("Gemini model %s is available%s", self.model,
                     f" (fast model {self.fast_model})" if self.fast_model != self.model else "")
        return self.health_status()

    def _note_ok(self) -> None:
        self._last_ok_at = time.monotonic()
        self.last_error = None

    def _note_error(self, reason: str) -> None:
        self.last_error = reason
        self._last_error_at = time.monotonic()

    # -- conversion ----------------------------------------------------------------------------
    @staticmethod
    def _to_contents(messages: list[ChatMessage]) -> list[types.Content]:
        contents: list[types.Content] = []
        for m in messages:
            if m.role == "model":
                if m.raw is not None:
                    contents.append(m.raw)
                    continue
                parts = [types.Part(text=m.text)] if m.text else []
                parts += [types.Part(function_call=types.FunctionCall(name=c.name, args=c.args, id=c.id))
                          for c in m.tool_calls]
                contents.append(types.Content(role="model", parts=parts or [types.Part(text="")]))
            elif m.role == "tool":
                contents.append(types.Content(role="user", parts=[
                    types.Part(function_response=types.FunctionResponse(name=r.name, response=r.result, id=r.id))
                    for r in m.tool_results
                ]))
            else:
                contents.append(types.Content(role="user", parts=[types.Part(text=m.text)]))
        return contents

    def _thinking_config(self, model: str) -> types.ThinkingConfig | None:
        family = model_family(model)
        if family == "2.5":
            budget = self.thinking_budget
            if budget is None and self.thinking_level in LEVEL_TO_BUDGET:
                budget = LEVEL_TO_BUDGET[self.thinking_level]
                if budget == 0 and "pro" in model:
                    budget = 128  # 2.5 Pro cannot turn thinking off
            return types.ThinkingConfig(thinking_budget=budget) if budget is not None else None
        if family == "3":
            level = self._thinking_choice.get(model, self.thinking_level)
            if level and level != _OMIT and level in THINKING_LEVELS:
                return types.ThinkingConfig(thinking_level=level)
        return None

    def _config(
        self,
        *,
        model: str,
        system: str,
        tools: list[ToolSpec] | None,
        json_schema: dict[str, Any] | None,
        temperature: float,
        max_output_tokens: int,
    ) -> types.GenerateContentConfig:
        kwargs: dict[str, Any] = {
            "system_instruction": system,
            "max_output_tokens": max(max_output_tokens, MIN_OUTPUT_TOKENS),
            "automatic_function_calling": types.AutomaticFunctionCallingConfig(disable=True),
        }
        if model_family(model) != "3":
            # Gemini 3 is tuned for its default temperature (lower values can make it loop); older models
            # get the caller's low temperature for stable, factual output.
            kwargs["temperature"] = temperature
        if tools:
            kwargs["tools"] = [types.Tool(function_declarations=[
                types.FunctionDeclaration(name=t.name, description=t.description, parameters_json_schema=t.parameters)
                for t in tools
            ])]
            # AUTO may answer in text or call any declared tool. (The API rejects allowed_function_names unless the
            # mode is ANY — 400 "Please set allowed_function_names only when function calling mode is ANY"; the
            # declared list already is the allow-list, and the runtime refuses any other name.)
            kwargs["tool_config"] = types.ToolConfig(
                function_calling_config=types.FunctionCallingConfig(mode=types.FunctionCallingConfigMode.AUTO))
        if json_schema is not None:
            kwargs["response_mime_type"] = "application/json"
            kwargs["response_json_schema"] = json_schema
        thinking = self._thinking_config(model)
        if thinking is not None:
            kwargs["thinking_config"] = thinking
        return types.GenerateContentConfig(**kwargs)

    def _thinking_rejected(self, model: str, exc: BaseException) -> bool:
        """A 400 about the thinking setting: step down (configured → "low" → model default) and remember it."""
        if _api_code(exc) != 400 or "thinking" not in str(getattr(exc, "message", "") or exc).lower():
            return False
        current = self._thinking_choice.get(model, self.thinking_level)
        if model_family(model) != "3" or current in (None, _OMIT):
            return False
        nxt = "low" if current != "low" else _OMIT
        self._thinking_choice[model] = nxt
        log.warning("Gemini %s rejected thinking level %r; using %s from now on", model, current,
                    "the model default" if nxt == _OMIT else repr(nxt))
        return True

    def _retry_delay(self, exc: BaseException, attempt: int, deadline: float) -> float | None:
        """Seconds to wait before the single quick retry, or None to give up now."""
        if attempt >= self.max_retries or _api_code(exc) not in QUICK_RETRY_STATUS:
            return None
        if _api_code(exc) == 429:
            server = retry_delay_seconds(exc)
            if server is not None and server > 2.0:  # quota window: waiting would block the customer
                self.breaker.trip(min(server, 120.0), "quota exhausted (429)")
                return None
        delay = 0.4 + random.random() * 0.4
        return delay if time.perf_counter() + delay + 1.0 < deadline else None

    @staticmethod
    def _usage(resp: types.GenerateContentResponse) -> Usage:
        um = resp.usage_metadata
        if um is None:
            return Usage()
        out = (um.candidates_token_count or 0) + (um.thoughts_token_count or 0)
        return Usage(input_tokens=um.prompt_token_count or 0, output_tokens=out)

    def _record(self, purpose: str, usage: Usage, started: float, status: str) -> None:
        elapsed = time.perf_counter() - started
        metrics.LLM_LATENCY.labels(self.name, purpose, status).observe(elapsed)
        metrics.LLM_TOKENS.labels(self.name, "input").inc(usage.input_tokens)
        metrics.LLM_TOKENS.labels(self.name, "output").inc(usage.output_tokens)
        tracker = current_tracker()
        if tracker:
            tracker.record(purpose=purpose, input_tokens=usage.input_tokens,
                           output_tokens=usage.output_tokens, latency_ms=int(elapsed * 1000))

    def _translate_error(self, exc: BaseException) -> LLMError:
        metrics.LLM_ERRORS.labels(self.name, type(exc).__name__).inc()
        tracker = current_tracker()
        if tracker:
            tracker.record_error()
        if isinstance(exc, LLMError):
            return exc
        if isinstance(exc, (asyncio.TimeoutError, TimeoutError)):
            return LLMTimeout()
        if isinstance(exc, genai_errors.APIError):
            return LLMError(f"Gemini API error {exc.code} ({describe_error(exc)})",
                            retryable=exc.code in RETRYABLE_STATUS, kind="api")
        name = type(exc).__name__.lower()
        if "timeout" in name:
            return LLMTimeout()
        return LLMError(f"Gemini call failed: {type(exc).__name__}", retryable=True)

    def _failed(self, exc: BaseException) -> None:
        reason = describe_error(exc)
        self._note_error(reason)
        if _api_code(exc) in (401, 403, 404):  # configuration problem: retrying every turn is pointless
            self.breaker.trip(DEFINITIVE_COOLDOWN_S, reason)
        else:
            self.breaker.failure(reason)
        log.warning("Gemini call failed (%s)", reason)

    def _bad_output(self, purpose: str, usage: Usage, started: float, kind: str, message: str) -> LLMError:
        """The API worked but the answer is unusable (cut off by max tokens / empty): fall back."""
        self._record(purpose, usage, started, kind)
        metrics.LLM_ERRORS.labels(self.name, kind).inc()
        tracker = current_tracker()
        if tracker:
            tracker.record_error()
        log.warning("Gemini %s output unusable: %s", purpose, message)
        return LLMError(message, kind=kind)

    # -- API -------------------------------------------------------------------------------------
    async def generate(
        self,
        *,
        system: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None = None,
        json_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_output_tokens: int = 1024,
        purpose: str = "generate",
        fast: bool = False,
    ) -> LLMResponse:
        self.breaker.check()
        model = self.fast_model if fast else self.model
        started = time.perf_counter()
        deadline = started + (self.fast_timeout_s if fast else self.timeout_s)
        contents = self._to_contents(messages)
        attempt = thinking_steps = 0
        while True:
            try:
                resp = await asyncio.wait_for(
                    self.client.aio.models.generate_content(
                        model=model, contents=contents,
                        config=self._config(model=model, system=system, tools=tools, json_schema=json_schema,
                                            temperature=temperature, max_output_tokens=max_output_tokens),
                    ),
                    timeout=max(0.5, deadline - time.perf_counter()),
                )
                break
            except BaseException as exc:
                if isinstance(exc, asyncio.CancelledError):
                    raise
                if thinking_steps < 2 and self._thinking_rejected(model, exc):
                    thinking_steps += 1
                    continue
                delay = self._retry_delay(exc, attempt, deadline)
                if delay is not None:
                    attempt += 1
                    await asyncio.sleep(delay)
                    continue
                self._failed(exc)
                self._record(purpose, Usage(), started, "error")
                raise self._translate_error(exc) from exc

        usage = self._usage(resp)
        if not resp.candidates:
            self.breaker.success()
            self._record(purpose, usage, started, "blocked")
            reason = resp.prompt_feedback.block_reason if resp.prompt_feedback else "no candidates"
            raise LLMError(f"Gemini returned no candidates ({reason})", kind="blocked")
        cand = resp.candidates[0]
        finish = str(cand.finish_reason) if cand.finish_reason else None
        text_parts, calls = [], []
        for part in (cand.content.parts if cand.content and cand.content.parts else []):
            if part.thought:
                continue
            if part.function_call:
                calls.append(ToolCallRequest(name=part.function_call.name or "",
                                             args=dict(part.function_call.args or {}), id=part.function_call.id))
            elif part.text:
                text_parts.append(part.text)
        self.breaker.success()
        self._note_ok()
        if finish and "SAFETY" in finish and not text_parts and not calls:
            self._record(purpose, usage, started, "blocked")
            raise LLMError("Gemini blocked the response for safety", kind="blocked")
        if finish and "MAX_TOKENS" in finish:
            raise self._bad_output(purpose, usage, started, "truncated",
                                   f"answer cut off at the output limit ({usage.output_tokens} tokens incl. thinking)")
        if not calls and not "".join(text_parts).strip():
            raise self._bad_output(purpose, usage, started, "empty", f"empty answer (finish {finish})")
        self._record(purpose, usage, started, "ok")
        return LLMResponse(text="".join(text_parts), tool_calls=calls, usage=usage, model=model,
                           raw_content=cand.content, finish_reason=finish)

    async def stream(
        self,
        *,
        system: str,
        messages: list[ChatMessage],
        temperature: float = 0.3,
        max_output_tokens: int = 1024,
        purpose: str = "respond",
    ) -> AsyncIterator[StreamChunk]:
        self.breaker.check()
        model = self.model
        started = time.perf_counter()
        deadline = started + self.timeout_s
        contents = self._to_contents(messages)
        usage = Usage()
        emitted = False
        finish: str | None = None
        attempt = thinking_steps = 0
        while True:
            try:
                iterator = await asyncio.wait_for(
                    self.client.aio.models.generate_content_stream(
                        model=model, contents=contents,
                        config=self._config(model=model, system=system, tools=None, json_schema=None,
                                            temperature=temperature, max_output_tokens=max_output_tokens),
                    ),
                    timeout=max(0.5, deadline - time.perf_counter()),
                )
                it = iterator.__aiter__()
                while True:
                    remaining = deadline - time.perf_counter()
                    if remaining <= 0:
                        raise TimeoutError("stream deadline")
                    try:
                        chunk = await asyncio.wait_for(it.__anext__(), timeout=remaining)
                    except StopAsyncIteration:
                        break
                    if chunk.usage_metadata:
                        usage = self._usage(chunk)
                    for cand in chunk.candidates or []:
                        if cand.finish_reason:
                            finish = str(cand.finish_reason)
                        for part in (cand.content.parts if cand.content and cand.content.parts else []):
                            if part.text and not part.thought:
                                emitted = True
                                yield StreamChunk(delta=part.text)
                break
            except BaseException as exc:
                if isinstance(exc, (asyncio.CancelledError, GeneratorExit)):
                    raise
                if not emitted and thinking_steps < 2 and self._thinking_rejected(model, exc):
                    thinking_steps += 1
                    continue
                delay = None if emitted else self._retry_delay(exc, attempt, deadline)
                if delay is not None:
                    attempt += 1
                    await asyncio.sleep(delay)
                    continue
                self._failed(exc)
                self._record(purpose, usage, started, "error")
                err = self._translate_error(exc)
                err.partial = emitted  # type: ignore[attr-defined]
                raise err from exc
        self.breaker.success()
        self._note_ok()
        if finish and "MAX_TOKENS" in finish:
            err = self._bad_output(purpose, usage, started, "truncated", "streamed answer cut off at the output limit")
            err.partial = emitted  # type: ignore[attr-defined]
            raise err
        if not emitted:
            raise self._bad_output(purpose, usage, started, "empty", f"empty streamed answer (finish {finish})")
        self._record(purpose, usage, started, "ok")
        yield StreamChunk(usage=usage)

    async def aclose(self) -> None:
        with contextlib.suppress(Exception):  # shutting down: a failing close changes nothing
            await self.client.aio.aclose()


class NullProvider(LLMProvider):
    """``LLM_PROVIDER=local``: no model. Every consumer falls back to its deterministic path."""

    name = "local"
    model = "deterministic"

    @property
    def available(self) -> bool:
        return False

    def health_status(self) -> str:
        return "local"

    async def generate(self, **kwargs) -> LLMResponse:  # type: ignore[override]
        raise LLMUnavailable("No LLM configured (LLM_PROVIDER=local or GEMINI_API_KEY missing)")

    async def stream(self, **kwargs) -> AsyncIterator[StreamChunk]:  # type: ignore[override]
        raise LLMUnavailable("No LLM configured (LLM_PROVIDER=local or GEMINI_API_KEY missing)")
        yield StreamChunk()  # pragma: no cover  (makes this an async generator)
