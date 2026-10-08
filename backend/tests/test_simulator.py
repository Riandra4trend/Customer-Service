"""Demo order simulator (app.domain.simulator) with a fake clock: food and market timelines, speed, catch-up after a
pause, waiting for payment, the manual "advance" control on seeded orders, ``tick`` over the database, the loop and
the worker. The loop itself never starts under pytest (lifespan guard)."""

from __future__ import annotations

import asyncio
import re
from datetime import UTC, datetime, timedelta

import pytest

from app.db.session import session_scope
from app.domain import checkout, commerce, simulator
from app.models import Courier

pytestmark = pytest.mark.usefixtures("db_file")

T0 = datetime(2026, 10, 7, 3, 0, tzinfo=UTC)
S = timedelta(seconds=1)
JAKARTA_DRIVERS = {"CRR-D01", "CRR-D02", "CRR-D03", "CRR-D04", "CRR-D05"}


def food_cart(method="EWALLET"):
    return {"vertical": "FOOD", "payment_method": method, "groups": [{"merchant_id": "MER-24", "items": [
        {"product_id": "PRD-22405", "quantity": 1}, {"product_id": "PRD-22409", "quantity": 1}]}]}


def market_cart(method="EWALLET"):
    return {"vertical": "MARKET", "payment_method": method, "groups": [{"merchant_id": "MER-01", "shipping_option":
                                                                         "CRR-ENX", "items": [
        {"product_id": "PRD-10103", "quantity": 1}]}]}


async def place(db, body, rid, now=T0, customer_id="CUS-1001"):
    customer = await commerce.get_customer(db, customer_id)
    return (await checkout.create_orders(db, customer, body, client_request_id=rid, now=now)).orders[0]


async def test_food_timeline_driver_and_catch_up():
    async with session_scope() as db:
        food = await place(db, food_cart(), "sim-f")
        step = simulator.next_step(food)
        assert step.kind == "accept" and step.to_status == "PROCESSING"
        assert step.due_at == T0 + 13 * S  # payment confirmed 1 s after checkout, accepted 12 s later
        assert not (await simulator.advance_due(db, food, now=T0 + 12 * S)).changed and food.status == "PAID"
        r = await simulator.advance_due(db, food, now=T0 + 13 * S)
        assert r.changed and r.events == ["RESTAURANT_ACCEPTED"] and food.status == "PROCESSING"
        assert (r.from_status, r.to_status) == ("PAID", "PROCESSING")
        r = await simulator.advance_due(db, food, now=T0 + 33 * S)
        assert r.events == ["DRIVER_ASSIGNED"] and food.status == "PROCESSING" and food.courier_id in JAKARTA_DRIVERS
        driver = await db.get(Courier, food.courier_id)
        assert driver.kind == "DRIVER"
        expected = f"Driver {driver.name} ({driver.vehicle} · {driver.plate}) menuju restoran"
        assert food.events[-1].description == expected
        r = await simulator.advance_due(db, food, now=T0 + 500 * S)  # long pause: every missed step at once
        assert r.events == ["PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"] and food.status == "DELIVERED"
        times = {e.event_type: e.occurred_at for e in food.events}
        assert times["PICKED_UP"] == food.shipped_at == T0 + 73 * S  # scheduled times kept on catch-up
        assert times["DELIVERED"] == food.delivered_at == T0 + 163 * S
        assert [e.occurred_at for e in food.events] == sorted(e.occurred_at for e in food.events)
        proof = await commerce.get_delivery_evidence(db, food.id)
        assert proof.photo_available and proof.recipient_confirmed and proof.recipient_name == "Budi"
        assert simulator.next_step(food) is None
        assert not (await simulator.advance_due(db, food, now=T0 + timedelta(days=9))).changed  # never completes


async def test_market_timeline_at_double_speed():
    async with session_scope() as db:
        mo = await place(db, market_cart(), "sim-m")
        r = await simulator.advance_due(db, mo, now=T0 + 11 * S, speed=2)
        assert r.events == ["SELLER_PROCESSING"] and mo.status == "PROCESSING"
        r = await simulator.advance_due(db, mo, now=T0 + 41 * S, speed=2)
        assert r.events == ["SHIPPED"] and mo.status == "SHIPPED" and mo.courier_id == "CRR-ENX"
        assert re.fullmatch(r"ENX\d{10}", mo.tracking_number or "")
        assert mo.events[-1].description == f"Paket diserahkan ke Ekspres Nusantara (YES) — resi {mo.tracking_number}"
        r = await simulator.advance_due(db, mo, now=T0 + (41 + 60) * S, speed=2)
        assert r.events == ["IN_TRANSIT", "IN_TRANSIT"] and "Jakarta" in mo.events[-1].description
        assert (await simulator.advance_due(db, mo, now=T0 + (41 + 89) * S, speed=2)).events == ["OUT_FOR_DELIVERY"]
        r = await simulator.advance_due(db, mo, now=T0 + (41 + 90) * S, speed=2)
        assert r.events == ["DELIVERED"] and mo.status == "DELIVERED"
        assert mo.events[-1].description == "Paket diterima oleh Budi (penerima)"


