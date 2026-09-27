"""Plays every sample scenario through the real API and prints what the AI agent did.

Uses a throw-away SQLite database (the dev database is never touched): seeds the base demo data and the
sample pack, then runs each customer scenario from ``app.seed.sample_data.SCENARIOS`` in order, followed
by the supervisor approving the refund that waits in the CRM.

Run: uv run python scripts/run_sample_scenarios.py              # LLM from .env (Gemini when a key is set)
     uv run python scripts/run_sample_scenarios.py --offline    # deterministic fallbacks, no API key needed
     uv run python scripts/run_sample_scenarios.py --only C01,C05
"""

from __future__ import annotations

import argparse
import asyncio
import io
import os
import shutil
import sys
import tempfile
import textwrap
import uuid
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
PASSWORD = "Demo123!"


def configure(offline: bool) -> Path:
    """Point the app at a temporary database before anything from ``app`` is imported."""
    tmp = Path(tempfile.mkdtemp(prefix="cs-scenarios-"))
    os.environ.update({
        "DATABASE_URL": f"sqlite+aiosqlite:///{tmp / 'scenarios.db'}", "STORAGE_DIR": str(tmp / "storage"),
        "SEED_DEMO_DATA": "false", "AUTO_CREATE_SCHEMA": "true", "RATE_LIMIT_CHAT_PER_MINUTE": "1000",
        "RATE_LIMIT_LOGIN_PER_MINUTE": "1000", "RATE_LIMIT_ASSIST_PER_MINUTE": "1000",
    })
    if offline:
        os.environ.update({"LLM_PROVIDER": "local", "EMBEDDING_PROVIDER": "local", "OCR_PROVIDER": "none"})
    os.chdir(BACKEND)  # so .env is found
    sys.path.insert(0, str(BACKEND))
    return tmp


def show(label: str, text: str, indent: str = "    ") -> None:
    body = textwrap.fill(" ".join(text.split()), width=100, initial_indent=indent + label, subsequent_indent=indent
                         + " " * len(label))
    print(body)


def describe(reply: dict, res: dict, cases: list) -> None:
    show("AI: ", reply["content"].replace("**", ""))
    for c in reply.get("cards", []):
        if c["kind"] == "refund":
            print(f"      [refund card] {c.get('amount')} {c.get('status')} via {c.get('method')}")
        elif c["kind"] == "voucher":
            print(f"      [voucher card] {c.get('code')} failed condition: {c.get('failed_condition')}")
        elif c["kind"] == "order":
            print(f"      [order card] {c.get('order_id')} {c.get('status')}")
    for c in reply.get("citations", []):
        print(f"      [source] {c['title']} v{c.get('version')} - {c.get('section') or ''}")
    buttons = [a["label"] for a in reply.get("suggested_actions", [])]
    if buttons:
        print(f"      [buttons] {' | '.join(buttons)}")
    conv = res.get("conversation") or {}
    status = conv.get("status")
    if status and status != "AI_ACTIVE":
        print(f"      [conversation] {status}")
    for c in cases:
        print(f"      [case] {c.reference} queue={c.queue} priority={c.priority} status={c.status}")


