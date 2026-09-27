"""Google Gemini implementation of ``LLMProvider`` (google-genai SDK).

Notes:
* Function calling is declarative only — automatic function calling is disabled; the agent runtime
  executes tools itself through the authorizing ``ToolExecutor``.
* The model's raw ``Content`` is round-tripped on tool turns so thought signatures are preserved.
* A small circuit breaker turns sustained outages into instant ``LLMUnavailable`` so customers get
  the deterministic fallback instead of waiting on timeouts.
"""

from __future__ import annotations

import asyncio
import logging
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
from app.llm.usage import current_tracker

log = logging.getLogger(__name__)

RETRYABLE_STATUS = {408, 429, 500, 502, 503, 504}


class CircuitBreaker:
    def __init__(self, threshold: int = 5, cooldown_s: float = 30.0):
        self.threshold = threshold
        self.cooldown_s = cooldown_s
        self.failures = 0
        self.opened_at: float | None = None

    def check(self) -> None:
        if self.opened_at is None:
            return
        if time.monotonic() - self.opened_at >= self.cooldown_s:
            self.opened_at = None  # half-open: let one request through
            self.failures = self.threshold - 1
            return
        raise LLMUnavailable("Gemini circuit open after repeated failures")

    def success(self) -> None:
        self.failures = 0
        self.opened_at = None

    def failure(self) -> None:
        self.failures += 1
        if self.failures >= self.threshold:
            self.opened_at = time.monotonic()


class GeminiProvider(LLMProvider):
    name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        fast_model: str | None = None,
        timeout_s: float = 30.0,
        max_retries: int = 2,
        thinking_budget: int | None = None,
    ):
        self.model = model
        self.fast_model = fast_model or model
        self.timeout_s = timeout_s
        self.thinking_budget = thinking_budget
        self.breaker = CircuitBreaker()
        self.client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(
                timeout=int(timeout_s * 1000),
                retry_options=types.HttpRetryOptions(
                    attempts=max_retries + 1,
                    initial_delay=0.5,
                    max_delay=4.0,
                    http_status_codes=sorted(RETRYABLE_STATUS),
                ),
            ),
        )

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

    def _config(
        self,
        *,
        system: str,
        tools: list[ToolSpec] | None,
        json_schema: dict[str, Any] | None,
        temperature: float,
        max_output_tokens: int,
    ) -> types.GenerateContentConfig:
        kwargs: dict[str, Any] = dict(
            system_instruction=system,
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        )
        if tools:
            kwargs["tools"] = [types.Tool(function_declarations=[
                types.FunctionDeclaration(name=t.name, description=t.description, parameters_json_schema=t.parameters)
                for t in tools
            ])]
            kwargs["tool_config"] = types.ToolConfig(
                function_calling_config=types.FunctionCallingConfig(
                    mode=types.FunctionCallingConfigMode.AUTO,
                    allowed_function_names=[t.name for t in tools],
                )
            )
        if json_schema is not None:
            kwargs["response_mime_type"] = "application/json"
            kwargs["response_json_schema"] = json_schema
        if self.thinking_budget is not None:
            kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=self.thinking_budget)
        return types.GenerateContentConfig(**kwargs)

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
            return LLMError(f"Gemini API error {exc.code}", retryable=exc.code in RETRYABLE_STATUS, kind="api")
        name = type(exc).__name__.lower()
        if "timeout" in name:
            return LLMTimeout()
        return LLMError(f"Gemini call failed: {type(exc).__name__}", retryable=True)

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
        try:
            resp = await asyncio.wait_for(
                self.client.aio.models.generate_content(
                    model=model,
                    contents=self._to_contents(messages),
                    config=self._config(system=system, tools=tools, json_schema=json_schema,
                                        temperature=temperature, max_output_tokens=max_output_tokens),
                ),
                timeout=self.timeout_s * 1.5,
            )
        except BaseException as exc:
            if isinstance(exc, asyncio.CancelledError):
                raise
            self.breaker.failure()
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
                calls.append(ToolCallRequest(name=part.function_call.name or "", args=dict(part.function_call.args or {}),
                                             id=part.function_call.id))
            elif part.text:
                text_parts.append(part.text)
        self.breaker.success()
        self._record(purpose, usage, started, "ok")
        if finish and "SAFETY" in finish and not text_parts and not calls:
            raise LLMError("Gemini blocked the response for safety", kind="blocked")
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
        started = time.perf_counter()
        usage = Usage()
        emitted = False
        try:
            iterator = await asyncio.wait_for(
                self.client.aio.models.generate_content_stream(
                    model=self.model,
                    contents=self._to_contents(messages),
                    config=self._config(system=system, tools=None, json_schema=None,
                                        temperature=temperature, max_output_tokens=max_output_tokens),
                ),
                timeout=self.timeout_s,
            )
            async for chunk in iterator:
                if chunk.usage_metadata:
                    usage = self._usage(chunk)
                for cand in chunk.candidates or []:
                    for part in (cand.content.parts if cand.content and cand.content.parts else []):
                        if part.text and not part.thought:
                            emitted = True
                            yield StreamChunk(delta=part.text)
        except BaseException as exc:
            if isinstance(exc, (asyncio.CancelledError, GeneratorExit)):
                raise
            self.breaker.failure()
            self._record(purpose, usage, started, "error")
            err = self._translate_error(exc)
            err.partial = emitted  # type: ignore[attr-defined]
            raise err from exc
        self.breaker.success()
        self._record(purpose, usage, started, "ok")
        yield StreamChunk(usage=usage)

    async def aclose(self) -> None:
        try:
            await self.client.aio.aclose()
        except Exception:  # pragma: no cover
            pass


class NullProvider(LLMProvider):
    """``LLM_PROVIDER=local``: no model. Every consumer falls back to its deterministic path."""

    name = "local"
    model = "deterministic"

    @property
    def available(self) -> bool:
        return False

    async def generate(self, **kwargs) -> LLMResponse:  # type: ignore[override]
        raise LLMUnavailable("No LLM configured (LLM_PROVIDER=local or GEMINI_API_KEY missing)")

    async def stream(self, **kwargs) -> AsyncIterator[StreamChunk]:  # type: ignore[override]
        raise LLMUnavailable("No LLM configured (LLM_PROVIDER=local or GEMINI_API_KEY missing)")
        yield StreamChunk()  # pragma: no cover  (makes this an async generator)
