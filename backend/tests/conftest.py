"""Test harness.

* The demo dataset (base seed + sample pack: both verticals, catalogue, knowledge base) is seeded once per
  session into a template SQLite file, through the real ingestion + approval pipeline. Every test gets a fresh
  copy, so tests are isolated and fast. Seed times are relative to the template build, so time-sensitive demo
  orders (food windows, the 60-minute packing grace) behave exactly as right after a ``--reset``.
* No network: LLM_PROVIDER=local, EMBEDDING_PROVIDER=local (hash embedder), OCR_PROVIDER=none. Gemini is played
  by ``ScriptedLLM`` (structured output, tool calls, streaming, failures) per test.
* File storage (knowledge originals, uploads) is shared by all copies: names are random and nothing is deleted.
* Access tokens are stateless JWTs and every copy has the same users, so one login per account is cached for the
  whole session (bcrypt runs a dozen times instead of hundreds).
"""

from __future__ import annotations

import asyncio
import atexit
import io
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
atexit.register(shutil.rmtree, _TMP, True)
os.environ.update({
    "APP_ENV": "test",
    "LLM_PROVIDER": "local",
    "EMBEDDING_PROVIDER": "local",
    "OCR_PROVIDER": "none",
    "GEMINI_API_KEY": "",
    "DATABASE_URL": f"sqlite+aiosqlite:///{_TMP / 'template.db'}",
    "STORAGE_DIR": str(_TMP / "storage-template"),
    "SEED_DEMO_DATA": "false",
    "AUTO_CREATE_SCHEMA": "true",
    "DEMO_SIMULATION": "true",  # the /advance demo control needs it; the simulator loop never starts under pytest
    "DEMO_SIMULATION_SPEED": "1",
    "JWT_SECRET": "test-secret-test-secret-test-secret-123",
    "RATE_LIMIT_CHAT_PER_MINUTE": "1000",
    "RATE_LIMIT_LOGIN_PER_MINUTE": "1000",
    "RATE_LIMIT_ASSIST_PER_MINUTE": "1000",
    "WS_HEARTBEAT_SECONDS": "1",
})
# app modules are imported only now, after the environment above is in place (settings are read on import)
from app.config import get_settings
from app.core.ratelimit import rate_limiter
from app.db import session as db_session
from app.db.base import Base
from app.domain.commerce import payment_provider
from app.llm.base import (
    ChatMessage,
    LLMError,
    LLMProvider,
    LLMResponse,
    LLMUnavailable,
    StreamChunk,
    ToolCallRequest,
    Usage,
)
from app.llm.embeddings import HashingEmbedder
from app.llm.factory import Providers, set_providers
from app.llm.ocr import NoOCR
from app.rag.index import get_revision, index_manager

settings = get_settings()

BUDI, SITI, ANDI, MAYA = (f"{n}@example.com" for n in ("budi", "siti", "andi", "maya"))
RUDI, DEWI, FAJAR, KEVIN, HENDRA, PUTRI = (f"{n}@example.com" for n in
                                           ("rudi", "dewi", "fajar", "kevin", "hendra", "putri"))
ADMIN, KM, SUP, AGENT, AGENT2, VIEWER = ("admin@cs.local", "km@cs.local", "supervisor@cs.local", "agent@cs.local",
                                         "agent2@cs.local", "viewer@cs.local")