async def test_cash_meal_starts_at_checkout_and_virtual_account_waits_for_payment():
    async with session_scope() as db:
        cod = await place(db, food_cart("COD"), "sim-cod")
        assert simulator.next_step(cod).due_at == T0 + 12 * S
        va = await place(db, market_cart("BANK_TRANSFER"), "sim-va")
        assert simulator.next_step(va) is None
        assert not (await simulator.advance_due(db, va, now=T0 + timedelta(hours=1))).changed
        await checkout.pay_order(db, va, now=T0 + timedelta(minutes=10))
        assert simulator.next_step(va).due_at == T0 + timedelta(minutes=10, seconds=20)


async def test_seeded_orders_only_move_with_the_manual_control():
    async with session_scope() as db:
        seeded = await commerce.get_order(db, "ORD-10001")
        assert not seeded.simulated and simulator.can_advance(seeded)
        assert not (await simulator.advance_due(db, seeded, now=T0 + timedelta(days=30))).changed
        r = await simulator.advance_now(db, seeded)
        assert (r.from_status, r.to_status, r.events) == ("SHIPPED", "DELIVERED", ["OUT_FOR_DELIVERY", "DELIVERED"])
        assert seeded.delivered_at is not None and not simulator.can_advance(seeded)
        with pytest.raises(commerce.OrderStateError):
            await simulator.advance_now(db, seeded)  # never past DELIVERED
        packing = await commerce.get_order(db, "ORD-10006")
        r = await simulator.advance_now(db, packing)
        assert packing.status == "SHIPPED" and packing.courier_id == "CRR-KLT" and r.events == ["SHIPPED"]
        assert packing.tracking_number.startswith("KLT")
        meal = await commerce.get_order(db, "ORD-11001")
        assert (await simulator.advance_now(db, meal)).events == ["DELIVERED"] and meal.status == "DELIVERED"
        cooking = await commerce.get_order(db, "ORD-11006")
        r = await simulator.advance_now(db, cooking)
        assert cooking.status == "SHIPPED" and r.events == ["PICKED_UP", "OUT_FOR_DELIVERY"]
        assert cooking.courier_id == "CRR-D03"  # the assigned driver is kept
        waiting = await commerce.get_order(db, "ORD-11005")
        assert (await simulator.advance_now(db, waiting)).events == ["RESTAURANT_ACCEPTED"]
        r = await simulator.advance_now(db, waiting)
        assert waiting.status == "SHIPPED" and r.events == ["DRIVER_ASSIGNED", "PICKED_UP", "OUT_FOR_DELIVERY"]
        unpaid = await commerce.get_order(db, "ORD-50033")
        r = await simulator.advance_now(db, unpaid)
        assert unpaid.status == "PAID" and r.events == ["PAYMENT_CONFIRMED"]
        for oid in ("ORD-10012", "ORD-11007"):  # CANCELLED, COMPLETED
            with pytest.raises(commerce.OrderStateError):
                await simulator.advance_now(db, await commerce.get_order(db, oid))


async def test_tick_and_run_forever_move_only_simulated_orders():
    t1 = datetime.now(UTC) - timedelta(minutes=10)
    async with session_scope() as db:
        loop_id = (await place(db, food_cart(), "sim-loop", now=t1)).id
    changed = await simulator.tick(now=t1 + 40 * S)
    async with session_scope() as db:
        moved = await commerce.get_order(db, loop_id)
        assert loop_id in changed and moved.status == "PROCESSING" and moved.courier_id
        assert (await commerce.get_order(db, "ORD-10002")).status == "DELIVERED"
        assert (await commerce.get_order(db, "ORD-11005")).status == "PAID"  # seeded: never by the loop
    stop = asyncio.Event()
    seen: list[list[str]] = []

    async def on_change(ids: list[str]) -> None:
        seen.append(ids)

    task = asyncio.create_task(simulator.run_forever(stop, interval=0.05, on_change=on_change))
    for _ in range(100):
        await asyncio.sleep(0.05)
        if any(loop_id in ids for ids in seen):
            async with session_scope() as db:
                if (await commerce.get_order(db, loop_id)).status == "DELIVERED":
                    break
    stop.set()
    await asyncio.wait_for(task, timeout=5)
    async with session_scope() as db:
        assert (await commerce.get_order(db, loop_id)).status == "DELIVERED"
    assert task.done() and any(loop_id in ids for ids in seen)


async def test_worker_start_stop_and_settings(monkeypatch):
    from app.config import get_settings

    w = simulator.SimulatorWorker(interval=0.05)
    await w.start()
    assert w.running
    await w.stop()
    assert not w.running
    assert simulator.simulation_speed("3") == 3.0 and simulator.simulation_speed(None) >= 0.0
    monkeypatch.setattr(get_settings(), "demo_simulation", False)
    assert simulator.simulation_enabled() is False


def test_the_simulator_never_starts_under_pytest():
    from app.main import app  # noqa: F401  (importing the app must not start background loops)

    assert not simulator.simulator_worker.running
