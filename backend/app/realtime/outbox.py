"""Transactional outbox: events queued on a session are published only after that session commits.

Clients never observe an event whose transaction rolled back, and events from one transaction are
published in order by a single task.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.realtime.bus import bus

log = logging.getLogger(__name__)

_KEY = "outbox"


def emit(db: AsyncSession, topic: str, payload: dict[str, Any]) -> None:
    db.sync_session.info.setdefault(_KEY, []).append((topic, payload))


async def _publish_all(items: list[tuple[str, dict[str, Any]]]) -> None:
    for topic, payload in items:
        try:
            await bus.publish(topic, payload)
        except Exception:  # pragma: no cover - bus is best-effort; DB is the source of truth
            log.exception("outbox publish failed for topic %s", topic)


_pending: set[asyncio.Task] = set()


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    items = session.info.pop(_KEY, None)
    if not items:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:  # pragma: no cover - sync usage outside the loop
        return
    task = loop.create_task(_publish_all(items))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


@event.listens_for(Session, "after_rollback")
def _after_rollback(session: Session) -> None:
    session.info.pop(_KEY, None)


async def drain() -> None:
    """Wait for in-flight outbox publishes (tests and graceful shutdown)."""
    while _pending:
        await asyncio.gather(*list(_pending), return_exceptions=True)
