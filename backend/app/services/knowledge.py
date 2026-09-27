"""CMS: documents, versions, approval workflow, publishing and re-indexing.

Lifecycle:  DRAFT → IN_REVIEW → APPROVED → PUBLISHED → (SUPERSEDED by the next publish)
            FAQ/GUIDE documents that don't require approval may go DRAFT → PUBLISHED.
Rules:
* Nothing is overwritten: a new file is always a new version.
* Four-eyes: the approver of a version must not be its uploader.
* Only READY versions can be approved or published.
* Publishing sets the effective window and supersedes the previous live version at the same instant.
* Unpublishing restores the version it had superseded (rollback), so a policy never silently vanishes.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.actor import Actor
from app.core.errors import AppError, bad_request, conflict, forbidden, not_found
from app.core.rbac import Perm
from app.core.storage import safe_filename, save_bytes
from app.models import (
    Document,
    DocumentChunk,
    DocumentEmbedding,
    DocumentVersion,
    IngestionJob,
    KnowledgeCategory,
    Lifecycle,
    ProcessingStatus,
)
from app.rag.extract import UnsupportedFile, sniff_type
from app.rag.index import bump_revision
from app.rag.ingestion import initial_stages
from app.realtime.outbox import emit
from app.services.audit import audit

APPROVAL_REQUIRED_TYPES = {"POLICY", "TNC", "SOP"}
DOC_TYPES = {"POLICY", "FAQ", "SOP", "TNC", "GUIDE"}
AUDIENCES = {"PUBLIC", "INTERNAL"}


def _require(actor: Actor, perm: Perm) -> None:
    if not actor.can(perm):
        raise forbidden(f"Missing permission: {perm.value}")


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:100] or "document"


async def _unique_slug(db: AsyncSession, base: str) -> str:
    slug, n = base, 2
    while (await db.execute(select(Document.id).where(Document.slug == slug))).first():
        slug = f"{base}-{n}"
        n += 1
    return slug


def _emit_doc(db: AsyncSession, kind: str, document_id: str, version_id: str | None = None, **extra) -> None:
    emit(db, "cms", {"type": kind, "document_id": document_id, "version_id": version_id, **extra})


async def _validate_upload(filename: str, data: bytes) -> str:
    max_bytes = get_settings().max_upload_mb * 1024 * 1024
    if not data:
        raise bad_request("Empty file", "empty_file")
    if len(data) > max_bytes:
        raise AppError(413, "file_too_large", f"File exceeds {get_settings().max_upload_mb} MB")
    try:
        return sniff_type(filename, data)
    except UnsupportedFile as exc:
        raise AppError(415, "unsupported_file", str(exc)) from exc


async def _new_version(
    db: AsyncSession, actor: Actor, document: Document, *, filename: str, data: bytes, mime: str,
    version_label: str | None, effective_from: datetime | None, effective_until: datetime | None,
    change_notes: str | None,
) -> tuple[DocumentVersion, IngestionJob]:
    rel_path, sha = await save_bytes("knowledge", filename, data)
    dup = (await db.execute(select(DocumentVersion.version_label).where(
        DocumentVersion.document_id == document.id, DocumentVersion.file_sha256 == sha,
        DocumentVersion.lifecycle_status != Lifecycle.ARCHIVED))).scalar_one_or_none()
    if dup is not None:
        raise conflict(f"This file is identical to existing version {dup}", "duplicate_version")
    number = (await db.execute(select(func.coalesce(func.max(DocumentVersion.version_number), 0))
                               .where(DocumentVersion.document_id == document.id))).scalar_one() + 1
    if effective_from and effective_until and effective_until <= effective_from:
        raise bad_request("effective_until must be after effective_from")
    version = DocumentVersion(
        document_id=document.id, version_number=number, version_label=(version_label or f"{number}.0")[:20],
        lifecycle_status=Lifecycle.DRAFT, processing_status=ProcessingStatus.UPLOADED,
        original_filename=safe_filename(filename), mime_type=mime, file_path=rel_path, file_sha256=sha,
        file_size=len(data), effective_from=effective_from, effective_until=effective_until,
        change_notes=change_notes, created_by=actor.id,
    )
    db.add(version)
    await db.flush()
    job = IngestionJob(document_id=document.id, version_id=version.id, job_type="INGEST",
                       stages=initial_stages(), triggered_by=actor.id)
    db.add(job)
    await db.flush()
    return version, job


async def create_document(
    db: AsyncSession, actor: Actor, *, filename: str, data: bytes, title: str, doc_type: str,
    category_slug: str | None = None, audience: str = "PUBLIC", source_url: str | None = None,
    tags: list[str] | None = None, version_label: str | None = None, effective_from: datetime | None = None,
    effective_until: datetime | None = None, change_notes: str | None = None, requires_approval: bool | None = None,
    slug: str | None = None,
) -> tuple[Document, DocumentVersion, IngestionJob]:
    _require(actor, Perm.KNOWLEDGE_UPLOAD)
    doc_type = doc_type.upper()
    if doc_type not in DOC_TYPES:
        raise bad_request(f"doc_type must be one of {sorted(DOC_TYPES)}")
    if audience not in AUDIENCES:
        raise bad_request("audience must be PUBLIC or INTERNAL")
    title = title.strip()
    if not title:
        raise bad_request("title is required")
    mime = await _validate_upload(filename, data)
    category_id = None
    if category_slug:
        cat = (await db.execute(select(KnowledgeCategory).where(KnowledgeCategory.slug == category_slug))
               ).scalar_one_or_none()
        if cat is None:
            raise bad_request(f"Unknown category '{category_slug}'")
        category_id = cat.id
    document = Document(
        slug=await _unique_slug(db, slugify(slug or title)), title=title[:255], doc_type=doc_type,
        category_id=category_id, audience=audience, source_url=source_url, tags=tags or [],
        requires_approval=doc_type in APPROVAL_REQUIRED_TYPES if requires_approval is None else requires_approval,
        created_by=actor.id,
    )
    db.add(document)
    await db.flush()
    version, job = await _new_version(db, actor, document, filename=filename, data=data, mime=mime,
                                      version_label=version_label, effective_from=effective_from,
                                      effective_until=effective_until, change_notes=change_notes)
    await audit(db, actor, "knowledge.document_created", entity_type="document", entity_id=document.id,
                details={"title": document.title, "version": version.version_label, "sha256": version.file_sha256,
                         "doc_type": doc_type, "audience": audience})
    _emit_doc(db, "document.created", document.id, version.id)
    return document, version, job


async def add_version(
    db: AsyncSession, actor: Actor, document_id: str, *, filename: str, data: bytes,
    version_label: str | None = None, effective_from: datetime | None = None,
    effective_until: datetime | None = None, change_notes: str | None = None,
) -> tuple[DocumentVersion, IngestionJob]:
    _require(actor, Perm.KNOWLEDGE_UPLOAD)
    document = await db.get(Document, document_id)
    if document is None:
        raise not_found("Document")
    if document.status == "ARCHIVED":
        raise conflict("Document is archived")
    mime = await _validate_upload(filename, data)
    version, job = await _new_version(db, actor, document, filename=filename, data=data, mime=mime,
                                      version_label=version_label, effective_from=effective_from,
                                      effective_until=effective_until, change_notes=change_notes)
    await audit(db, actor, "knowledge.version_uploaded", entity_type="document_version", entity_id=version.id,
                details={"document_id": document.id, "version": version.version_label, "sha256": version.file_sha256})
    _emit_doc(db, "version.created", document.id, version.id)
    return version, job


async def _load(db: AsyncSession, version_id: str) -> tuple[DocumentVersion, Document]:
    version = await db.get(DocumentVersion, version_id)
    if version is None:
        raise not_found("Document version")
    document = await db.get(Document, version.document_id)
    assert document is not None
    return version, document


def _transition_error(version: DocumentVersion, action: str) -> AppError:
    return conflict(f"Cannot {action} a version in status {version.lifecycle_status}", "invalid_transition")


async def submit_for_review(db: AsyncSession, actor: Actor, version_id: str) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_EDIT)
    version, document = await _load(db, version_id)
    if version.lifecycle_status not in (Lifecycle.DRAFT, Lifecycle.REJECTED):
        raise _transition_error(version, "submit")
    version.lifecycle_status = Lifecycle.IN_REVIEW
    version.submitted_by = actor.id
    await audit(db, actor, "knowledge.submitted_for_review", entity_type="document_version", entity_id=version.id)
    _emit_doc(db, "version.updated", document.id, version.id, lifecycle_status=version.lifecycle_status)
    return version


async def approve(db: AsyncSession, actor: Actor, version_id: str, note: str | None = None) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_APPROVE)
    version, document = await _load(db, version_id)
    if version.lifecycle_status != Lifecycle.IN_REVIEW:
        raise _transition_error(version, "approve")
    if version.created_by == actor.id:
        raise forbidden("Four-eyes rule: you cannot approve a version you uploaded")
    if version.processing_status != ProcessingStatus.READY:
        raise conflict("Version must finish processing (READY) before approval", "not_ready")
    version.lifecycle_status = Lifecycle.APPROVED
    version.approved_by = actor.id
    version.approved_at = datetime.now(UTC)
    version.review_note = note
    await audit(db, actor, "knowledge.approved", entity_type="document_version", entity_id=version.id,
                reason=note, details={"document_id": document.id, "version": version.version_label})
    _emit_doc(db, "version.updated", document.id, version.id, lifecycle_status=version.lifecycle_status)
    return version


async def reject(db: AsyncSession, actor: Actor, version_id: str, note: str) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_APPROVE)
    version, document = await _load(db, version_id)
    if version.lifecycle_status != Lifecycle.IN_REVIEW:
        raise _transition_error(version, "reject")
    if not note or not note.strip():
        raise bad_request("A rejection note is required")
    version.lifecycle_status = Lifecycle.REJECTED
    version.review_note = note
    await audit(db, actor, "knowledge.rejected", entity_type="document_version", entity_id=version.id, reason=note)
    _emit_doc(db, "version.updated", document.id, version.id, lifecycle_status=version.lifecycle_status)
    return version


async def publish(db: AsyncSession, actor: Actor, version_id: str,
                  effective_from: datetime | None = None) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_PUBLISH)
    version, document = await _load(db, version_id)
    if document.status == "ARCHIVED":
        raise conflict("Document is archived")
    allowed_from = {Lifecycle.APPROVED} if document.requires_approval else {Lifecycle.APPROVED, Lifecycle.DRAFT}
    if version.lifecycle_status not in allowed_from:
        if document.requires_approval and version.lifecycle_status in (Lifecycle.DRAFT, Lifecycle.IN_REVIEW):
            raise conflict("This document type requires approval before publishing", "approval_required")
        raise _transition_error(version, "publish")
    if version.processing_status != ProcessingStatus.READY:
        raise conflict("Version must finish processing (READY) before publishing", "not_ready")
    now = datetime.now(UTC)
    start = effective_from or version.effective_from or now
    if version.effective_until and version.effective_until <= start:
        raise bad_request("effective_until must be after the effective start")

    previous = (await db.execute(select(DocumentVersion).where(
        DocumentVersion.document_id == document.id,
        DocumentVersion.lifecycle_status == Lifecycle.PUBLISHED,
        DocumentVersion.id != version.id,
    ))).scalars().all()
    for prev in previous:
        prev.lifecycle_status = Lifecycle.SUPERSEDED
        prev.effective_until = start if (prev.effective_until is None or prev.effective_until > start) \
            else prev.effective_until
    version.lifecycle_status = Lifecycle.PUBLISHED
    version.effective_from = start
    version.published_by = actor.id
    version.published_at = now
    document.published_version_id = version.id
    rev = await bump_revision(db)
    await audit(db, actor, "knowledge.published", entity_type="document_version", entity_id=version.id,
                details={"document_id": document.id, "version": version.version_label,
                         "effective_from": start.isoformat(), "superseded": [p.id for p in previous],
                         "knowledge_revision": rev})
    _emit_doc(db, "version.published", document.id, version.id, lifecycle_status=version.lifecycle_status)
    return version


async def unpublish(db: AsyncSession, actor: Actor, version_id: str, reason: str | None = None) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_PUBLISH)
    version, document = await _load(db, version_id)
    if version.lifecycle_status != Lifecycle.PUBLISHED:
        raise _transition_error(version, "unpublish")
    now = datetime.now(UTC)
    version.lifecycle_status = Lifecycle.APPROVED
    version.effective_until = now
    restored = None
    # Roll back to the version this one superseded (the latest superseded one).
    prev = (await db.execute(select(DocumentVersion).where(
        DocumentVersion.document_id == document.id, DocumentVersion.lifecycle_status == Lifecycle.SUPERSEDED,
    ).order_by(DocumentVersion.version_number.desc()).limit(1))).scalar_one_or_none()
    if prev is not None and prev.processing_status == ProcessingStatus.READY:
        prev.lifecycle_status = Lifecycle.PUBLISHED
        prev.effective_until = None
        restored = prev.id
    document.published_version_id = restored
    await bump_revision(db)
    await audit(db, actor, "knowledge.unpublished", entity_type="document_version", entity_id=version.id,
                reason=reason, details={"restored_version_id": restored})
    _emit_doc(db, "version.unpublished", document.id, version.id, restored_version_id=restored)
    return version


async def archive_document(db: AsyncSession, actor: Actor, document_id: str, reason: str | None = None) -> Document:
    _require(actor, Perm.KNOWLEDGE_ARCHIVE)
    document = await db.get(Document, document_id)
    if document is None:
        raise not_found("Document")
    if document.status == "ARCHIVED":
        return document
    now = datetime.now(UTC)
    versions = (await db.execute(select(DocumentVersion).where(DocumentVersion.document_id == document_id))
                ).scalars().all()
    for v in versions:
        if v.lifecycle_status in (Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED) and \
                (v.effective_until is None or v.effective_until > now):
            v.effective_until = now
        v.lifecycle_status = Lifecycle.ARCHIVED
        v.processing_status = ProcessingStatus.ARCHIVED
    document.status = "ARCHIVED"
    document.published_version_id = None
    await bump_revision(db)
    await audit(db, actor, "knowledge.document_archived", entity_type="document", entity_id=document.id,
                reason=reason)
    _emit_doc(db, "document.archived", document.id)
    return document


async def archive_version(db: AsyncSession, actor: Actor, version_id: str) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_ARCHIVE)
    version, document = await _load(db, version_id)
    if version.lifecycle_status == Lifecycle.PUBLISHED:
        raise conflict("Unpublish the version before archiving it", "published")
    was_live = version.lifecycle_status == Lifecycle.SUPERSEDED
    version.lifecycle_status = Lifecycle.ARCHIVED
    version.processing_status = ProcessingStatus.ARCHIVED
    if was_live:
        await bump_revision(db)
    await audit(db, actor, "knowledge.version_archived", entity_type="document_version", entity_id=version.id)
    _emit_doc(db, "version.updated", document.id, version.id, lifecycle_status=version.lifecycle_status)
    return version


async def update_document(db: AsyncSession, actor: Actor, document_id: str, **fields) -> Document:
    _require(actor, Perm.KNOWLEDGE_EDIT)
    document = await db.get(Document, document_id)
    if document is None:
        raise not_found("Document")
    changes = {}
    if "category_slug" in fields and fields["category_slug"] is not None:
        cat = (await db.execute(select(KnowledgeCategory).where(KnowledgeCategory.slug == fields["category_slug"]))
               ).scalar_one_or_none()
        if cat is None:
            raise bad_request("Unknown category")
        document.category_id = cat.id
        changes["category"] = cat.slug
    for key in ("title", "source_url", "tags", "audience", "requires_approval"):
        if key in fields and fields[key] is not None:
            if key == "audience" and fields[key] not in AUDIENCES:
                raise bad_request("audience must be PUBLIC or INTERNAL")
            setattr(document, key, fields[key])
            changes[key] = fields[key]
    if {"title", "audience", "category"} & changes.keys():
        await bump_revision(db)  # affects retrieval filters / citations
    await audit(db, actor, "knowledge.document_updated", entity_type="document", entity_id=document.id,
                details=changes)
    _emit_doc(db, "document.updated", document.id)
    return document


async def update_version(db: AsyncSession, actor: Actor, version_id: str, **fields) -> DocumentVersion:
    _require(actor, Perm.KNOWLEDGE_EDIT)
    version, document = await _load(db, version_id)
    if version.lifecycle_status in (Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED, Lifecycle.ARCHIVED):
        raise conflict("Published history is immutable; upload a new version instead", "immutable")
    for key in ("version_label", "effective_from", "effective_until", "change_notes"):
        if key in fields and fields[key] is not None:
            setattr(version, key, fields[key])
    if version.effective_from and version.effective_until and version.effective_until <= version.effective_from:
        raise bad_request("effective_until must be after effective_from")
    if version.lifecycle_status == Lifecycle.APPROVED:
        version.lifecycle_status = Lifecycle.DRAFT  # changing an approved version requires re-approval
        version.approved_by = None
    await audit(db, actor, "knowledge.version_updated", entity_type="document_version", entity_id=version.id,
                details={k: str(v) for k, v in fields.items() if v is not None})
    _emit_doc(db, "version.updated", document.id, version.id)
    return version


async def reindex_version(db: AsyncSession, actor: Actor, version_id: str) -> IngestionJob:
    _require(actor, Perm.KNOWLEDGE_REINDEX)
    version, document = await _load(db, version_id)
    if version.lifecycle_status == Lifecycle.ARCHIVED:
        raise conflict("Archived versions cannot be re-indexed")
    running = (await db.execute(select(IngestionJob.id).where(
        IngestionJob.version_id == version_id, IngestionJob.status.in_(["QUEUED", "RUNNING"])))).first()
    if running:
        raise conflict("A processing job is already queued for this version", "job_in_progress")
    job = IngestionJob(document_id=document.id, version_id=version.id, job_type="REINDEX",
                       stages=initial_stages(), triggered_by=actor.id)
    db.add(job)
    # A live version keeps serving its current chunks until the new ones are swapped in atomically.
    if version.lifecycle_status not in (Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED):
        version.processing_status = ProcessingStatus.UPLOADED
    await db.flush()
    await audit(db, actor, "knowledge.reindex_requested", entity_type="document_version", entity_id=version.id)
    _emit_doc(db, "job.created", document.id, version.id, job_id=job.id)
    return job


async def reindex_all(db: AsyncSession, actor: Actor) -> list[str]:
    """Re-embed every live version — required after changing the embedding model."""
    _require(actor, Perm.KNOWLEDGE_REINDEX)
    versions = (await db.execute(select(DocumentVersion).where(
        DocumentVersion.lifecycle_status.in_([Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED, Lifecycle.APPROVED,
                                              Lifecycle.IN_REVIEW, Lifecycle.DRAFT])))).scalars().all()
    jobs = []
    for v in versions:
        busy = (await db.execute(select(IngestionJob.id).where(
            IngestionJob.version_id == v.id, IngestionJob.status.in_(["QUEUED", "RUNNING"])))).first()
        if busy:
            continue
        job = IngestionJob(document_id=v.document_id, version_id=v.id, job_type="REINDEX",
                           stages=initial_stages(), triggered_by=actor.id)
        db.add(job)
        await db.flush()
        jobs.append(job.id)
    await audit(db, actor, "knowledge.reindex_all", details={"jobs": len(jobs)})
    return jobs


async def delete_version(db: AsyncSession, actor: Actor, version_id: str) -> None:
    """Hard-delete is only allowed for versions that were never approved or published."""
    _require(actor, Perm.KNOWLEDGE_ARCHIVE)
    version, document = await _load(db, version_id)
    if version.lifecycle_status not in (Lifecycle.DRAFT, Lifecycle.REJECTED) or version.approved_by:
        raise conflict("Only never-approved drafts can be deleted; archive instead", "not_deletable")
    chunk_ids = select(DocumentChunk.id).where(DocumentChunk.version_id == version_id)
    await db.execute(delete(DocumentEmbedding).where(DocumentEmbedding.chunk_id.in_(chunk_ids)))
    await db.execute(delete(DocumentChunk).where(DocumentChunk.version_id == version_id))
    await db.execute(delete(IngestionJob).where(IngestionJob.version_id == version_id))
    await db.delete(version)
    await audit(db, actor, "knowledge.version_deleted", entity_type="document_version", entity_id=version_id,
                details={"document_id": document.id, "version": version.version_label})
    _emit_doc(db, "version.deleted", document.id, version_id)
