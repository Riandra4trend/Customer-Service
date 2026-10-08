"""Retrieval index over live knowledge: vectors (numpy or pgvector) + BM25, keyed by knowledge revision.

Only chunks from versions that are PUBLISHED/SUPERSEDED, READY, of ACTIVE documents are loaded;
the effective-date window and audience are applied per query (time moves; audiences differ).
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from datetime import datetime

import numpy as np
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Document,
    DocumentChunk,
    DocumentEmbedding,
    DocumentVersion,
    KnowledgeCategory,
    Lifecycle,
    ProcessingStatus,
    SystemState,
)
from app.rag.bm25 import BM25
from app.rag.text import tokenize

log = logging.getLogger(__name__)

REVISION_KEY = "knowledge_revision"


async def get_revision(session: AsyncSession) -> int:
    row = await session.get(SystemState, REVISION_KEY)
    return int(row.value.get("rev", 0)) if row else 0


async def bump_revision(session: AsyncSession) -> int:
    row = await session.get(SystemState, REVISION_KEY)
    if row is None:
        row = SystemState(key=REVISION_KEY, value={"rev": 1})
        session.add(row)
        await session.flush()
        return 1
    new = int(row.value.get("rev", 0)) + 1
    await session.execute(update(SystemState).where(SystemState.key == REVISION_KEY).values(value={"rev": new}))
    return new


@dataclass
class ChunkMeta:
    chunk_id: str
    document_id: str
    version_id: str
    slug: str
    title: str
    doc_type: str
    domain: str
    audience: str
    version_label: str
    lifecycle: str
    heading: str | None
    section_path: str | None
    page_start: int | None
    page_end: int | None
    text: str
    source_url: str | None
    effective_from: datetime | None
    effective_until: datetime | None
    flagged: bool
    has_vector: bool

    def effective_at(self, when: datetime) -> bool:
        if self.effective_from and when < self.effective_from:
            return False
        return not (self.effective_until and when >= self.effective_until)


class KnowledgeIndex:
    def __init__(self, revision: int, model_id: str, metas: list[ChunkMeta], matrix: np.ndarray,
                 vec_rows: np.ndarray):
        self.revision = revision
        self.model_id = model_id
        self.metas = metas
        self.matrix = matrix  # (n_vec, dim) rows aligned with vec_rows
        self.vec_rows = vec_rows  # meta index for each matrix row
        self.bm25 = BM25([
            tokenize(f"{m.title} {m.heading or ''} {m.section_path or ''} {m.text}") for m in metas
        ])

    def __len__(self) -> int:
        return len(self.metas)

    def vector_search(self, qvec: np.ndarray, allowed: set[int], k: int) -> list[tuple[int, float]]:
        if self.matrix.shape[0] == 0 or qvec.shape[0] != self.matrix.shape[1]:
            return []
        sims = self.matrix @ qvec
        order = np.argsort(-sims)
        out: list[tuple[int, float]] = []
        for r in order:
            idx = int(self.vec_rows[r])
            if idx in allowed:
                out.append((idx, float(sims[r])))
                if len(out) >= k:
                    break
        return out


async def load_index(session: AsyncSession, model_id: str, revision: int) -> KnowledgeIndex:
    stmt = (
        select(DocumentChunk, DocumentVersion, Document, KnowledgeCategory.domain)
        .join(DocumentVersion, DocumentChunk.version_id == DocumentVersion.id)
        .join(Document, DocumentChunk.document_id == Document.id)
        .outerjoin(KnowledgeCategory, Document.category_id == KnowledgeCategory.id)
        .where(
            DocumentVersion.lifecycle_status.in_([Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED]),
            DocumentVersion.processing_status == ProcessingStatus.READY,
            Document.status == "ACTIVE",
        )
        .order_by(DocumentChunk.version_id, DocumentChunk.chunk_index)
    )
    rows = (await session.execute(stmt)).all()
    chunk_ids = [c.id for c, *_ in rows]
    vectors: dict[str, np.ndarray] = {}
    for start in range(0, len(chunk_ids), 900):  # stay under SQLite's bound-parameter limit
        batch = chunk_ids[start:start + 900]
        emb_rows = (await session.execute(
            select(DocumentEmbedding.chunk_id, DocumentEmbedding.vector)
            .where(DocumentEmbedding.chunk_id.in_(batch), DocumentEmbedding.model == model_id)
        )).all()
        for cid, blob in emb_rows:
            vectors[cid] = np.frombuffer(blob, dtype=np.float32)

    metas: list[ChunkMeta] = []
    mat_rows: list[np.ndarray] = []
    vec_rows: list[int] = []
    for chunk, version, doc, domain in rows:
        vec = vectors.get(chunk.id)
        metas.append(ChunkMeta(
            chunk_id=chunk.id, document_id=doc.id, version_id=version.id, slug=doc.slug, title=doc.title,
            doc_type=doc.doc_type, domain=domain or "general", audience=doc.audience,
            version_label=version.version_label, lifecycle=version.lifecycle_status, heading=chunk.heading,
            section_path=chunk.section_path, page_start=chunk.page_start, page_end=chunk.page_end,
            text=chunk.text, source_url=doc.source_url, effective_from=version.effective_from,
            effective_until=version.effective_until, flagged=chunk.flagged, has_vector=vec is not None,
        ))
        if vec is not None:
            mat_rows.append(vec)
            vec_rows.append(len(metas) - 1)
    missing = sum(1 for m in metas if not m.has_vector)
    if missing:
        log.warning("knowledge index: %d chunks have no '%s' embedding (indexed with another embedding model); "
                    "keyword search covers them until they are embedded", missing, model_id)
    dim = mat_rows[0].shape[0] if mat_rows else 0
    matrix = np.stack(mat_rows) if mat_rows else np.zeros((0, dim), dtype=np.float32)
    log.info("knowledge index rev=%s loaded: %d chunks, %d vectors", revision, len(metas), len(mat_rows))
    return KnowledgeIndex(revision, model_id, metas, matrix, np.asarray(vec_rows, dtype=np.int64))


async def backfill_embeddings(model_id: str, metas: list[ChunkMeta], batch: int = 32) -> int:
    """Embed the live chunks that have no vector for ``model_id`` (EMBEDDING_PROVIDER changed after the knowledge
    was indexed, e.g. seeded with ``local`` and served with ``fastembed``). Replaces each chunk's vector row and bumps
    the knowledge revision so the next query loads the full index. Returns the number of chunks embedded."""
    from app.db.session import session_scope
    from app.llm.factory import get_providers

    embedder = get_providers().embedder
    if embedder.model_id != model_id:
        return 0
    todo = [m for m in metas if not m.has_vector]
    done = 0
    for start in range(0, len(todo), batch):
        part = todo[start:start + batch]
        vectors = await embedder.embed_documents([f"{m.title}\n{m.section_path or ''}\n{m.text}" for m in part])
        async with session_scope() as db:
            for m, vec in zip(part, vectors, strict=True):
                await db.merge(DocumentEmbedding(chunk_id=m.chunk_id, version_id=m.version_id, model=model_id,
                                                 dim=int(vec.shape[0]), vector=np.asarray(vec, np.float32).tobytes()))
            for version_id in {m.version_id for m in part}:
                version = await db.get(DocumentVersion, version_id)
                if version is not None:
                    version.embedding_model = model_id
        done += len(part)
    if done:
        async with session_scope() as db:
            await bump_revision(db)
    return done


class IndexManager:
    """Process-local cache. Cheap revision check per query; rebuild only when knowledge changes.

    When the loaded index lacks vectors for the active embedding model, a background task embeds the missing chunks
    once per model (development / demo setups with the in-memory vector backend; never in tests). Until it finishes,
    retrieval works on keywords for those chunks.
    """

    def __init__(self) -> None:
        self._index: KnowledgeIndex | None = None
        self._lock = asyncio.Lock()
        self._backfill: dict[str, asyncio.Task] = {}  # model id -> running task
        self._backfilled: set[str] = set()  # model ids completed in this process

    async def get(self, session: AsyncSession, model_id: str) -> KnowledgeIndex:
        rev = await get_revision(session)
        idx = self._index
        if idx is not None and idx.revision == rev and idx.model_id == model_id:
            return idx
        async with self._lock:
            idx = self._index
            if idx is None or idx.revision != rev or idx.model_id != model_id:
                self._index = idx = await load_index(session, model_id, rev)
                self._maybe_backfill(idx)
        return idx

    def _maybe_backfill(self, idx: KnowledgeIndex) -> None:
        from app.config import get_settings

        s = get_settings()
        if s.app_env == "test" or s.vector_backend != "memory" or all(m.has_vector for m in idx.metas):
            return
        task = self._backfill.get(idx.model_id)
        if idx.model_id in self._backfilled or (task is not None and not task.done()):
            return  # running, or already done once for this model in this process
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def run() -> None:
            started = time.perf_counter()
            try:
                n = await backfill_embeddings(idx.model_id, idx.metas)
            except Exception as exc:  # noqa: BLE001 — keyword retrieval keeps working; re-index from the CMS
                log.warning("embedding backfill for %s failed: %s (re-index from the CMS: POST "
                            "/api/cms/reindex-all)", idx.model_id, exc)
                return
            self._backfilled.add(idx.model_id)
            if n:
                log.info("knowledge: embedded %d chunk(s) with %s in %.0f s (the knowledge was indexed with another "
                         "embedding model)", n, idx.model_id, time.perf_counter() - started)

        self._backfill[idx.model_id] = loop.create_task(run(), name=f"embedding-backfill-{idx.model_id}")
        log.info("knowledge: %d chunk(s) have no '%s' vector — embedding them in the background",
                 sum(1 for m in idx.metas if not m.has_vector), idx.model_id)

    def invalidate(self) -> None:
        self._index = None


index_manager = IndexManager()
