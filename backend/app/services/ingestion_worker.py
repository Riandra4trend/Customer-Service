"""DB-backed ingestion job queue.

Jobs are claimed with an atomic conditional UPDATE, so several API/worker processes can share the
queue safely; jobs whose lease expires (crashed worker) are reclaimed. Failed jobs are retried a
bounded number of times.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import socket
from datetime import UTC, datetime, timedelta

from sqlalchemy import or_, select, update

from app.db.session import session_scope
from app.models import IngestionJob
from app.rag.ingestion import IngestionFailed, IngestionRunner

log = logging.getLogger(__name__)

MAX_ATTEMPTS = 3
WORKER_ID = f"{socket.gethostname()}:{os.getpid()}"


async def claim_next_job() -> str | None:
    now = datetime.now(UTC)
    async with session_scope() as db:
        candidates = (await db.execute(
            select(IngestionJob.id)
            .where(or_(IngestionJob.status == "QUEUED",
                       (IngestionJob.status == "RUNNING") & (IngestionJob.locked_until < now)))
            .order_by(IngestionJob.created_at)
            .limit(5)
        )).scalars().all()
        for job_id in candidates:
            res = await db.execute(
                update(IngestionJob)
                .where(IngestionJob.id == job_id,
                       or_(IngestionJob.status == "QUEUED",
                           (IngestionJob.status == "RUNNING") & (IngestionJob.locked_until < now)))
                .values(status="RUNNING", locked_by=WORKER_ID, locked_until=now + timedelta(minutes=10),
                        started_at=now, attempts=IngestionJob.attempts + 1)
            )
            if res.rowcount == 1:
                return job_id
    return None


async def run_job(job_id: str) -> bool:
    try:
        await IngestionRunner(job_id).run()
        return True
    except IngestionFailed as exc:
        log.info("ingestion job %s failed: %s", job_id, exc)
        return False  # deterministic failure (bad file, no text): do not retry
    except Exception:
        async with session_scope() as db:
            job = await db.get(IngestionJob, job_id)
            if job is not None and job.attempts < MAX_ATTEMPTS:
                job.status = "QUEUED"  # transient failure (e.g. embedding API outage): retry
                job.locked_by = None
                job.locked_until = None
        return False


async def process_pending_jobs(limit: int = 100) -> int:
    """Run queued jobs inline until the queue is empty (used by tests, seeding and the CLI)."""
    count = 0
    while count < limit:
        job_id = await claim_next_job()
        if job_id is None:
            break
        await run_job(job_id)
        count += 1
    return count


class IngestionWorker:
    def __init__(self, concurrency: int = 2):
        self.concurrency = concurrency
        self._wake = asyncio.Event()
        self._tasks: list[asyncio.Task] = []
        self._running = False

    def notify(self) -> None:
        self._wake.set()

    async def start(self) -> None:
        self._running = True
        self._tasks = [asyncio.create_task(self._loop(i), name=f"ingestion-worker-{i}")
                       for i in range(self.concurrency)]

    async def stop(self) -> None:
        self._running = False
        self._wake.set()
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            with contextlib.suppress(BaseException):
                await t
        self._tasks = []

    async def _loop(self, n: int) -> None:
        while self._running:
            try:
                job_id = await claim_next_job()
            except Exception:
                log.exception("claiming ingestion job failed")
                job_id = None
            if job_id:
                await run_job(job_id)
                continue
            self._wake.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=5.0)


ingestion_worker = IngestionWorker()
