"""Test harness.

* The demo dataset is seeded once per session into a template SQLite file (through the real
  ingestion + approval pipeline); every test gets a fresh copy, so tests are isolated and fast.
* No network: the LLM is either absent (deterministic fallbacks) or a ``ScriptedLLM`` that plays
  Gemini's role (structured output, tool calls, streaming, failures) per test.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import tempfile
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

_TMP = Path(tempfile.mkdtemp(prefix="cs-tests-"))
os.environ.update({
    "APP_ENV": "test",
    "LLM_PROVIDER": "local",
    "GEMINI_API_KEY": "",
    "DATABASE_URL": f"sqlite+aiosqlite:///{_TMP / 'template.db'}",
    "STORAGE_DIR": str(_TMP / "storage-template"),
    "SEED_DEMO_DATA": "false",
    "AUTO_CREATE_SCHEMA": "true",
    "JWT_SECRET": "test-secret-test-secret-test-secret-123",
    "RATE_LIMIT_CHAT_PER_MINUTE": "1000",
    "RATE_LIMIT_LOGIN_PER_MINUTE": "1000",
    "WS_HEARTBEAT_SECONDS": "1",
})

from app.config import get_settings  # noqa: E402
from app.core.ratelimit import rate_limiter  # noqa: E402
from app.db import session as db_session  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.domain.commerce import payment_provider  # noqa: E402
from app.llm.base import (  # noqa: E402
    ChatMessage,
    LLMError,
    LLMProvider,
    LLMResponse,
    LLMUnavailable,
    StreamChunk,
    ToolCallRequest,
    Usage,
)
from app.llm.embeddings import HashingEmbedder  # noqa: E402
from app.llm.factory import Providers, set_providers  # noqa: E402
from app.llm.ocr import NoOCR  # noqa: E402
from app.rag.index import index_manager  # noqa: E402

settings = get_settings()


class ScriptedLLM(LLMProvider):
    """Plays Gemini in tests. ``handlers[purpose]`` returns an LLMResponse / str / dict or raises."""

    name = "gemini"
    model = "scripted-gemini"

    def __init__(self) -> None:
        self.handlers: dict[str, Callable[..., Any]] = {}
        self.calls: list[dict[str, Any]] = []

    def on(self, purpose: str, handler: Callable[..., Any] | Any) -> ScriptedLLM:
        self.handlers[purpose] = handler if callable(handler) else (lambda **_: handler)
        return self

    async def _resolve(self, purpose: str, **kw) -> Any:
        self.calls.append({"purpose": purpose, **kw})
        handler = self.handlers.get(purpose)
        if handler is None:
            raise LLMUnavailable(f"no scripted handler for {purpose}")
        result = handler(**kw)
        if asyncio.iscoroutine(result):
            result = await result
        return result

    async def generate(self, *, system: str, messages: list[ChatMessage], tools=None, json_schema=None,
                       temperature: float = 0.2, max_output_tokens: int = 1024, purpose: str = "generate",
                       fast: bool = False) -> LLMResponse:
        import json

        out = await self._resolve(purpose, system=system, messages=messages, tools=tools, json_schema=json_schema)
        if isinstance(out, LLMResponse):
            return out
        if isinstance(out, dict):
            return LLMResponse(text=json.dumps(out), tool_calls=[], usage=Usage(100, 20), model=self.model)
        if isinstance(out, list):  # list of ToolCallRequest
            return LLMResponse(text="", tool_calls=out, usage=Usage(100, 10), model=self.model)
        return LLMResponse(text=str(out), tool_calls=[], usage=Usage(100, 20), model=self.model)

    async def stream(self, *, system: str, messages: list[ChatMessage], temperature: float = 0.3,
                     max_output_tokens: int = 1024, purpose: str = "respond"):
        out = await self._resolve(purpose, system=system, messages=messages)
        text = str(out)
        for i in range(0, len(text), 12):
            yield StreamChunk(delta=text[i:i + 12])
        yield StreamChunk(usage=Usage(200, len(text) // 4))


def tool_call(name: str, **args) -> ToolCallRequest:
    return ToolCallRequest(name=name, args=args, id=f"call_{uuid.uuid4().hex[:6]}")


def local_providers(llm: LLMProvider | None = None, ocr=None, embedder=None) -> Providers:
    from app.llm.gemini import NullProvider

    return Providers(llm=llm or NullProvider(), embedder=embedder or HashingEmbedder(dim=settings.embedding_dim),
                     ocr=ocr or NoOCR())


# ------------------------------------------------------------------------------------------------
# Session: build the seeded template DB once
# ------------------------------------------------------------------------------------------------
@pytest.fixture(scope="session")
def template_db() -> Path:
    async def build() -> None:
        import app.agent.tools.definitions  # noqa: F401
        import app.models  # noqa: F401
        from app.seed.seed import seed_all

        set_providers(local_providers())
        db_session.init_engine(settings.database_url)
        async with db_session.get_engine().begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await seed_all()
        await db_session.dispose_engine()

    asyncio.run(build())
    return _TMP / "template.db"


@pytest.fixture
def db_template(template_db: Path) -> tuple[Path, Path]:
    """(database, storage dir) every test starts from; test modules may override it."""
    return template_db, _TMP / "storage-template"


@pytest.fixture
async def db_file(db_template: tuple[Path, Path], tmp_path: Path) -> AsyncIterator[Path]:
    template, storage_template = db_template
    target = tmp_path / "test.db"
    shutil.copy(template, target)
    storage = tmp_path / "storage"
    shutil.copytree(storage_template, storage)
    settings.database_url = f"sqlite+aiosqlite:///{target}"
    settings.storage_dir = storage
    db_session.init_engine(settings.database_url)
    set_providers(local_providers())
    index_manager.invalidate()
    rate_limiter.reset()
    payment_provider.fail_next = 0
    payment_provider.calls.clear()
    yield target
    from app.agent.runtime import processor
    from app.realtime import outbox

    await processor.wait_all()
    await outbox.drain()
    await db_session.dispose_engine()


@pytest.fixture
async def client(db_file) -> AsyncIterator[httpx.AsyncClient]:
    from app.main import app

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=60) as c:
        yield c


@pytest.fixture
def llm() -> ScriptedLLM:
    """Swap in a scripted Gemini for this test (fallback handlers raise LLMUnavailable)."""
    scripted = ScriptedLLM()
    set_providers(local_providers(scripted))
    return scripted


# ------------------------------------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------------------------------------
class Api:
    def __init__(self, client: httpx.AsyncClient):
        self.c = client
        self.tokens: dict[str, str] = {}

    async def login(self, email: str) -> str:
        if email not in self.tokens:
            r = await self.c.post("/api/auth/login", json={"email": email, "password": "Demo123!"})
            assert r.status_code == 200, r.text
            self.tokens[email] = r.json()["access_token"]
        return self.tokens[email]

    async def h(self, email: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {await self.login(email)}"}

    async def get(self, email: str, url: str, **kw) -> httpx.Response:
        return await self.c.get(url, headers=await self.h(email), **kw)

    async def post(self, email: str, url: str, **kw) -> httpx.Response:
        return await self.c.post(url, headers=await self.h(email), **kw)

    async def session(self, email: str, new: bool = True) -> dict[str, Any]:
        r = await self.post(email, "/api/chat/session", json={"new": new})
        assert r.status_code == 200, r.text
        return r.json()

    async def say(self, email: str, conversation_id: str, content: str = "", action: dict | None = None,
                  client_message_id: str | None = None, attachment_ids: list[str] | None = None) -> dict[str, Any]:
        r = await self.post(email, "/api/chat/message", json={
            "conversation_id": conversation_id, "client_message_id": client_message_id or uuid.uuid4().hex,
            "content": content, "action": action, "attachment_ids": attachment_ids or [], "wait": True})
        assert r.status_code == 200, r.text
        return r.json()


@pytest.fixture
def api(client) -> Api:
    return Api(client)


def reply_of(result: dict[str, Any]) -> dict[str, Any]:
    replies = [m for m in result.get("replies", []) if m["role"] == "ai"]
    assert replies, f"no AI reply in {result}"
    return replies[-1]


async def db_rows(model, *where):
    from sqlalchemy import select

    async with db_session.session_scope() as db:
        return list((await db.execute(select(model).where(*where))).scalars().all())


__all__ = ["Api", "ScriptedLLM", "db_rows", "local_providers", "reply_of", "tool_call", "LLMError"]