# What the template build observed (asserted by tests: the sample pack loads once, then is a no-op).
TEMPLATE_INFO: dict[str, Any] = {}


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
# Session: build the seeded template DB once (base demo data + sample pack)
# ------------------------------------------------------------------------------------------------
@pytest.fixture(scope="session")
def template_db() -> Path:
    async def build() -> None:
        import app.agent.tools.definitions  # registers the tools
        import app.models  # noqa: F401
        from app.seed import sample_data as S
        from app.seed.seed import seed_all

        set_providers(local_providers())
        db_session.init_engine(settings.database_url)
        async with db_session.get_engine().begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        TEMPLATE_INFO["base_seeded"] = await seed_all()
        TEMPLATE_INFO["sample_loaded"] = await S.load_samples()
        TEMPLATE_INFO["sample_loaded_again"] = await S.load_samples()  # idempotent: False
        async with db_session.session_scope() as db:
            TEMPLATE_INFO["revision"] = await get_revision(db)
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
    settings.database_url = f"sqlite+aiosqlite:///{target}"
    # File storage is shared by every copy: stored files get random names and are never deleted by the app, so
    # uploads of one test never collide with another's and the seeded originals stay readable (re-index).
    settings.storage_dir = storage_template
    db_session.init_engine(settings.database_url)
    set_providers(local_providers())
    _reuse_or_drop_index(template)
    rate_limiter.reset()
    payment_provider.fail_next = 0
    payment_provider.calls.clear()
    yield target
    from app.agent.runtime import processor
    from app.realtime import outbox

    await processor.wait_all()
    await outbox.drain()
    await db_session.dispose_engine()


def _reuse_or_drop_index(template: Path) -> None:
    """The in-memory knowledge index may be reused across tests only when it was built from the template's own
    knowledge (same revision, same embedder): every copy then has exactly the same chunks. A test that changed the
    knowledge (new version, unpublish, archive) left an index at another revision, which is dropped here."""
    idx = index_manager._index  # the process-local cache (peeked at by the harness only)
    if (idx is None or template != _TMP / "template.db" or idx.revision != TEMPLATE_INFO.get("revision")
            or idx.model_id != HashingEmbedder(dim=settings.embedding_dim).model_id):
        index_manager.invalidate()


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
_TOKENS: dict[str, str] = {}  # email -> access token, valid in every copy of the template


class Api:
    def __init__(self, client: httpx.AsyncClient):
        self.c = client

    async def login(self, email: str, *, fresh: bool = False) -> str:
        if fresh or email not in _TOKENS:
            r = await self.c.post("/api/auth/login", json={"email": email, "password": "Demo123!"})
            assert r.status_code == 200, r.text
            _TOKENS[email] = r.json()["access_token"]
        return _TOKENS[email]

    async def h(self, email: str | None) -> dict[str, str]:
        return {"Authorization": f"Bearer {await self.login(email)}"} if email else {}

    async def get(self, email: str | None, url: str, **kw) -> httpx.Response:
        return await self.c.get(url, headers=await self.h(email), **kw)

    async def post(self, email: str | None, url: str, **kw) -> httpx.Response:
        return await self.c.post(url, headers=await self.h(email), **kw)

    async def session(self, email: str, new: bool = True) -> dict[str, Any]:
        r = await self.post(email, "/api/chat/session", json={"new": new})
        assert r.status_code == 200, r.text
        return r.json()

    async def cid(self, email: str) -> str:
        """A fresh conversation id for this customer."""
        return (await self.session(email))["conversation"]["id"]

    async def say(self, email: str, conversation_id: str, content: str = "", action: dict | None = None,
                  client_message_id: str | None = None, attachment_ids: list[str] | None = None) -> dict[str, Any]:
        r = await self.post(email, "/api/chat/message", json={
            "conversation_id": conversation_id, "client_message_id": client_message_id or uuid.uuid4().hex,
            "content": content, "action": action, "attachment_ids": attachment_ids or [], "wait": True})
        assert r.status_code == 200, r.text
        return r.json()

    async def press(self, email: str, conversation_id: str, button: dict[str, Any]) -> dict[str, Any]:
        """Press a suggested action (sends its label + action, like the chat UI)."""
        return await self.say(email, conversation_id, button["label"], action=button["action"])

    async def photo(self, email: str, conversation_id: str) -> str:
        r = await self.post(email, "/api/chat/attachments", data={"conversation_id": conversation_id},
                            files={"file": ("foto.png", png(), "image/png")})
        assert r.status_code == 200, r.text
        return r.json()["id"]

    async def order(self, email: str, order_id: str) -> dict[str, Any]:
        r = await self.get(email, f"/api/shop/orders/{order_id}")
        assert r.status_code == 200, r.text
        return r.json()

    async def item_id(self, email: str, order_id: str, name: str) -> str:
        items = (await self.order(email, order_id))["items"]
        return next(i["item_id"] for i in items if i["name"] == name)

    async def claim(self, email: str, order_id: str, reason: str, items: list[tuple[str, int]] | None = None, *,
                    photo: bool = False, note: str | None = None, conversation_id: str | None = None,
                    text: str | None = None) -> dict[str, Any]:
        """The complaint wizard: new conversation, optional photo, then the structured ``claim`` action."""
        cid = conversation_id or await self.cid(email)
        action: dict[str, Any] = {"type": "claim", "order_id": order_id, "reason": reason}
        if items is not None:
            action["items"] = [{"item_id": await self.item_id(email, order_id, name), "quantity": qty}
                               for name, qty in items]
        if note:
            action["note"] = note
        attachments = [await self.photo(email, cid)] if photo else None
        res = await self.say(email, cid, text if text is not None else f"Komplain {order_id}", action=action,
                             attachment_ids=attachments)
        return res | {"conversation_id": cid}


