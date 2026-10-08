"""Demo order simulator: moves orders placed through checkout along their lifecycle, like a live super app.

Timeline at speed 1.0 (``DEMO_SIMULATION_SPEED`` divides every delay; durations count from the previous step):

* FOOD:   PAID →12 s→ PROCESSING [RESTAURANT_ACCEPTED] →+20 s DRIVER_ASSIGNED (a DRIVER courier near the
  restaurant) →60 s after acceptance→ SHIPPED [PICKED_UP, OUT_FOR_DELIVERY] →90 s→ DELIVERED [proof: photo,
  recipient confirmed].
* MARKET: PAID →20 s→ PROCESSING [SELLER_PROCESSING] →60 s→ SHIPPED [logistics courier + tracking number]
  → IN_TRANSIT at +60 s and +120 s → OUT_FOR_DELIVERY at +150 s →180 s after shipping→ DELIVERED [proof].

AWAITING_PAYMENT waits for the buyer's payment; DELIVERED never auto-completes (the complaint window stays
open for the demo). Only ``Order.simulated`` orders (created by checkout) move on their own; seeded orders keep
their story. Late steps are caught up with their scheduled times, so the timeline stays coherent after a pause.

* ``next_step(order, speed)`` — pure: the next transition and when it is due.
* ``advance_due(db, order, now, speed)`` — applies every due step of one order (the loop's unit of work).
* ``advance_now(db, order)`` — the manual demo control: moves ANY non-terminal order (seeded ones too) to its
  next status immediately, never past DELIVERED (AWAITING_PAYMENT is paid like ``checkout.pay_order``).
* ``tick(now, speed)`` / ``run_forever(stop, interval)`` / ``simulator_worker`` — the background loop the app
  lifespan starts; it honours the ``demo_simulation`` / ``demo_simulation_speed`` settings. Importing this module
  starts nothing.

Status changes are guarded (``UPDATE … WHERE status = <what was read>``), so a concurrent cancellation or
payment always wins over the simulator.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.domain import commerce
from app.models import (
    Courier,
    CourierKind,
    Customer,
    DeliveryEvidence,
    Merchant,
    Order,
    OrderEventType,
    OrderStatus,
    Vertical,
)

log = logging.getLogger(__name__)

# Delays in seconds at speed 1.0
FOOD_ACCEPT_AFTER = 12  # after payment (COD: after checkout)
FOOD_DRIVER_AFTER = 20  # after the restaurant accepted
FOOD_PICKUP_AFTER = 60  # after the restaurant accepted
FOOD_DELIVER_AFTER = 90  # after the pick-up
MARKET_PACK_AFTER = 20  # after payment
MARKET_SHIP_AFTER = 60  # after packing started
MARKET_TRANSIT_AFTER = (60, 120)  # hub scans after shipping
MARKET_OUT_AFTER = 150  # after shipping
MARKET_DELIVER_AFTER = 180  # after shipping

ACTIVE_STATUSES = (OrderStatus.PAID, OrderStatus.PROCESSING, OrderStatus.SHIPPED)  # moved by the loop
ADVANCEABLE_STATUSES = (OrderStatus.AWAITING_PAYMENT, *ACTIVE_STATUSES)  # moved by the manual control
DEFAULT_LOGISTICS = "CRR-KLT"  # parcels of seeded orders without a chosen courier (Kilat Kirim, Reguler)
MAX_SPEED = 1_000.0
_STEP = timedelta(milliseconds=1)  # spacing of the events of one transition (keeps the timeline ordered)


@dataclass
class Step:
    """The next transition of an order: ``kind`` happens at ``due_at``; ``to_status`` None = timeline only."""

    order_id: str
    kind: str  # accept | assign_driver | pickup | pack | ship | transit | out_for_delivery | deliver
    due_at: datetime
    to_status: str | None


@dataclass
class AdvanceResult:
    """What ``advance_now`` / ``advance_due`` did to one order."""

    order: Order
    from_status: str
    to_status: str
    events: list[str] = field(default_factory=list)  # event types added, oldest first

    @property
    def changed(self) -> bool:
        return bool(self.events) or self.from_status != self.to_status


def simulation_speed(value: float | str | None = None) -> float:
    """A usable speed factor: the given value, else the ``demo_simulation_speed`` setting; 1.0 if invalid."""
    raw = getattr(get_settings(), "demo_simulation_speed", 1.0) if value is None else value
    try:
        speed = float(raw)
    except (TypeError, ValueError):
        return 1.0
    return min(speed, MAX_SPEED) if speed > 0 else 1.0


def simulation_enabled() -> bool:
    return bool(getattr(get_settings(), "demo_simulation", True))


# ------------------------------------------------------------------------------------------------
# Pure planning
# ------------------------------------------------------------------------------------------------
def _last_event_at(order: Order, *types: str) -> datetime | None:
    return next((e.occurred_at for e in reversed(order.events) if e.event_type in types), None)


def _events_since(order: Order, since: datetime | None, event_type: str) -> int:
    return sum(1 for e in order.events if e.event_type == event_type and (since is None or e.occurred_at >= since))


def _paid_at(order: Order) -> datetime:
    return _last_event_at(order, OrderEventType.PAYMENT_CONFIRMED) or order.placed_at


def _processing_at(order: Order) -> datetime:
    started = (OrderEventType.RESTAURANT_ACCEPTED if commerce.order_vertical(order) == Vertical.FOOD
               else OrderEventType.SELLER_PROCESSING)
    return _last_event_at(order, started) or _paid_at(order)


def _shipped_at(order: Order) -> datetime:
    return (order.shipped_at or _last_event_at(order, OrderEventType.SHIPPED, OrderEventType.PICKED_UP)
            or _processing_at(order))


def next_step(order: Order, *, speed: float = 1.0) -> Step | None:
    """Pure: the next scheduled transition of an order (None when it waits for someone or is done)."""
    speed = simulation_speed(speed)

    def at(anchor: datetime, seconds: float) -> datetime:
        return anchor + timedelta(seconds=seconds / speed)

    status = order.status
    if commerce.order_vertical(order) == Vertical.FOOD:
        if status == OrderStatus.PAID:
            return Step(order.id, "accept", at(_paid_at(order), FOOD_ACCEPT_AFTER), OrderStatus.PROCESSING)
        if status == OrderStatus.PROCESSING:
            accepted = _processing_at(order)
            if _events_since(order, accepted, OrderEventType.DRIVER_ASSIGNED) == 0:
                return Step(order.id, "assign_driver", at(accepted, FOOD_DRIVER_AFTER), None)
            return Step(order.id, "pickup", at(accepted, FOOD_PICKUP_AFTER), OrderStatus.SHIPPED)
        if status == OrderStatus.SHIPPED:
            return Step(order.id, "deliver", at(_shipped_at(order), FOOD_DELIVER_AFTER), OrderStatus.DELIVERED)
        return None
    if status == OrderStatus.PAID:
        return Step(order.id, "pack", at(_paid_at(order), MARKET_PACK_AFTER), OrderStatus.PROCESSING)
    if status == OrderStatus.PROCESSING:
        return Step(order.id, "ship", at(_processing_at(order), MARKET_SHIP_AFTER), OrderStatus.SHIPPED)
    if status == OrderStatus.SHIPPED:
        shipped = _shipped_at(order)
        scans = _events_since(order, shipped, OrderEventType.IN_TRANSIT)
        if scans < len(MARKET_TRANSIT_AFTER):
            return Step(order.id, "transit", at(shipped, MARKET_TRANSIT_AFTER[scans]), None)
        if _events_since(order, shipped, OrderEventType.OUT_FOR_DELIVERY) == 0:
            return Step(order.id, "out_for_delivery", at(shipped, MARKET_OUT_AFTER), None)
        return Step(order.id, "deliver", at(shipped, MARKET_DELIVER_AFTER), OrderStatus.DELIVERED)
    return None


# ------------------------------------------------------------------------------------------------
# Applying transitions
# ------------------------------------------------------------------------------------------------
async def _guard(db: AsyncSession, order: Order, expected: str, new: str | None = None) -> bool:
    """Move ``expected`` → ``new`` (or just confirm ``expected``) only if nobody changed the order meanwhile."""
    res = await db.execute(update(Order).where(Order.id == order.id, Order.status == expected)
                           .values(status=new or expected).execution_options(synchronize_session=False))
    if res.rowcount != 1:
        return False
    if new and order.status != new:
        order.status = new
    return True


def _first_name(name: str | None) -> str:
    return (name or "").split()[0] if name and name.strip() else "Pembeli"


async def _pick_driver(db: AsyncSession, order: Order) -> Courier | None:
    """A DRIVER near the restaurant with the fewest active food deliveries (stable tie-break per order)."""
    drivers = list((await db.execute(select(Courier).where(Courier.kind == CourierKind.DRIVER)
                                     .order_by(Courier.id))).scalars())
    if not drivers:
        return None
    merchant = await db.get(Merchant, order.merchant_id)
    city = (merchant.city if merchant else "").casefold()
    pool = [d for d in drivers if d.city and d.city.casefold() == city] or drivers
    busy = dict((await db.execute(
        select(Order.courier_id, func.count()).where(
            Order.courier_id.in_([d.id for d in pool]), Order.vertical == Vertical.FOOD,
            Order.status.in_([OrderStatus.PROCESSING, OrderStatus.SHIPPED]), Order.id != order.id)
        .group_by(Order.courier_id))).tuples().all())
    offset = sum(map(ord, order.id)) % len(pool)
    rotated = pool[offset:] + pool[:offset]
    return min(rotated, key=lambda d: busy.get(d.id, 0))


async def _logistics(db: AsyncSession, order: Order) -> Courier | None:
    courier = await commerce.get_courier(db, order.courier_id)
    if courier is not None and (courier.kind or CourierKind.LOGISTICS) == CourierKind.LOGISTICS:
        return courier
    courier = await db.get(Courier, DEFAULT_LOGISTICS)
    if courier is None:
        courier = (await db.execute(select(Courier).where(Courier.kind == CourierKind.LOGISTICS)
                                    .order_by(Courier.id).limit(1))).scalar_one_or_none()
    return courier


def tracking_number(code: str, order_id: str, at: datetime) -> str:
    """A parcel tracking number: courier code + date (WIB, yymmdd) + 4 digits of the order (KLT2610074471)."""
    digits = "".join(ch for ch in order_id if ch.isdigit())[-4:].rjust(4, "0")
    return f"{code}{(at + timedelta(hours=7)):%y%m%d}{digits}"


class _Timeline:
    """Adds the events of one transition at ``at``, ``at``+1 ms, … (ordered even when timestamps coincide)."""

    def __init__(self, db: AsyncSession, order: Order, at: datetime) -> None:
        self.db, self.order, self.at, self.added = db, order, at, []

    def add(self, event_type: str, description: str, actor: str) -> None:
        event = commerce.add_order_event(self.db, self.order, event_type, description, actor)
        event.occurred_at = self.at + _STEP * len(self.added)
        self.added.append(event_type)


async def _deliver(db: AsyncSession, order: Order, tl: _Timeline) -> None:
    customer = await db.get(Customer, order.customer_id)
    name = _first_name(customer.name if customer else None)
    food = commerce.order_vertical(order) == Vertical.FOOD
    order.delivered_at = tl.at
    tl.add(OrderEventType.DELIVERED, f"{'Pesanan' if food else 'Paket'} diterima oleh {name} (penerima)",
           "courier")
    db.add(DeliveryEvidence(order_id=order.id, photo_available=True, photo_ref=f"pod/{order.id}.jpg",
                            distance_from_address_m=6, recipient_confirmed=True, recipient_name=name,
                            courier_note="Diterima langsung oleh pembeli", recorded_at=tl.at))


async def _assign_driver(db: AsyncSession, order: Order, tl: _Timeline) -> None:
    driver = await _pick_driver(db, order)
    if driver is None:
        tl.add(OrderEventType.DRIVER_ASSIGNED, "Driver menuju restoran", "system")
        return
    order.courier_id = driver.id
    vehicle = " · ".join(x for x in (driver.vehicle, driver.plate) if x)
    tl.add(OrderEventType.DRIVER_ASSIGNED,
           f"Driver {driver.name}{f' ({vehicle})' if vehicle else ''} menuju restoran", "system")


async def _ship_parcel(db: AsyncSession, order: Order, tl: _Timeline) -> None:
    courier = await _logistics(db, order)
    if courier is not None:
        order.courier_id = courier.id
        order.tracking_number = order.tracking_number or tracking_number(courier.code, order.id, tl.at)
    order.shipped_at = tl.at
    name = f"{courier.name} ({courier.service})" if courier else "ekspedisi"
    tl.add(OrderEventType.SHIPPED, f"Paket diserahkan ke {name} — resi {order.tracking_number or '-'}", "courier")


async def _transit_text(db: AsyncSession, order: Order, scan: int) -> str:
    courier = await commerce.get_courier(db, order.courier_id)
    hub = courier.name if courier else "ekspedisi"
    if scan == 0:
        merchant = await db.get(Merchant, order.merchant_id)
        return f"Paket tiba di hub {hub} {merchant.city if merchant else ''}".strip()
    customer = await db.get(Customer, order.customer_id)
    return f"Paket tiba di hub {hub} {customer.city if customer else ''}".strip()


async def _apply_step(db: AsyncSession, order: Order, step: Step) -> list[str] | None:
    """Apply one planned step at its due time. Returns the event types added, None if the order moved meanwhile."""
    expected = order.status
    if not await _guard(db, order, expected, step.to_status):
        return None
    tl = _Timeline(db, order, step.due_at)
    if step.kind == "accept":
        tl.add(OrderEventType.RESTAURANT_ACCEPTED, "Restoran menerima pesanan", "seller")
    elif step.kind == "assign_driver":
        await _assign_driver(db, order, tl)
    elif step.kind == "pickup":
        order.shipped_at = step.due_at
        tl.add(OrderEventType.PICKED_UP, "Driver mengambil pesanan", "courier")
        tl.add(OrderEventType.OUT_FOR_DELIVERY, "Driver sedang menuju alamat Anda", "courier")
    elif step.kind == "pack":
        tl.add(OrderEventType.SELLER_PROCESSING, "Penjual sedang mengemas pesanan", "seller")
    elif step.kind == "ship":
        await _ship_parcel(db, order, tl)
    elif step.kind == "transit":
        scan = _events_since(order, _shipped_at(order), OrderEventType.IN_TRANSIT)
        tl.add(OrderEventType.IN_TRANSIT, await _transit_text(db, order, scan), "courier")
    elif step.kind == "out_for_delivery":
        tl.add(OrderEventType.OUT_FOR_DELIVERY, "Kurir sedang menuju alamat Anda", "courier")
    elif step.kind == "deliver":
        await _deliver(db, order, tl)
    await db.flush()
    return tl.added


async def advance_due(db: AsyncSession, order: Order, *, now: datetime | None = None,
                      speed: float | None = None) -> AdvanceResult:
    """Apply every step of a simulated order that is due at ``now`` (catching up missed steps at their scheduled
    times). Orders that are not ``simulated`` are left alone."""
    now = now or commerce.now_utc()
    speed = simulation_speed(speed)
    result = AdvanceResult(order=order, from_status=order.status, to_status=order.status)
    if not order.simulated:
        return result
    for _ in range(12):  # a full lifecycle has at most 7 steps
        step = next_step(order, speed=speed)
        if step is None or step.due_at > now:
            break
        added = await _apply_step(db, order, step)
        if added is None:
            break
        result.events.extend(added)
    result.to_status = order.status
    return result


async def advance_now(db: AsyncSession, order: Order, *, now: datetime | None = None,
                      actor_type: str = "customer") -> AdvanceResult:
    """Manual demo control: move ANY non-terminal order (seeded or simulated) to its next status right now.

    AWAITING_PAYMENT is paid (``checkout.pay_order``); PAID → PROCESSING; PROCESSING → SHIPPED (food: driver
    assigned if needed + picked up + out for delivery; market: courier + tracking number); SHIPPED → DELIVERED
    (out for delivery if missing + proof of delivery). DELIVERED / COMPLETED / CANCELLED raise
    commerce.OrderStateError (the simulator never goes past DELIVERED).
    """
    from app.domain import checkout

    now = now or commerce.now_utc()
    start = order.status
    if start not in ADVANCEABLE_STATUSES:
        raise commerce.OrderStateError(order.id, order.status, "advance")
    result = AdvanceResult(order=order, from_status=start, to_status=start)
    if start == OrderStatus.AWAITING_PAYMENT:
        await checkout.pay_order(db, order, actor_type=actor_type, now=now)
        result.events.append(OrderEventType.PAYMENT_CONFIRMED)
        result.to_status = order.status
        return result
    food = commerce.order_vertical(order) == Vertical.FOOD
    target = {OrderStatus.PAID: OrderStatus.PROCESSING, OrderStatus.PROCESSING: OrderStatus.SHIPPED,
              OrderStatus.SHIPPED: OrderStatus.DELIVERED}[start]
    if not await _guard(db, order, start, target):
        raise commerce.OrderStateError(order.id, order.status, "advance")
    tl = _Timeline(db, order, now)
    if target == OrderStatus.PROCESSING:
        if food:
            tl.add(OrderEventType.RESTAURANT_ACCEPTED, "Restoran menerima pesanan", "seller")
        else:
            tl.add(OrderEventType.SELLER_PROCESSING, "Penjual sedang mengemas pesanan", "seller")
    elif target == OrderStatus.SHIPPED:
        if food:
            if not order.courier_id:
                await _assign_driver(db, order, tl)
            order.shipped_at = now
            tl.add(OrderEventType.PICKED_UP, "Driver mengambil pesanan", "courier")
            tl.add(OrderEventType.OUT_FOR_DELIVERY, "Driver sedang menuju alamat Anda", "courier")
        else:
            await _ship_parcel(db, order, tl)
    else:
        if _events_since(order, _shipped_at(order), OrderEventType.OUT_FOR_DELIVERY) == 0:
            tl.add(OrderEventType.OUT_FOR_DELIVERY, "Driver sedang menuju alamat Anda" if food
                   else "Kurir sedang menuju alamat Anda", "courier")
        await _deliver(db, order, tl)
    await db.flush()
    result.events, result.to_status = tl.added, order.status
    return result


def can_advance(order: Order) -> bool:
    """Whether the manual demo control applies (the API also checks that ``demo_simulation`` is on)."""
    return order.status in ADVANCEABLE_STATUSES


# ------------------------------------------------------------------------------------------------
# Background loop
# ------------------------------------------------------------------------------------------------
async def tick(now: datetime | None = None, *, speed: float | None = None, limit: int = 100) -> list[str]:
    """Advance every simulated order that has a due step; one short transaction per order. Returns the ids of
    the orders that changed (oldest checkout first)."""
    from app.db.session import session_scope

    now = now or commerce.now_utc()
    speed = simulation_speed(speed)
    async with session_scope() as db:
        ids = list((await db.execute(
            select(Order.id).where(Order.simulated.is_(True), Order.status.in_(ACTIVE_STATUSES))
            .order_by(Order.placed_at, Order.id).limit(limit))).scalars())
    changed: list[str] = []
    for order_id in ids:
        try:
            async with session_scope() as db:
                order = await db.get(Order, order_id)
                if order is not None and (await advance_due(db, order, now=now, speed=speed)).changed:
                    changed.append(order_id)
        except Exception:  # one broken order must not stop the others
            log.exception("demo simulator: advancing %s failed", order_id)
    return changed


async def run_forever(stop: asyncio.Event, interval: float = 3.0, *,
                      on_change: Callable[[list[str]], Awaitable[None]] | None = None) -> None:
    """Run ``tick`` every ``interval`` seconds until ``stop`` is set (skipped while ``demo_simulation`` is off).
    ``on_change`` receives the ids of the orders that moved (e.g. to notify the buyers' open pages)."""
    log.info("demo simulator running (every %.1fs)", interval)
    while not stop.is_set():
        if simulation_enabled():
            try:
                changed = await tick(speed=simulation_speed())
                if changed:
                    log.info("demo simulator advanced %s", ", ".join(changed))
                    if on_change is not None:
                        await on_change(changed)
            except Exception:
                log.exception("demo simulator tick failed")
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=interval)
    log.info("demo simulator stopped")


class SimulatorWorker:
    """Start/stop wrapper for the app lifespan (``await simulator_worker.start()`` / ``.stop()``)."""

    def __init__(self, interval: float = 3.0) -> None:
        self.interval = interval
        self._stop: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self, on_change: Callable[[list[str]], Awaitable[None]] | None = None) -> None:
        if self.running:
            return
        self._stop = asyncio.Event()
        self._task = asyncio.create_task(run_forever(self._stop, self.interval, on_change=on_change),
                                         name="demo-simulator")

    async def stop(self) -> None:
        if self._stop is not None:
            self._stop.set()
        if self._task is not None:
            with contextlib.suppress(BaseException):
                await asyncio.wait_for(self._task, timeout=self.interval + 5)
        self._task, self._stop = None, None


simulator_worker = SimulatorWorker()
