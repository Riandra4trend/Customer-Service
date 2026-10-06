"""Plays every sample scenario through the real API and prints what the AI agent did.

Seeds the base demo data and the sample pack, then runs each customer scenario from
``app.seed.sample_data.SCENARIOS`` in order, followed by the staff scenarios of the test playbook: CRM
(R02-R06: refund approval, PII masking, AI assist, fraud-review block, human takeover) and CMS (K01-K04:
new version with four-eyes approval, prompt-injection PDF, scanned PDF).

By default it uses a throw-away SQLite database and the dev database is never touched. With --dev-db it
resets the dev database from .env instead and leaves everything there, so the CRM queue, CMS, audit log
and Ops dashboard all show real activity when you start the server (stop the server first).

Run: uv run python scripts/run_sample_scenarios.py              # LLM from .env (Gemini when a key is set)
     uv run python scripts/run_sample_scenarios.py --offline    # deterministic fallbacks, no API key needed
     uv run python scripts/run_sample_scenarios.py --only C01,C05
     uv run python scripts/run_sample_scenarios.py --dev-db     # reset the dev database and fill it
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
ADMIN, KM, SUP, AGENT, BUDI = "admin@cs.local", "km@cs.local", "supervisor@cs.local", "agent@cs.local", "budi@example.com"


def configure(offline: bool, dev_db: bool) -> Path | None:
    """Point the app at a temporary database (or the dev one from .env) before anything from ``app`` is imported."""
    os.environ.update({
        "SEED_DEMO_DATA": "false", "AUTO_CREATE_SCHEMA": "true", "RATE_LIMIT_CHAT_PER_MINUTE": "1000",
        "RATE_LIMIT_LOGIN_PER_MINUTE": "1000", "RATE_LIMIT_ASSIST_PER_MINUTE": "1000",
    })
    tmp = None
    if not dev_db:
        tmp = Path(tempfile.mkdtemp(prefix="cs-scenarios-"))
        os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{tmp / 'scenarios.db'}",
                           "STORAGE_DIR": str(tmp / "storage")})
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


def outcome(r) -> str:
    return "ok" if r.status_code == 200 else f"refused ({r.json()['error']['message']})"


async def play_crm(call, conv_ids: dict[str, str]) -> None:
    """CRM scenarios R02-R06 of the playbook (R01, the queue, is printed by ``show_totals``)."""
    from sqlalchemy import select

    from app.db.session import session_scope
    from app.models import Case, Refund

    async def case_conversation(reference: str) -> str:
        async with session_scope() as db:
            return (await db.execute(select(Case.conversation_id).where(Case.reference == reference))).scalar_one()

    print("\n=== R02  agent vs supervisor: approve the refund waiting in CS-SMP001")
    pending = (await call("GET", SUP, "/api/crm/refunds/pending")).json()["refunds"]
    refund = next((r for r in pending if r["order_id"] == "ORD-50013"), None)
    if refund is None:
        print("    (already approved)")
    else:
        body = {"tool": "approve_refund", "args": {"refund_id": refund["refund_id"]}}
        url = f"/api/crm/conversations/{refund['conversation_id']}/actions"
        agent = (await call("POST", AGENT, url, json=body)).json()
        sup = (await call("POST", SUP, url, json=body)).json()
        async with session_scope() as db:
            final = await db.get(Refund, refund["refund_id"])
        print(f"    {AGENT}:      {agent['status']} ({agent.get('error') or ''})")
        print(f"    {SUP}: {sup['status']} -> refund {final.status if final else '?'}")

    print("\n=== R03  customer profile CUS-2005: agent vs supervisor")
    for email in (AGENT, SUP):
        p = (await call("GET", email, "/api/crm/customers/CUS-2005")).json()
        c = p["customer"]
        print(f"    {email:<20} {c['email']}, {c['phone']}; risk panel: {p.get('risk') or 'hidden'}")

    print("\n=== R04  AI assist in CS-SMP001 (agent; nothing is sent to the customer)")
    a = (await call("POST", AGENT, f"/api/crm/conversations/{await case_conversation('CS-SMP001')}/assist")).json()
    show("Suggested reply: ", a["suggested_reply"])
    show("Next step: ", a["next_action"])
    for k in a["knowledge"]:
        print(f"      [source] {k['title']} v{k.get('version')} - {k.get('section') or ''}")

    print("\n=== R05  agent takes over CS-SMP002 (fraud_review) and tries a refund for ORD-50041")
    cid = await case_conversation("CS-SMP002")
    print(f"    takeover: {outcome(await call('POST', AGENT, f'/api/crm/conversations/{cid}/takeover'))}")
    r = (await call("POST", AGENT, f"/api/crm/conversations/{cid}/actions", json={
        "tool": "create_refund_request", "args": {"order_id": "ORD-50041", "reason_code": "WRONG_ITEM",
                                                  "item_names": ["Ayam Geprek Level 5"],
                                                  "idempotency_key": uuid.uuid4().hex}})).json()
    print(f"    create_refund_request: {r['status']} ({r.get('error') or ''})")

    print("\n=== R06  agent takes over Budi's request for a human (C32), replies and resolves the case")
    cid = conv_ids["C32"]
    before = (await call("GET", AGENT, f"/api/crm/conversations/{cid}")).json()["conversation"]["status"]
    print(f"    takeover: {outcome(await call('POST', AGENT, f'/api/crm/conversations/{cid}/takeover'))}")
    await call("POST", AGENT, f"/api/crm/conversations/{cid}/messages",
               json={"content": "Halo Kak Budi, saya Dimas dari tim customer service. Ada yang bisa saya bantu?"})
    snap = (await call("GET", BUDI, f"/api/chat/session/{cid}")).json()
    print(f"    conversation: {before} -> {snap['conversation']['status']}")
    show("Agent (seen by Budi): ", snap["messages"][-1]["content"])
    case_id = (await call("GET", AGENT, f"/api/crm/conversations/{cid}")).json()["case"]["id"]
    r = await call("POST", AGENT, f"/api/crm/cases/{case_id}/resolve",
                   json={"resolution_code": "RESOLVED_INFO_PROVIDED", "note": "Pelanggan hanya ingin bicara dengan agen"})
    print(f"    resolve: {outcome(r)} -> conversation "
          f"{(await call('GET', BUDI, f'/api/chat/session/{cid}')).json()['conversation']['status']}")


async def play_cms(call) -> None:
    """CMS scenarios K01-K04 of the playbook, using the files in sample-data/cms-tests/."""
    from app.llm.factory import get_providers
    from app.services.ingestion_worker import process_pending_jobs

    folder = BACKEND / "sample-data" / "cms-tests"

    async def upload(url: str, filename: str, **form) -> dict:
        path = folder / filename
        r = await call("POST", KM, url, data=form, files={"file": (path.name, path.read_bytes(), "application/pdf")})
        r.raise_for_status()
        await process_pending_jobs()  # the server's ingestion worker is not running here
        return r.json()

    async def document(document_id: str) -> dict:
        return (await call("GET", KM, f"/api/cms/documents/{document_id}")).json()

    async def act(email: str, vid: str, action: str, **body) -> str:
        return outcome(await call("POST", email, f"/api/cms/versions/{vid}/{action}", json=body))

    print("\n=== K01  terms v4.1 as a new version of 'Syarat Layanan'")
    docs = (await call("GET", KM, "/api/cms/documents")).json()["documents"]
    doc_id = next(d["id"] for d in docs if d["slug"] == "terms-of-service")
    out = await upload(f"/api/cms/documents/{doc_id}/versions", "syarat-layanan-v4.1.pdf", version_label="4.1")
    vid = out["version"]["id"]
    print(f"    km submit: {await act(KM, vid, 'submit')}")
    print(f"    km approves own upload: {await act(KM, vid, 'approve')}")
    print(f"    supervisor approve: {await act(SUP, vid, 'approve', note='Sesuai')}, "
          f"km publish: {await act(KM, vid, 'publish')}")
    versions = (await document(doc_id))["versions"]
    print("    versions: " + ", ".join(f"v{v['version_label']} {v['lifecycle_status']}" for v in versions))

    print("\n=== K02  merchant promo guide with a planted prompt injection: upload and publish")
    out = await upload("/api/cms/documents", "uji-injeksi-prompt.pdf", title="Panduan Promo Merchant Mitra",
                       doc_type="GUIDE", category="voucher", audience="PUBLIC")
    vid, doc = out["version"]["id"], await document(out["document_id"])
    chunks = (await call("GET", KM, f"/api/cms/versions/{vid}/chunks", params={"limit": 500})).json()["chunks"]
    flagged = [c["section_path"] or c["heading"] or "?" for c in chunks if c["flagged"]]
    print(f"    warnings: {doc['versions'][0]['warnings']}")
    print(f"    flagged chunks: {len(flagged)} of {len(chunks)} (sections {', '.join(flagged)})")
    if doc["document"]["requires_approval"]:
        print(f"    km submit: {await act(KM, vid, 'submit')}, supervisor approve: {await act(SUP, vid, 'approve')}")
    print(f"    km publish: {await act(KM, vid, 'publish')}")

    print(f"\n=== K03  scanned PDF with no text layer (OCR provider: {get_providers().ocr.name})")
    out = await upload("/api/cms/documents", "scan-jadwal-libur-akhir-tahun.pdf",
                       title="Pengumuman Jadwal Operasional Customer Service Akhir Tahun 2026", doc_type="GUIDE",
                       category="general", audience="PUBLIC")
    v = (await document(out["document_id"]))["versions"][0]
    if v["processing_status"] == "READY":
        print(f"    READY after OCR of {v['ocr_pages']}/{v['page_count']} pages; left as a DRAFT to review and publish")
    else:
        print(f"    {v['processing_status']}: {v['error']}")

    print("\n=== K04  knowledge base now")
    for d in (await call("GET", KM, "/api/cms/documents")).json()["documents"]:
        pub, latest = d["published_version"], d["latest_version"]
        state = (f"v{pub['version_label']} PUBLISHED" if pub else
                 f"v{latest['version_label']} {latest['lifecycle_status']} / {latest['processing_status']}")
        print(f"    {d['title'][:64]:<64} {d['audience']:<8} {state}")


async def show_totals(call) -> None:
    """R01 (the CRM queue) and what the Ops dashboard and audit log hold after the run."""
    print("\n=== R01 + Ops  CRM queue, Ops dashboard (last 24 h) and audit log")
    print(f"    CRM queue counts: {(await call('GET', SUP, '/api/crm/queue')).json()['counts']}")
    m = (await call("GET", ADMIN, "/api/ops/metrics")).json()
    print(f"    AI turns {m['ai']['turns']}, conversations escalated {m['conversations']['human_escalated']}, "
          f"refunds {m['refunds']['completed']} completed / {m['refunds']['pending_approval']} pending, "
          f"tool calls {sum(t['calls'] for t in m['tools']['by_tool'])} ({m['tools']['denied_calls']} denied), "
          f"RAG queries {m['rag']['queries']}")
    audit = (await call("GET", ADMIN, "/api/ops/audit", params={"limit": 500})).json()["entries"]
    print(f"    audit log entries: {len(audit)}")


async def run(only: set[str] | None, offline: bool, dev_db: bool) -> int:
    import httpx
    from PIL import Image
    from sqlalchemy import select

    import app.agent.tools.definitions  # noqa: F401  (registers the tools)
    import app.models  # noqa: F401
    from app.agent.runtime import processor
    from app.config import get_settings
    from app.db.base import Base
    from app.db.session import dispose_engine, get_engine, init_engine, session_scope
    from app.llm.factory import get_providers
    from app.main import app
    from app.models import Case
    from app.seed import sample_data as S
    from app.seed.seed import seed_all

    settings = get_settings()
    if dev_db:
        if settings.app_env == "production":
            raise SystemExit("refusing to reset a production database")
        where = settings.database_url.split("///", 1)[-1] if settings.is_sqlite else "PostgreSQL from DATABASE_URL"
        print(f"Resetting the dev database: {where}")
    init_engine()
    async with get_engine().begin() as conn:
        if dev_db:  # the scenarios expect freshly loaded data
            await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    p = get_providers()
    print(f"LLM: {p.llm.name} ({p.llm.model}) | embeddings: {p.embedder.model_id} | OCR: {p.ocr.name}")
    print("Seeding base demo data and the sample pack (knowledge PDFs go through the real ingestion)...")
    await seed_all()
    await S.load_samples()

    tokens: dict[str, str] = {}
    conv_ids: dict[str, str] = {}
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
            conv_ids[sc["id"]] = cid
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
            await play_crm(call, conv_ids)
            await play_cms(call)
            await show_totals(call)
    await processor.wait_all()
    await dispose_engine()
    if dev_db:
        print("\nDone: the dev database holds all of this. Start the API with: uv run uvicorn app.main:app --reload")
        if offline and settings.gemini_api_key:
            print("Note: --offline embedded the knowledge with local vectors. If the server uses Gemini embeddings "
                  "(GEMINI_API_KEY in .env), re-index once as km@cs.local: POST /api/cms/reindex-all")
    return failures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--offline", action="store_true", help="no LLM: deterministic fallbacks and local embeddings")
    parser.add_argument("--only", help="comma-separated scenario ids, e.g. C01,C05")
    parser.add_argument("--keep", action="store_true", help="keep the temporary database afterwards")
    parser.add_argument("--dev-db", action="store_true",
                        help="reset the dev database from .env and leave the results there (stop the server first)")
    args = parser.parse_args()
    tmp = configure(args.offline, args.dev_db)
    try:
        failures = asyncio.run(run({s.strip() for s in args.only.split(",")} if args.only else None, args.offline,
                                   args.dev_db))
    finally:
        if tmp is not None and args.keep:
            print(f"\ndatabase kept in {tmp}")
        elif tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
    raise SystemExit(1 if failures else 0)


if __name__ == "__main__":
    main()
