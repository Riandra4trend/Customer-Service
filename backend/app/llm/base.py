"""Provider-neutral LLM interface. The agent never imports a vendor SDK directly."""

from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal


class LLMError(Exception):
    def __init__(self, message: str, *, retryable: bool = False, kind: str = "error"):
        super().__init__(message)
        self.retryable = retryable
        self.kind = kind


class LLMUnavailable(LLMError):
    """No LLM configured (local mode) or provider circuit open. Callers must use their fallback."""

    def __init__(self, message: str = "LLM unavailable"):
        super().__init__(message, retryable=False, kind="unavailable")


class LLMTimeout(LLMError):
    def __init__(self, message: str = "LLM request timed out"):
        super().__init__(message, retryable=True, kind="timeout")


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]


@dataclass
class ToolCallRequest:
    name: str
    args: dict[str, Any]
    id: str | None = None


@dataclass
class ToolResultMessage:
    name: str
    result: dict[str, Any]
    id: str | None = None


@dataclass
class ChatMessage:
    role: Literal["user", "model", "tool"]
    text: str = ""
    tool_calls: list[ToolCallRequest] = field(default_factory=list)
    tool_results: list[ToolResultMessage] = field(default_factory=list)
    raw: Any = None  # provider-native content, round-tripped verbatim (e.g. Gemini thought signatures)


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass
class LLMResponse:
    text: str
    tool_calls: list[ToolCallRequest]
    usage: Usage
    model: str
    raw_content: Any = None
    finish_reason: str | None = None

    def as_message(self) -> ChatMessage:
        return ChatMessage(role="model", text=self.text, tool_calls=self.tool_calls, raw=self.raw_content)


@dataclass
class StreamChunk:
    delta: str = ""
    usage: Usage | None = None


class LLMProvider(ABC):
    name: str = "abstract"
    model: str = ""

    @property
    def available(self) -> bool:
        return True

    def health_status(self) -> str:
        """'ok' | 'unverified' | 'error: <reason>' | 'local' — shown by /ready."""
        return "unverified" if self.available else "local"

    @abstractmethod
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
    ) -> LLMResponse: ...

    @abstractmethod
    def stream(
        self,
        *,
        system: str,
        messages: list[ChatMessage],
        temperature: float = 0.3,
        max_output_tokens: int = 1024,
        purpose: str = "respond",
    ) -> AsyncIterator[StreamChunk]: ...

    async def generate_json(
        self, *, system: str, prompt: str, schema: dict[str, Any], purpose: str, fast: bool = True,
        max_output_tokens: int = 1024,
    ) -> dict[str, Any]:
        resp = await self.generate(
            system=system,
            messages=[ChatMessage(role="user", text=prompt)],
            json_schema=schema,
            temperature=0.0,
            max_output_tokens=max_output_tokens,
            purpose=purpose,
            fast=fast,
        )
        return parse_json_object(resp.text)

    async def aclose(self) -> None:  # pragma: no cover - default no-op
        return None


def parse_json_object(text: str) -> dict[str, Any]:
    """Parse a JSON object from model output, tolerating code fences."""
    text = (text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.DOTALL)
    try:
        value = json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, flags=re.DOTALL)
        if not m:
            raise LLMError("model returned non-JSON output", kind="bad_output") from None
        try:
            value = json.loads(m.group(0))
        except json.JSONDecodeError as exc:
            raise LLMError("model returned malformed JSON", kind="bad_output") from exc
    if not isinstance(value, dict):
        raise LLMError("model returned JSON that is not an object", kind="bad_output")
    return value
