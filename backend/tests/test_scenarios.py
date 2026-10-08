"""Every scenario of the test playbook (app.seed.sample_data.SCENARIOS: marketplace C01-C43, food F01-F16) through
the real chat API, checked against its machine-readable ``outcome`` (policy decision, refund amount/status/method,
case queue/priority, conversation and order status, voucher condition, citations, handoff offer, no internal leak,
no fraud wording, English for English customers).

Each scenario starts from a fresh copy of the freshly loaded demo data (the time-sensitive seeds behave as right
after a ``--reset``). The harness is the one of scripts/run_sample_scenarios.py, so the script and the suite
always agree.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

from app.models import Case, Conversation, Document, DocumentVersion, Order, Refund
from app.seed import data as D
from app.seed import sample_data as S

from .conftest import SUP, TEMPLATE_INFO, db_rows

_spec = importlib.util.spec_from_file_location(
    "run_sample_scenarios", Path(__file__).resolve().parent.parent / "scripts" / "run_sample_scenarios.py")
runner = sys.modules.setdefault(_spec.name, importlib.util.module_from_spec(_spec))
_spec.loader.exec_module(runner)


@pytest.fixture
def call(api):
    async def _call(method: str, email: str, url: str, **kw):
        return await api.c.request(method, url, headers=await api.h(email), **kw)

    return _call


@pytest.mark.parametrize("sc", S.SCENARIOS, ids=[s["id"] for s in S.SCENARIOS])
async def test_scenario(call, sc):
    transcript: list[str] = []
    run = await runner.play_scenario(call, sc, log=transcript.append)
    problems = await runner.check_outcome(sc, run)
    assert not problems, "\n".join([f"{sc['id']} {sc['feature']}", *problems, *transcript])


def test_playbook_is_well_formed():
    ids = [s["id"] for s in S.SCENARIOS]
    assert len(ids) == len(set(ids)) and {i[0] for i in ids} == {"C", "F"}
    assert sum(i.startswith("F") for i in ids) >= 16 and sum(i.startswith("C") for i in ids) >= 43
    keys = {"decision", "refund", "refund_status", "refund_method", "queue", "priority", "conversation_status",
            "order_status", "voucher_condition", "cites", "cites_version", "contains", "handoff_offered",
            "internal_leak"}
    orders = {o["id"]: o for o in [*D.ORDERS, *S.ORDERS]}
    logins = {u["email"] for u in D.DEMO_USERS} | {c["email"] for c in S.CUSTOMERS}
    for s in S.SCENARIOS:
        assert s["outcome"] and set(s["outcome"]) <= keys, s["id"]
        assert s["login"] in logins and s["steps"] and s["expect"] and s["expect_id"] and s["feature_id"]
        if s.get("order"):
            o = orders[s["order"]]
            assert D.vertical_of(o) == s.get("vertical", "MARKET"), s["id"]
        for step in s["steps"]:
            assert isinstance(step, str) or {"pick", "pick_order", "confirm", "photo", "claim"} & set(step), s["id"]


# ------------------------------------------------------------------------------------------------
# The pack itself
# ------------------------------------------------------------------------------------------------
async def test_sample_pack_loads_once_and_matches_its_specification(api):
    assert TEMPLATE_INFO["sample_loaded"] is True and TEMPLATE_INFO["sample_loaded_again"] is False
    for c in S.CUSTOMERS:
        r = await api.get(SUP, f"/api/crm/customers/{c['id']}")
        assert r.status_code == 200 and r.json()["customer"]["tier"] == c["tier"]
    rows = {o.id: o for o in await db_rows(Order)}
    assert len(rows) == len(D.ORDERS) + len(S.ORDERS)
    for o in [*D.ORDERS, *S.ORDERS]:
        order = rows[o["id"]]
        assert (order.subtotal, order.total) == D.order_totals(o), o["id"]
        assert order.vertical == D.vertical_of(o) and order.status == o["status"], o["id"]
        assert all(i.product_id for i in order.items), o["id"]  # every seeded line is a catalogue product
    for k in S.KNOWLEDGE:
        doc = (await db_rows(Document, Document.slug == k["slug"]))[0]
        v = (await db_rows(DocumentVersion, DocumentVersion.id == doc.published_version_id))[0]
        assert v.processing_status == "READY" and v.lifecycle_status == "PUBLISHED" and v.chunk_count >= 3
        assert doc.audience == k.get("audience", "PUBLIC") and not v.warnings
    pending = (await api.get(SUP, "/api/crm/refunds/pending")).json()["refunds"]
    assert any(p["order_id"] == "ORD-50013" and p["amount"] == 867_000 for p in pending)


async def test_seeded_crm_cases_are_idle_and_never_reprocessed(api):
    from app.agent.runtime import processor

    await processor.recover()
    await processor.wait_all()
    for spec in S.CASES:
        case = (await db_rows(Case, Case.reference == spec["reference"]))[0]
        conv = (await db_rows(Conversation, Conversation.id == case.conversation_id))[0]
        assert conv.status == spec["conversation_status"] and conv.last_seq == len(spec["messages"])
        assert case.queue == spec["queue"] and case.priority == spec["priority"] and case.status == spec["status"]
    q = (await api.get(SUP, "/api/crm/queue", params={"days": 30})).json()
    refs = {i["case"]["reference"] for i in q["items"] if i["case"]}
    assert {c["reference"] for c in S.CASES} <= refs and q["counts"]["sla_breached"] >= 1
    assert len(await db_rows(Refund, Refund.order_id == "ORD-50013")) == 1