@pytest.fixture
def api(client) -> Api:
    return Api(client)


def png() -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "orange").save(buf, format="PNG")
    return buf.getvalue()


def reply_of(result: dict[str, Any]) -> dict[str, Any]:
    replies = [m for m in result.get("replies", []) if m["role"] == "ai"]
    assert replies, f"no AI reply in {result}"
    return replies[-1]


def buttons(reply: dict[str, Any], kind: str | None = None) -> list[dict[str, Any]]:
    """Suggested actions of a reply, optionally only those whose action type is ``kind``."""
    return [a for a in reply.get("suggested_actions", []) if kind is None or a["action"].get("type") == kind]


def card(reply: dict[str, Any], kind: str) -> dict[str, Any]:
    found = [c for c in reply.get("cards", []) if c.get("kind") == kind]
    assert found, f"no {kind} card in {[c.get('kind') for c in reply.get('cards', [])]}: {reply['content'][:200]}"
    return found[0]


def offers_handoff(reply: dict[str, Any]) -> bool:
    return bool(buttons(reply, "handoff"))


def err(r: httpx.Response) -> tuple[int, str | None]:
    """(status, error code) of an API answer."""
    try:
        return r.status_code, (r.json().get("error") or {}).get("code")
    except ValueError:
        return r.status_code, None


async def db_rows(model, *where, order_by=None):
    from sqlalchemy import select

    async with db_session.session_scope() as db:
        stmt = select(model).where(*where)
        if order_by is not None:
            stmt = stmt.order_by(order_by)
        return list((await db.execute(stmt)).scalars().all())


async def decisions(conversation_id: str) -> list[str]:
    """Policy decision codes the tools returned in this conversation (refund eligibility, cancellation)."""
    from app.models import ToolCall

    out = []
    for t in await db_rows(ToolCall, ToolCall.conversation_id == conversation_id, order_by=ToolCall.created_at):
        if isinstance(t.result, dict) and t.result.get("decision_code"):
            out.append(t.result["decision_code"])
        elif isinstance(t.result, dict) and isinstance(t.result.get("result"), dict) \
                and t.result["result"].get("decision_code"):
            out.append(t.result["result"]["decision_code"])
    return out


async def case_of(conversation_id: str):
    from app.models import Case

    cases = await db_rows(Case, Case.conversation_id == conversation_id, order_by=Case.created_at)
    assert cases, f"no case for {conversation_id}"
    return cases[-1]


__all__ = [
    "TEMPLATE_INFO",
    "Api",
    "LLMError",
    "ScriptedLLM",
    "buttons",
    "card",
    "case_of",
    "db_rows",
    "decisions",
    "err",
    "local_providers",
    "offers_handoff",
    "png",
    "reply_of",
    "tool_call",
]