async def run(only: set[str] | None) -> int:
    import httpx
    from PIL import Image
    from sqlalchemy import select

    import app.agent.tools.definitions  # noqa: F401  (registers the tools)
    import app.models  # noqa: F401
    from app.agent.runtime import processor
    from app.db.base import Base
    from app.db.session import dispose_engine, get_engine, init_engine, session_scope
    from app.llm.factory import get_providers
    from app.main import app
    from app.models import Case, Refund
    from app.seed import sample_data as S
    from app.seed.seed import seed_all

    init_engine()
    async with get_engine().begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    p = get_providers()
    print(f"LLM: {p.llm.name} ({p.llm.model}) | embeddings: {p.embedder.model_id} | OCR: {p.ocr.name}")
    print("Seeding base demo data and the sample pack (knowledge PDFs go through the real ingestion)...")
    await seed_all()
    await S.load_samples()

    tokens: dict[str, str] = {}
    failures = 0
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://scenarios", timeout=180) as client:
        async def call(method: str, email: str, url: str, **kw) -> httpx.Response:
            if email not in tokens:
                r = await client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
                r.raise_for_status()
                tokens[email] = r.json()["access_token"]
            return await client.request(method, url, headers={"Authorization": f"Bearer {tokens[email]}"}, **kw)

        async def say(email: str, cid: str, text: str, action=None, attachments=None) -> dict:
            r = await call("POST", email, "/api/chat/message", json={
                "conversation_id": cid, "client_message_id": uuid.uuid4().hex, "content": text, "action": action,
                "attachment_ids": attachments or [], "wait": True})
            r.raise_for_status()
            return r.json()

        for sc in S.SCENARIOS:
            if only and sc["id"] not in only:
                continue
            email = sc["login"]
            print(f"\n=== {sc['id']}  {email}  -  {sc['feature']}")
            cid = (await call("POST", email, "/api/chat/session", json={"new": True})).json()["conversation"]["id"]
            reply: dict = {}
            try:
                for step in sc["steps"]:
                    action, attachments, text = None, None, step if isinstance(step, str) else ""
                    if isinstance(step, dict) and ("pick" in step or "pick_order" in step or "confirm" in step):
                        def wanted(a: dict) -> bool:
                            if "pick_order" in step:
                                return a["action"].get("order_id") == step["pick_order"]
                            if "confirm" in step:
                                return a["action"]["type"] == "confirm"
                            return a["label"] == step["pick"]

                        button = next(a for a in reply.get("suggested_actions", []) if wanted(a))
                        text, action = button["label"], button["action"]
                    elif isinstance(step, dict) and "photo" in step:
                        buf = io.BytesIO()
                        Image.new("RGB", (64, 64), "orange").save(buf, format="PNG")
                        up = await call("POST", email, "/api/chat/attachments", data={"conversation_id": cid},
                                        files={"file": ("foto.png", buf.getvalue(), "image/png")})
                        up.raise_for_status()
                        text, attachments = step["photo"], [up.json()["id"]]
                    show("Customer: ", text + (" [+ photo]" if attachments else ""))
                    res = await say(email, cid, text, action, attachments)
                    replies = [m for m in res.get("replies", []) if m["role"] == "ai"]
                    if not replies:
                        print("      (no AI reply: the message went to a human agent)")
                        continue
                    reply = replies[-1]
                    async with session_scope() as db:
                        cases = list((await db.execute(select(Case).where(Case.conversation_id == cid))).scalars())
                    describe(reply, res, cases)
            except StopIteration:
                failures += 1
                print("      !! expected button not offered")
            show("Expected: ", sc["expect"])

        if not only:
            print("\n=== CRM  agent vs supervisor: approve the refund waiting in CS-SMP001")
            pending = (await call("GET", "supervisor@cs.local", "/api/crm/refunds/pending")).json()["refunds"]
            refund = next((r for r in pending if r["order_id"] == "ORD-50013"), None)
            if refund is None:
                print("    (already approved)")
            else:
                body = {"tool": "approve_refund", "args": {"refund_id": refund["refund_id"]}}
                url = f"/api/crm/conversations/{refund['conversation_id']}/actions"
                agent = (await call("POST", "agent@cs.local", url, json=body)).json()
                sup = (await call("POST", "supervisor@cs.local", url, json=body)).json()
                async with session_scope() as db:
                    final = await db.get(Refund, refund["refund_id"])
                print(f"    agent@cs.local:      {agent['status']} ({agent.get('error') or ''})")
                print(f"    supervisor@cs.local: {sup['status']} -> refund {final.status if final else '?'}")
            queue = (await call("GET", "supervisor@cs.local", "/api/crm/queue")).json()
            print(f"    CRM queue counts: {queue['counts']}")
    await processor.wait_all()
    await dispose_engine()
    return failures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--offline", action="store_true", help="no LLM: deterministic fallbacks and local embeddings")
    parser.add_argument("--only", help="comma-separated scenario ids, e.g. C01,C05")
    parser.add_argument("--keep", action="store_true", help="keep the temporary database afterwards")
    args = parser.parse_args()
    tmp = configure(args.offline)
    try:
        failures = asyncio.run(run({s.strip() for s in args.only.split(",")} if args.only else None))
    finally:
        if args.keep:
            print(f"\ndatabase kept in {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    raise SystemExit(1 if failures else 0)


if __name__ == "__main__":
    main()
