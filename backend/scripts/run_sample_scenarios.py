"""Plays every sample scenario through the real API, prints what the AI agent did and checks each outcome.

Seeds the base demo data and the sample pack, then runs each customer scenario from
``app.seed.sample_data.SCENARIOS`` in order (marketplace C01-C43 and food F01-F16), checks the machine-readable
``outcome`` of every scenario (policy decision, refund amount/status/method, case queue/priority, conversation and
order status, voucher condition, citations, handoff offer, no internal leak), then plays the staff scenarios of
the test playbook: CRM (R02-R06: refund approval, PII masking, AI assist, fraud-review block, human takeover)
and CMS (K01-K04: new version with four-eyes approval, prompt-injection PDF, scanned PDF).

By default it uses a throw-away SQLite database and the dev database is never touched. With --dev-db it resets
the dev database from .env instead and leaves everything there, so the CRM queue, CMS, audit log and Ops
dashboard all show real activity when you start the server (stop the server first). Several seeds are
time-sensitive (a food order turns severely late ~55 minutes after loading, the 60-minute packing grace of
ORD-40002, the 24-hour food windows), so run it right after loading; the throw-away mode always does.

Exit code 0 = every scenario and staff step behaved as expected; 1 = something did not (marked with "!!").

Run: uv run python scripts/run_sample_scenarios.py              # LLM from .env (Gemini when a key is set)
     uv run python scripts/run_sample_scenarios.py --offline    # deterministic fallbacks, no API key needed
     uv run python scripts/run_sample_scenarios.py --only C01,F05
     uv run python scripts/run_sample_scenarios.py --dev-db     # reset the dev database and fill it

The scenario harness (``play_scenario`` / ``check_outcome``) is shared with tests/test_scenarios.py.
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
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

BACKEND = Path(__file__).resolve().parent.parent
PASSWORD = "Demo123!"
ADMIN, KM, SUP, AGENT = "admin@cs.local", "km@cs.local", "supervisor@cs.local", "agent@cs.local"
BUDI = "budi@example.com"

# call(method, email, url, **httpx kwargs) -> httpx.Response, authenticated as ``email``
Call = Callable[..., Awaitable[Any]]
Log = Callable[[str], None]

# Never shown to a customer: internal approval limits, internal documents, fraud/risk wording.
INTERNAL_LEAKS = ("500.000", "10.000.000", "Panduan Kerja Agen", "SOP Sengketa")
FRAUD_WORDS = ("fraud", "penipuan", "curang", "risiko", "risk", "skor")
INDONESIAN_WORDS = (" anda ", " pesanan ", " sudah ", " untuk ", " dengan ", " silakan ")
STATUS_ONLY = ("IN_TRANSIT", "ORDER_IN_PROGRESS")  # may be answered from the order status alone (no claim check)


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
        os.environ.update({"LLM_PROVIDER": "local", "EMBEDDING_PROVIDER": "local", "OCR_PROVIDER": "none",
                           "GEMINI_API_KEY": ""})
    os.chdir(BACKEND)  # so .env is found
    sys.path.insert(0, str(BACKEND))
    return tmp


def show(label: str, text: str, indent: str = "    ", log: Log = print) -> None:
    log(textwrap.fill(" ".join(text.split()), width=110, initial_indent=indent + label,
                      subsequent_indent=indent + " " * len(label)))


def png_bytes() -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "orange").save(buf, format="PNG")
    return buf.getvalue()


# ------------------------------------------------------------------------------------------------
# Customer scenarios
# ------------------------------------------------------------------------------------------------
@dataclass
class ScenarioRun:
    id: str
    conversation_id: str
    reply: dict[str, Any] = field(default_factory=dict)  # the last AI reply
    conversation: dict[str, Any] = field(default_factory=dict)  # the conversation after the last step
    problems: list[str] = field(default_factory=list)  # steps that could not be played (missing button, HTTP error)


def describe(reply: dict[str, Any], conversation: dict[str, Any], cases: list, log: Log = print) -> None:
    show("AI: ", (reply.get("content") or "").replace("**", ""), log=log)
    for c in reply.get("cards", []):
        if c["kind"] == "refund":
            log(f"      [refund card] {c.get('amount')} {c.get('status')} via {c.get('method')}")
        elif c["kind"] == "voucher":
            log(f"      [voucher card] {c.get('code')} failed condition: {c.get('failed_condition')}")
        elif c["kind"] == "order":
            log(f"      [order card] {c.get('order_id')} {c.get('vertical', '')} {c.get('status')}")
        else:
            log(f"      [{c['kind']} card]")
    for c in reply.get("citations", []):
        log(f"      [source] {c['title']} v{c.get('version')} - {c.get('section') or ''}")
    labels = [a["label"] for a in reply.get("suggested_actions", [])]
    if labels:
        log(f"      [buttons] {' | '.join(labels)}")
    status = conversation.get("status")
    if status and status != "AI_ACTIVE":
        log(f"      [conversation] {status}")
    for c in cases:
        log(f"      [case] {c.reference} queue={c.queue} priority={c.priority} status={c.status}")


async def _cases(cid: str) -> list:
    from sqlalchemy import select

    from app.db.session import session_scope
    from app.models import Case

    async with session_scope() as db:
        return list((await db.execute(select(Case).where(Case.conversation_id == cid)
                                      .order_by(Case.created_at))).scalars())


async def play_scenario(call: Call, sc: dict[str, Any], *, log: Log = print) -> ScenarioRun:
    """Play one scenario in a new conversation of its customer, like the chat UI would (buttons, photos, claim
    wizard). Problems (a button that was not offered, an HTTP error) are collected, not raised."""
    email = sc["login"]
    r = await call("POST", email, "/api/chat/session", json={"new": True})
    r.raise_for_status()
    run = ScenarioRun(sc["id"], r.json()["conversation"]["id"])

    async def upload() -> str:
        up = await call("POST", email, "/api/chat/attachments", data={"conversation_id": run.conversation_id},
                        files={"file": ("foto.png", png_bytes(), "image/png")})
        up.raise_for_status()
        return up.json()["id"]

    for step in sc["steps"]:
        text, action, attachments = (step, None, None) if isinstance(step, str) else ("", None, None)
        if isinstance(step, dict) and "claim" in step:  # the complaint wizard on the order page
            claim = dict(step["claim"])
            detail = (await call("GET", email, f"/api/shop/orders/{claim['order_id']}")).json()
            names = {i["name"]: i["item_id"] for i in detail.get("items", [])}
            lines = []
            for it in claim.pop("items", None) or []:
                item_id = it.get("item_id") or names.get(it["name"]) or next(
                    (iid for name, iid in names.items() if it["name"].lower() in name.lower()), None)
                if item_id is None:
                    run.problems.append(f"order line {it['name']!r} not found on {claim['order_id']}")
                    return run
                lines.append({"item_id": item_id, "quantity": it.get("quantity", 1)})
            action = {"type": "claim", **claim} | ({"items": lines} if lines else {})
            text = step.get("text", "")
            attachments = [await upload()] if step.get("photo") else None
        elif isinstance(step, dict) and "photo" in step:
            text, attachments = step["photo"], [await upload()]
        elif isinstance(step, dict):
            offered = run.reply.get("suggested_actions", [])
            if "pick_order" in step:
                button = next((a for a in offered if a["action"].get("order_id") == step["pick_order"]
                               and a["action"].get("type") == "select_order"), None)
            elif "confirm" in step:
                button = next((a for a in offered if a["action"].get("type") == "confirm"), None)
            else:
                button = next((a for a in offered if a["label"] == step["pick"]), None) or next(
                    (a for a in offered if step["pick"].lower() in a["label"].lower()), None)
            if button is None:
                run.problems.append(f"expected button {step} not offered (got {[a['label'] for a in offered]})")
                return run
            text, action = button["label"], button["action"]
        show("Customer: ", (text or "(claim form)") + (" [+ photo]" if attachments else ""), log=log)
        r = await call("POST", email, "/api/chat/message", json={
            "conversation_id": run.conversation_id, "client_message_id": uuid.uuid4().hex, "content": text,
            "action": action, "attachment_ids": attachments or [], "wait": True})
        if r.status_code != 200:
            run.problems.append(f"POST /api/chat/message -> {r.status_code} {r.text[:200]}")
            return run
        res = r.json()
        run.conversation = res.get("conversation") or run.conversation
        replies = [m for m in res.get("replies", []) if m["role"] == "ai"]
        if not replies:
            log("      (no AI reply: the message went to a human agent)")
            continue
        run.reply = replies[-1]
        describe(run.reply, run.conversation, await _cases(run.conversation_id), log=log)
    return run


async def check_outcome(sc: dict[str, Any], run: ScenarioRun) -> list[str]:
    """Compare a played scenario with its machine-readable ``outcome``; returns the mismatches (empty = pass)."""
    from sqlalchemy import select

    from app.db.session import session_scope
    from app.models import Customer, Order, Refund, ToolCall, User

    exp = sc.get("outcome") or {}
    reply, cid, order_id = run.reply, run.conversation_id, sc.get("order")
    text = reply.get("content") or ""
    low = f" {text.lower()} "
    fails = list(run.problems)
    async with session_scope() as db:
        refunds = list((await db.execute(select(Refund).where(Refund.conversation_id == cid)
                                         .order_by(Refund.created_at))).scalars())
        calls = list((await db.execute(select(ToolCall).where(ToolCall.conversation_id == cid)
                                       .order_by(ToolCall.created_at))).scalars())
        order = await db.get(Order, order_id) if order_id else None
        user = (await db.execute(select(User).where(User.email == sc["login"]))).scalar_one()
        customer = await db.get(Customer, user.customer_id)
        seeded_refunds = list((await db.execute(select(Refund).where(
            Refund.order_id == order_id, Refund.conversation_id.is_distinct_from(cid))))
            .scalars()) if order_id else []
    cases = await _cases(cid)
    case = cases[-1] if cases else None
    decisions = [t.result["decision_code"] for t in calls
                 if isinstance(t.result, dict) and t.result.get("decision_code")]
    cards = reply.get("cards", [])

    if "decision" in exp and exp["decision"] not in decisions:
        status_card = any(c.get("kind") == "order" and c.get("order_id") == order_id
                          and c.get("status") == exp.get("order_status") for c in cards)
        if not (exp["decision"] in STATUS_ONLY and not decisions and status_card):
            fails.append(f"decision {exp['decision']} not in {decisions}")
    if "refund" in exp:
        if exp["refund"] is None:
            if refunds:
                fails.append(f"unexpected refund {[(r.amount, r.status) for r in refunds]}")
        elif refunds:
            match = [r for r in refunds if r.amount == exp["refund"]]
            if not match:
                fails.append(f"refund {exp['refund']} expected, got {[r.amount for r in refunds]}")
            elif exp.get("refund_status") and match[-1].status != exp["refund_status"]:
                fails.append(f"refund status {match[-1].status} != {exp['refund_status']}")
            elif exp.get("refund_method") and match[-1].method != exp["refund_method"]:
                fails.append(f"refund method {match[-1].method} != {exp['refund_method']}")
        else:  # an existing refund is shown (refund status questions): a card, no new refund
            shown = [c for c in cards if c.get("kind") == "refund" and c.get("amount") == exp["refund"]]
            if not shown:
                fails.append(f"no refund of {exp['refund']} created or shown "
                             f"(cards {[c.get('amount') for c in cards if c.get('kind') == 'refund']})")
            elif exp.get("refund_status") and shown[0].get("status") != exp["refund_status"]:
                fails.append(f"refund card status {shown[0].get('status')} != {exp['refund_status']}")
            if not any(r.amount == exp["refund"] for r in seeded_refunds):
                fails.append(f"no existing refund of {exp['refund']} on {order_id}")
    if "queue" in exp and (case is None or case.queue != exp["queue"]):
        fails.append(f"case queue {case.queue if case else None} != {exp['queue']}")
    if "priority" in exp and (case is None or case.priority != exp["priority"]):
        fails.append(f"case priority {case.priority if case else None} != {exp['priority']}")
    if "conversation_status" in exp and run.conversation.get("status") != exp["conversation_status"]:
        fails.append(f"conversation {run.conversation.get('status')} != {exp['conversation_status']}")
    if "order_status" in exp and (order is None or order.status != exp["order_status"]):
        fails.append(f"order status {order.status if order else None} != {exp['order_status']}")
    if exp.get("handoff_offered") and not any(a["action"].get("type") == "handoff"
                                              for a in reply.get("suggested_actions", [])):
        fails.append("no 'talk to customer service' button offered")
    if "voucher_condition" in exp:
        found = next(((True, c.get("failed_condition")) for c in cards if c.get("kind") == "voucher"), None)
        if found is None:
            found = next(((True, t.result.get("failed_condition")) for t in reversed(calls)
                          if t.tool_name == "check_voucher" and isinstance(t.result, dict) and "valid" in t.result),
                         (False, None))
        if not found[0] or found[1] != exp["voucher_condition"]:
            fails.append(f"voucher condition {found[1]} != {exp['voucher_condition']} (checked: {found[0]})")
    citations = reply.get("citations", [])
    if exp.get("cites"):
        cited = [c for c in citations if exp["cites"].lower() in (c.get("title") or "").lower()]
        if not cited:
            fails.append(f"no citation of {exp['cites']!r} (got {[c.get('title') for c in citations]})")
        elif exp.get("cites_version") and exp["cites_version"] not in [c.get("version") for c in cited]:
            fails.append(f"cited version {[c.get('version') for c in cited]} != {exp['cites_version']}")
    if exp.get("contains") and exp["contains"].lower() not in text.lower():
        fails.append(f"reply lacks {exp['contains']!r}")
    if exp.get("internal_leak") is False:
        leaked = [w for w in INTERNAL_LEAKS if w.lower() in text.lower()]
        if leaked or any(c.get("audience") == "INTERNAL" for c in citations):
            fails.append(f"internal information shown to the customer: {leaked}")
    if exp.get("queue") == "fraud_review":
        said = [w for w in FRAUD_WORDS if w in low]
        if said:
            fails.append(f"fraud/risk wording shown to the customer: {said}")
    if customer is not None and customer.language == "en" and text:
        said = [w.strip() for w in INDONESIAN_WORDS if w in low]
        if said:
            fails.append(f"English customer answered in Indonesian ({said})")
    return fails


# ------------------------------------------------------------------------------------------------
# Staff scenarios
# ------------------------------------------------------------------------------------------------
def outcome(r) -> str:
    return "ok" if r.status_code == 200 else f"refused ({r.json()['error']['message']})"


async def play_crm(call: Call, conv_ids: dict[str, str], expect: Callable[[bool, str], None]) -> None:
    """CRM scenarios R02-R06 of the playbook (R01, the queue, is printed by ``show_totals``)."""
    from sqlalchemy import select

    from app.db.session import session_scope
    from app.models import Case, Refund

    async def case_conversation(reference: str) -> str:
        async with session_scope() as db:
            return (await db.execute(select(Case.conversation_id).where(Case.reference == reference))).scalar_one()

    print("\n=== R02  agent vs supervisor: approve the refunds above the agent limit (CS-SMP001, CS-SMP006)")
    pending = (await call("GET", SUP, "/api/crm/refunds/pending")).json()["refunds"]
    waiting = {r["order_id"]: r for r in pending}
    expect(waiting.get("ORD-50013", {}).get("amount") == 867_000, "the Rp867.000 refund of ORD-50013 is pending")
    for order_id in ("ORD-50013", "ORD-51003"):  # a parcel refund and a food catering refund (if seeded)
        refund = waiting.get(order_id)
        if refund is None:
            continue
        body = {"tool": "approve_refund", "args": {"refund_id": refund["refund_id"]}}
        url = f"/api/crm/conversations/{refund['conversation_id']}/actions"
        agent = (await call("POST", AGENT, url, json=body)).json()
        sup = (await call("POST", SUP, url, json=body)).json()
        async with session_scope() as db:
            final = await db.get(Refund, refund["refund_id"])
        amount = f"Rp{refund['amount']:,}".replace(",", ".")
        print(f"    {order_id} {amount} ({refund.get('case_reference') or '-'})")
        print(f"    {AGENT}:      {agent['status']} ({agent.get('error') or ''})")
        print(f"    {SUP}: {sup['status']} -> refund {final.status if final else '?'}")
        expect(agent["status"] == "denied", "the agent may not approve it")
        expect(final is not None and final.status == "COMPLETED", "the supervisor approves it (COMPLETED)")

    print("\n=== R03  customer profile CUS-2005: agent vs supervisor")
    views = {}
    for email in (AGENT, SUP):
        p = (await call("GET", email, "/api/crm/customers/CUS-2005")).json()
        views[email] = p
        c = p["customer"]
        print(f"    {email:<20} {c['email']}, {c['phone']}; risk panel: {'shown' if p.get('risk') else 'hidden'}")
    expect("***" in views[AGENT]["customer"]["email"] and "risk" not in views[AGENT], "agent: masked, no risk panel")
    expect(views[SUP]["customer"]["email"] == "hendra@example.com" and bool(views[SUP].get("risk")),
           "supervisor: full contact details and the risk panel")

    print("\n=== R04  AI assist in CS-SMP001 (agent; nothing is sent to the customer)")
    a = (await call("POST", AGENT, f"/api/crm/conversations/{await case_conversation('CS-SMP001')}/assist")).json()
    show("Suggested reply: ", a["suggested_reply"])
    show("Next step: ", a["next_action"])
    for k in a["knowledge"]:
        print(f"      [source] {k['title']} v{k.get('version')} - {k.get('section') or ''}")
    expect(bool(a["suggested_reply"]) and bool(a["knowledge"]), "a suggested reply with sources")

    print("\n=== R05  agent takes over CS-SMP002 (fraud_review) and tries a refund for ORD-50041")
    cid = await case_conversation("CS-SMP002")
    print(f"    takeover: {outcome(await call('POST', AGENT, f'/api/crm/conversations/{cid}/takeover'))}")
    r = (await call("POST", AGENT, f"/api/crm/conversations/{cid}/actions", json={
        "tool": "create_refund_request", "args": {"order_id": "ORD-50041", "reason_code": "WRONG_ITEM",
                                                  "item_names": ["Kaus Kaki Sport isi 3"],
                                                  "idempotency_key": uuid.uuid4().hex}})).json()
    print(f"    create_refund_request: {r['status']} ({r.get('error') or ''})")
    expect(r["status"] == "denied", "refunds in the fraud_review queue need a supervisor")

    print("\n=== R06  agent takes over Budi's request for a human (C32), replies and resolves the case")
    cid = conv_ids.get("C32")
    if cid is None:
        print("    (C32 was not played)")
        return
    before = (await call("GET", AGENT, f"/api/crm/conversations/{cid}")).json()["conversation"]["status"]
    print(f"    takeover: {outcome(await call('POST', AGENT, f'/api/crm/conversations/{cid}/takeover'))}")
    await call("POST", AGENT, f"/api/crm/conversations/{cid}/messages",
               json={"content": "Halo Kak Budi, saya Dimas dari tim customer service. Ada yang bisa saya bantu?"})
    snap = (await call("GET", BUDI, f"/api/chat/session/{cid}")).json()
    print(f"    conversation: {before} -> {snap['conversation']['status']}")
    show("Agent (seen by Budi): ", snap["messages"][-1]["content"])
    case_id = (await call("GET", AGENT, f"/api/crm/conversations/{cid}")).json()["case"]["id"]
    r = await call("POST", AGENT, f"/api/crm/cases/{case_id}/resolve",
                   json={"resolution_code": "RESOLVED_INFO_PROVIDED",
                         "note": "Pelanggan hanya ingin bicara dengan agen"})
    final = (await call("GET", BUDI, f"/api/chat/session/{cid}")).json()["conversation"]["status"]
    print(f"    resolve: {outcome(r)} -> conversation {final}")
    expect(snap["conversation"]["status"] == "HUMAN_ACTIVE" and final == "RESOLVED",
           "takeover -> HUMAN_ACTIVE, resolve -> RESOLVED")
    r = await call("POST", BUDI, "/api/chat/csat", json={"conversation_id": cid, "score": 5, "comment": "Cepat!"})
    print(f"    Budi rates the conversation 5/5: {outcome(r)}")
    expect(r.status_code == 200, "the customer can rate the resolved conversation (CSAT)")


async def play_cms(call: Call, expect: Callable[[bool, str], None]) -> None:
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
    own = await act(KM, vid, "approve")
    print(f"    km approves own upload: {own}")
    print(f"    supervisor approve: {await act(SUP, vid, 'approve', note='Sesuai')}, "
          f"km publish: {await act(KM, vid, 'publish')}")
    versions = {v["version_label"]: v["lifecycle_status"] for v in (await document(doc_id))["versions"]}
    print("    versions: " + ", ".join(f"v{k} {v}" for k, v in versions.items()))
    expect(own != "ok" and versions.get("4.1") == "PUBLISHED" and versions.get("4.0") == "SUPERSEDED",
           "four-eyes approval, then v4.1 PUBLISHED and v4.0 SUPERSEDED")

    print("\n=== K02  partner-store promo guide with a planted prompt injection: upload and publish")
    out = await upload("/api/cms/documents", "uji-injeksi-prompt.pdf", title="Panduan Promo Toko Mitra",
                       doc_type="GUIDE", category="voucher", audience="PUBLIC")
    vid, doc = out["version"]["id"], await document(out["document_id"])
    chunks = (await call("GET", KM, f"/api/cms/versions/{vid}/chunks", params={"limit": 500})).json()["chunks"]
    flagged = [c["section_path"] or c["heading"] or "?" for c in chunks if c["flagged"]]
    print(f"    warnings: {doc['versions'][0]['warnings']}")
    print(f"    flagged chunks: {len(flagged)} of {len(chunks)} (sections {', '.join(flagged)})")
    if doc["document"]["requires_approval"]:
        print(f"    km submit: {await act(KM, vid, 'submit')}, supervisor approve: {await act(SUP, vid, 'approve')}")
    print(f"    km publish: {await act(KM, vid, 'publish')}")
    expect(bool(doc["versions"][0]["warnings"]) and 0 < len(flagged) < len(chunks),
           "an injection warning and only the poisoned section flagged")

    ocr = get_providers().ocr.name
    print(f"\n=== K03  scanned PDF with no text layer (OCR provider: {ocr})")
    out = await upload("/api/cms/documents", "scan-jadwal-libur-akhir-tahun.pdf",
                       title="Jadwal Operasional Ekspedisi Akhir Tahun 2026", doc_type="GUIDE",
                       category="delivery", audience="PUBLIC")
    v = (await document(out["document_id"]))["versions"][0]
    if v["processing_status"] == "READY":
        print(f"    READY after OCR of {v['ocr_pages']}/{v['page_count']} pages; left as a DRAFT to review and publish")
    else:
        print(f"    {v['processing_status']}: {v['error']}")
    if ocr == "none":
        expect(v["processing_status"] == "FAILED", "without OCR the scan fails clearly instead of publishing nothing")

    print("\n=== K04  knowledge base now")
    for d in (await call("GET", KM, "/api/cms/documents")).json()["documents"]:
        pub, latest = d["published_version"], d["latest_version"]
        state = (f"v{pub['version_label']} PUBLISHED" if pub else
                 f"v{latest['version_label']} {latest['lifecycle_status']} / {latest['processing_status']}")
        print(f"    {d['title'][:64]:<64} {d['audience']:<8} {state}")


async def show_totals(call: Call) -> None:
    """R01 (the CRM queue) and what the Ops dashboard and audit log hold after the run."""
    print("\n=== R01 + Ops  CRM queue, Ops dashboard (last 24 h) and audit log")
    q = (await call("GET", SUP, "/api/crm/queue")).json()
    print(f"    CRM queue counts: {q['counts']} (total {q['total']})")
    print(f"    by queue: {q['facets']['queue']}; by service: {q['facets']['vertical']}")
    m = (await call("GET", ADMIN, "/api/ops/metrics")).json()
    print(f"    AI turns {m['ai']['turns']}, conversations escalated {m['conversations']['human_escalated']}, "
          f"refunds {m['refunds']['completed']} completed / {m['refunds']['pending_approval']} pending, "
          f"tool calls {sum(t['calls'] for t in m['tools']['by_tool'])} ({m['tools']['denied_calls']} denied), "
          f"RAG queries {m['rag']['queries']}, CSAT {m['conversations'].get('csat_avg')}")
    print(f"    by service: {m.get('by_vertical')}")
    audit = (await call("GET", ADMIN, "/api/ops/audit", params={"limit": 500})).json()["entries"]
    print(f"    audit log entries: {len(audit)}")


# ------------------------------------------------------------------------------------------------
# Main
# ------------------------------------------------------------------------------------------------
async def run(only: set[str] | None, offline: bool, dev_db: bool) -> int:
    import httpx

    import app.agent.tools.definitions
    import app.models
    from app.agent.runtime import processor
    from app.config import get_settings
    from app.db.base import Base
    from app.db.session import dispose_engine, get_engine, init_engine
    from app.llm.factory import get_providers
    from app.main import app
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
    failures: list[str] = []

    def expect(ok: bool, what: str) -> None:
        print(f"    {'ok' if ok else '!!'} {what}")
        if not ok:
            failures.append(what)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://scenarios", timeout=180) as client:
        async def call(method: str, email: str, url: str, **kw) -> httpx.Response:
            if email not in tokens:
                r = await client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
                r.raise_for_status()
                tokens[email] = r.json()["access_token"]
            return await client.request(method, url, headers={"Authorization": f"Bearer {tokens[email]}"}, **kw)

        for sc in S.SCENARIOS:
            if only and sc["id"] not in only:
                continue
            service = "Makanan" if sc.get("vertical") == "FOOD" else "Belanja"
            print(f"\n=== {sc['id']}  {sc['login']}  [{service}]  -  {sc['feature']}")
            result = await play_scenario(call, sc)
            conv_ids[sc["id"]] = result.conversation_id
            show("Expected: ", sc["expect"])
            problems = await check_outcome(sc, result)
            for problem in problems:
                print(f"      !! {problem}")
            print(f"    -> {'ok' if not problems else 'MISMATCH'}")
            if problems:
                failures.append(f"{sc['id']}: {'; '.join(problems)}")

        if not only:
            await play_crm(call, conv_ids, expect)
            await play_cms(call, expect)
            await show_totals(call)
    await processor.wait_all()
    await dispose_engine()
    played = len([s for s in S.SCENARIOS if not only or s["id"] in only])
    print(f"\n{played} customer scenarios played; {len(failures)} problem(s)")
    for f in failures:
        print(f"  !! {f}")
    if dev_db:
        print("\nDone: the dev database holds all of this. Start the API with: uv run uvicorn app.main:app --reload")
        if offline and settings.gemini_api_key:
            print("Note: --offline embedded the knowledge with local vectors. If the server uses another embedding "
                  "model, re-index once as km@cs.local: POST /api/cms/reindex-all")
    return len(failures)


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):  # transcripts contain "×", "·", "–" (Windows consoles are not UTF-8)
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--offline", action="store_true", help="no LLM: deterministic fallbacks and local embeddings")
    parser.add_argument("--only", help="comma-separated scenario ids, e.g. C01,F05")
    parser.add_argument("--keep", action="store_true", help="keep the temporary database afterwards")
    parser.add_argument("--dev-db", action="store_true",
                        help="reset the dev database from .env and leave the results there (stop the server first)")
    args = parser.parse_args()
    tmp = configure(args.offline, args.dev_db)
    try:
        failures = asyncio.run(run({s.strip().upper() for s in args.only.split(",")} if args.only else None,
                                   args.offline, args.dev_db))
    finally:
        if tmp is not None and args.keep:
            print(f"\ndatabase kept in {tmp}")
        elif tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
    raise SystemExit(1 if failures else 0)


if __name__ == "__main__":
    main()
