"""Event bus for realtime fan-out (customer sockets, CRM, CMS).

Topics:
    conversation:<id>   everything that happens in one conversation
    crm                 queue-level events (escalations, assignments, status changes)
    cms                 ingestion progress
    ops                 metric nudges

In-memory for a single process; Redis pub/sub when ``REDIS_URL`` is set so multiple API instances
share events. Persisted conversation events are also stored with a seq number, so a slow or
disconnected subscriber can always resync from the database — the bus is best-effort by design.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections import defaultdict
from collections.abc import AsyncIterator
from typing import Any

log = logging.getLogger(__name__)

QUEUE_SIZE = 500


class Subscription:
    def __init__(self, bus: EventBus, topics: set[str]):
        self._bus = bus
        self.topics = set(topics)
        self.queue: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue(maxsize=QUEUE_SIZE)
        self.lagged = False

    def add(self, topic: str) -> None:
        if topic not in self.topics:
            self.topics.add(topic)
            self._bus._subs[topic].add(self)

    def remove(self, topic: str) -> None:
        self.topics.discard(topic)
        self._bus._subs[topic].discard(self)

    def _offer(self, topic: str, event: dict[str, Any]) -> None:
        try:
            self.queue.put_nowait((topic, event))
        except asyncio.QueueFull:
            # Drop the oldest; the client will resync from the persisted event log (seq gap).
            self.lagged = True
            with contextlib.suppress(asyncio.QueueEmpty):
                self.queue.get_nowait()
            self.queue.put_nowait((topic, event))

    async def __aiter__(self) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        while True:
            yield await self.queue.get()

    def close(self) -> None:
        for t in list(self.topics):
            self._bus._subs[t].discard(self)
        self.topics.clear()


class EventBus:
    def __init__(self) -> None:
        self._subs: dict[str, set[Subscription]] = defaultdict(set)
        self._redis = None
        self._listener: asyncio.Task | None = None

    # -- lifecycle -------------------------------------------------------------------------
    async def start(self, redis_url: str | None) -> None:
        if not redis_url:
            return
        import redis.asyncio as aioredis

        self._redis = aioredis.from_url(redis_url, decode_responses=True)
        await self._redis.ping()
        self._listener = asyncio.create_task(self._listen(), name="event-bus-redis")
        log.info("event bus: redis pub/sub enabled")

    async def stop(self) -> None:
        if self._listener:
            self._listener.cancel()
            with contextlib.suppress(BaseException):
                await self._listener
        if self._redis is not None:
            await self._redis.aclose()
        self._redis = None
        self._listener = None

    async def _listen(self) -> None:
        assert self._redis is not None
        pubsub = self._redis.pubsub()
        await pubsub.psubscribe("cs:*")
        async for msg in pubsub.listen():
            if msg.get("type") != "pmessage":
                continue
            try:
                topic = msg["channel"][3:]
                self._deliver_local(topic, json.loads(msg["data"]))
            except Exception:  # pragma: no cover - defensive
                log.exception("bad bus message")

    # -- pub/sub ---------------------------------------------------------------------------
    def subscribe(self, *topics: str) -> Subscription:
        sub = Subscription(self, set(topics))
        for t in topics:
            self._subs[t].add(sub)
        return sub

    async def publish(self, topic: str, event: dict[str, Any]) -> None:
        if self._redis is not None:
            try:
                await self._redis.publish(f"cs:{topic}", json.dumps(event, default=str))
                return
            except Exception:
                log.exception("redis publish failed; delivering locally")
        self._deliver_local(topic, event)

    def _deliver_local(self, topic: str, event: dict[str, Any]) -> None:
        for sub in list(self._subs.get(topic, ())):
            sub._offer(topic, event)

    def subscriber_count(self, topic: str) -> int:
        return len(self._subs.get(topic, ()))


bus = EventBus()
