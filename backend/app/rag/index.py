"""Retrieval index over live knowledge: vectors (numpy or pgvector) + BM25, keyed by knowledge revision.

Only chunks from versions that are PUBLISHED/SUPERSEDED, READY, of ACTIVE documents are loaded;
the effective-date window and audience are applied per query (time moves; audiences differ).
"""

from __future__ import annotations

import asyncio
import logging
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
        if self.effective_until and when >= self.effective_until:
            return False
        return True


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
        log.warning("knowledge index: %d chunks have no '%s' embedding — re-index needed for vector search",
                    missing, model_id)
    dim = mat_rows[0].shape[0] if mat_rows else 0
    matrix = np.stack(mat_rows) if mat_rows else np.zeros((0, dim), dtype=np.float32)
    log.info("knowledge index rev=%s loaded: %d chunks, %d vectors", revision, len(metas), len(mat_rows))
    return KnowledgeIndex(revision, model_id, metas, matrix, np.asarray(vec_rows, dtype=np.int64))


class IndexManager:
    """Process-local cache. Cheap revision check per query; rebuild only when knowledge changes."""

    def __init__(self) -> None:
        self._index: KnowledgeIndex | None = None
        self._lock = asyncio.Lock()

    async def get(self, session: AsyncSession, model_id: str) -> KnowledgeIndex:
        rev = await get_revision(session)
        idx = self._index
        if idx is not None and idx.revision == rev and idx.model_id == model_id:
            return idx
        async with self._lock:
            idx = self._index
            if idx is None or idx.revision != rev or idx.model_id != model_id:
                self._index = idx = await load_index(session, model_id, rev)
        return idx

    def invalidate(self) -> None:
        self._index = None


index_manager = IndexManager()
