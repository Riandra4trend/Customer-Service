"""CMS / knowledge management API + the read-only knowledge viewer behind citation links."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import actor_of, get_principal, require
from app.config import get_settings
from app.core.errors import bad_request, conflict, forbidden, not_found
from app.core.ratelimit import rate_limiter
from app.core.rbac import Perm
from app.core.security import Principal
from app.core.storage import resolve
from app.db.session import get_db
from app.domain.policy import DEFAULT_RULES, key_vertical, policy_label
from app.models import (
    Document,
    DocumentChunk,
    DocumentVersion,
    IngestionJob,
    KnowledgeCategory,
    Lifecycle,
    PolicyRuleSet,
    User,
)
from app.rag.retriever import retriever
from app.services import knowledge as ks
from app.services.audit import audit
from app.services.conversations import iso
from app.services.ingestion_worker import ingestion_worker

router = APIRouter(prefix="/api/cms", tags=["cms"])
public_router = APIRouter(prefix="/api/knowledge", tags=["knowledge"])


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise bad_request(f"Invalid date '{value}'") from exc
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def version_json(v: DocumentVersion, users: dict[str, str] | None = None) -> dict[str, Any]:
    users = users or {}
    now = datetime.now(UTC)
    live = (v.lifecycle_status in (Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED)
            and (v.effective_from is None or v.effective_from <= now)
            and (v.effective_until is None or now < v.effective_until))
    return {
        "id": v.id, "document_id": v.document_id, "version_number": v.version_number, "version_label": v.version_label,
        "lifecycle_status": v.lifecycle_status, "processing_status": v.processing_status, "is_active": live,
        "original_filename": v.original_filename, "mime_type": v.mime_type, "file_size": v.file_size,
        "file_sha256": v.file_sha256, "page_count": v.page_count, "ocr_used": v.ocr_used, "ocr_pages": v.ocr_pages,
        "extracted_chars": v.extracted_chars, "chunk_count": v.chunk_count, "embedding_model": v.embedding_model,
        "summary": v.summary, "detected_type": v.detected_type, "detected_domain": v.detected_domain,
        "warnings": v.warnings or [], "effective_from": iso(v.effective_from), "effective_until": iso(v.effective_until),
        "change_notes": v.change_notes, "review_note": v.review_note, "error": v.error,
        "created_by": users.get(v.created_by or "", v.created_by), "approved_by": users.get(v.approved_by or "",
                                                                                              v.approved_by),
        "approved_at": iso(v.approved_at), "published_by": users.get(v.published_by or "", v.published_by),
        "published_at": iso(v.published_at), "created_at": iso(v.created_at), "created_by_id": v.created_by,
    }


def job_json(j: IngestionJob) -> dict[str, Any]:
    return {"id": j.id, "document_id": j.document_id, "version_id": j.version_id, "job_type": j.job_type,
            "status": j.status, "stage": j.stage, "progress": j.progress, "stages": j.stages, "error": j.error,
            "attempts": j.attempts, "created_at": iso(j.created_at), "started_at": iso(j.started_at),
            "finished_at": iso(j.finished_at)}


async def _user_names(db: AsyncSession, ids: set[str]) -> dict[str, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u.name for u in (await db.execute(select(User).where(User.id.in_(ids)))).scalars()}


async def _commit_and_notify(db: AsyncSession) -> None:
    await db.commit()
    ingestion_worker.notify()


# ------------------------------------------------------------------------------------------------
# Categories
# ------------------------------------------------------------------------------------------------
@router.get("/categories")
async def categories(principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(KnowledgeCategory).order_by(KnowledgeCategory.name))).scalars().all()
    counts = dict((await db.execute(select(Document.category_id, func.count()).where(Document.status == "ACTIVE")
                                    .group_by(Document.category_id))).all())
    return {"categories": [{"id": c.id, "slug": c.slug, "name": c.name, "domain": c.domain,
                            "description": c.description, "document_count": counts.get(c.id, 0)} for c in rows]}


class CategoryIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    domain: str = Field(pattern="^(refund|delivery|payment|voucher|cancellation|account|general)$")
    description: str | None = Field(default=None, max_length=255)


@router.post("/categories")
async def create_category(body: CategoryIn, principal: Principal = Depends(require(Perm.KNOWLEDGE_EDIT)),
                          db: AsyncSession = Depends(get_db)):
    slug = ks.slugify(body.name)
    if (await db.execute(select(KnowledgeCategory).where(KnowledgeCategory.slug == slug))).first():
        raise conflict("Category already exists")
    cat = KnowledgeCategory(slug=slug, name=body.name, domain=body.domain, description=body.description)
    db.add(cat)
    await db.flush()
    await audit(db, actor_of(principal), "knowledge.category_created", entity_type="category", entity_id=cat.id)
    return {"id": cat.id, "slug": cat.slug}


# ------------------------------------------------------------------------------------------------
# Documents
# ------------------------------------------------------------------------------------------------
@router.get("/documents")
async def list_documents(
    q: str | None = Query(None, max_length=120), doc_type: str | None = None, status: str | None = None,
    category: str | None = None, audience: str | None = None,
    principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)), db: AsyncSession = Depends(get_db),
):
    stmt = select(Document, KnowledgeCategory).outerjoin(KnowledgeCategory, Document.category_id == KnowledgeCategory.id)
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(Document.title.ilike(like), Document.slug.ilike(like)))
    if doc_type:
        stmt = stmt.where(Document.doc_type == doc_type.upper())
    if status in ("ACTIVE", "ARCHIVED"):
        stmt = stmt.where(Document.status == status)
    if category:
        stmt = stmt.where(KnowledgeCategory.slug == category)
    if audience in ("PUBLIC", "INTERNAL"):
        stmt = stmt.where(Document.audience == audience)
    rows = (await db.execute(stmt.order_by(Document.updated_at.desc()).limit(500))).all()
    doc_ids = [d.id for d, _ in rows]
    versions: dict[str, list[DocumentVersion]] = {}
    if doc_ids:
        for v in (await db.execute(select(DocumentVersion).where(DocumentVersion.document_id.in_(doc_ids))
                                   .order_by(DocumentVersion.version_number))).scalars():
            versions.setdefault(v.document_id, []).append(v)
    out = []
    for d, cat in rows:
        vs = versions.get(d.id, [])
        latest = vs[-1] if vs else None
        published = next((v for v in vs if v.id == d.published_version_id), None)
        pending_review = sum(1 for v in vs if v.lifecycle_status == Lifecycle.IN_REVIEW)
        out.append({
            "id": d.id, "slug": d.slug, "title": d.title, "doc_type": d.doc_type, "audience": d.audience,
            "status": d.status, "requires_approval": d.requires_approval, "tags": d.tags, "source_url": d.source_url,
            "category": {"slug": cat.slug, "name": cat.name, "domain": cat.domain} if cat else None,
            "version_count": len(vs), "pending_review": pending_review,
            "published_version": version_json(published) if published else None,
            "latest_version": version_json(latest) if latest else None, "updated_at": iso(d.updated_at),
        })
    return {"documents": out}


@router.post("/documents")
async def upload_document(
    file: UploadFile = File(...), title: str = Form(..., max_length=255), doc_type: str = Form(...),
    category: str | None = Form(None), audience: str = Form("PUBLIC"), source_url: str | None = Form(None),
    tags: str | None = Form(None), version_label: str | None = Form(None), effective_from: str | None = Form(None),
    effective_until: str | None = Form(None), change_notes: str | None = Form(None),
    principal: Principal = Depends(require(Perm.KNOWLEDGE_UPLOAD)), db: AsyncSession = Depends(get_db),
):
    s = get_settings()
    await rate_limiter.enforce(f"upload:{principal.user_id}", s.rate_limit_upload_per_minute)
    data = await file.read(s.max_upload_mb * 1024 * 1024 + 1)
    doc, version, job = await ks.create_document(
        db, actor_of(principal), filename=file.filename or "upload", data=data, title=title, doc_type=doc_type,
        category_slug=category or None, audience=audience, source_url=source_url or None,
        tags=[t.strip() for t in (tags or "").split(",") if t.strip()][:20], version_label=version_label or None,
        effective_from=_parse_dt(effective_from), effective_until=_parse_dt(effective_until),
        change_notes=change_notes or None)
    await _commit_and_notify(db)
    return {"document_id": doc.id, "version": version_json(version), "job": job_json(job)}


@router.get("/documents/{document_id}")
async def get_document(document_id: str, principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)),
                       db: AsyncSession = Depends(get_db)):
    d = await db.get(Document, document_id)
    if d is None:
        raise not_found("Document")
    cat = await db.get(KnowledgeCategory, d.category_id) if d.category_id else None
    vs = (await db.execute(select(DocumentVersion).where(DocumentVersion.document_id == d.id)
                           .order_by(DocumentVersion.version_number.desc()))).scalars().all()
    jobs = (await db.execute(select(IngestionJob).where(IngestionJob.document_id == d.id)
                             .order_by(IngestionJob.created_at.desc()).limit(20))).scalars().all()
    users = await _user_names(db, {x for v in vs for x in (v.created_by, v.approved_by, v.published_by) if x})
    return {"document": {"id": d.id, "slug": d.slug, "title": d.title, "doc_type": d.doc_type, "audience": d.audience,
                         "status": d.status, "requires_approval": d.requires_approval, "tags": d.tags,
                         "source_url": d.source_url, "published_version_id": d.published_version_id,
                         "category": {"slug": cat.slug, "name": cat.name} if cat else None,
                         "created_at": iso(d.created_at)},
            "versions": [version_json(v, users) for v in vs], "jobs": [job_json(j) for j in jobs],
            "can": {"upload": principal.can(Perm.KNOWLEDGE_UPLOAD), "edit": principal.can(Perm.KNOWLEDGE_EDIT),
                    "approve": principal.can(Perm.KNOWLEDGE_APPROVE), "publish": principal.can(Perm.KNOWLEDGE_PUBLISH),
                    "archive": principal.can(Perm.KNOWLEDGE_ARCHIVE), "reindex": principal.can(Perm.KNOWLEDGE_REINDEX)}}


class DocumentPatch(BaseModel):
    title: str | None = Field(default=None, max_length=255)
    source_url: str | None = Field(default=None, max_length=500)
    tags: list[str] | None = None
    audience: str | None = None
    category_slug: str | None = None
    requires_approval: bool | None = None


@router.patch("/documents/{document_id}")
async def patch_document(document_id: str, body: DocumentPatch,
                         principal: Principal = Depends(require(Perm.KNOWLEDGE_EDIT)), db: AsyncSession = Depends(get_db)):
    await ks.update_document(db, actor_of(principal), document_id, **body.model_dump())
    return {"ok": True}


@router.post("/documents/{document_id}/versions")
async def upload_version(
    document_id: str, file: UploadFile = File(...), version_label: str | None = Form(None),
    effective_from: str | None = Form(None), effective_until: str | None = Form(None),
    change_notes: str | None = Form(None),
    principal: Principal = Depends(require(Perm.KNOWLEDGE_UPLOAD)), db: AsyncSession = Depends(get_db),
):
    s = get_settings()
    await rate_limiter.enforce(f"upload:{principal.user_id}", s.rate_limit_upload_per_minute)
    data = await file.read(s.max_upload_mb * 1024 * 1024 + 1)
    version, job = await ks.add_version(db, actor_of(principal), document_id, filename=file.filename or "upload",
                                        data=data, version_label=version_label or None,
                                        effective_from=_parse_dt(effective_from),
                                        effective_until=_parse_dt(effective_until), change_notes=change_notes or None)
    await _commit_and_notify(db)
    return {"version": version_json(version), "job": job_json(job)}


class ReasonIn(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


@router.post("/documents/{document_id}/archive")
async def archive_document(document_id: str, body: ReasonIn,
                           principal: Principal = Depends(require(Perm.KNOWLEDGE_ARCHIVE)),
                           db: AsyncSession = Depends(get_db)):
    await ks.archive_document(db, actor_of(principal), document_id, body.reason)
    return {"ok": True}


# ------------------------------------------------------------------------------------------------
# Versions & workflow
# ------------------------------------------------------------------------------------------------
class VersionPatch(BaseModel):
    version_label: str | None = Field(default=None, max_length=20)
    effective_from: str | None = None
    effective_until: str | None = None
    change_notes: str | None = Field(default=None, max_length=2000)


@router.patch("/versions/{version_id}")
async def patch_version(version_id: str, body: VersionPatch,
                        principal: Principal = Depends(require(Perm.KNOWLEDGE_EDIT)), db: AsyncSession = Depends(get_db)):
    v = await ks.update_version(db, actor_of(principal), version_id, version_label=body.version_label,
                                effective_from=_parse_dt(body.effective_from),
                                effective_until=_parse_dt(body.effective_until), change_notes=body.change_notes)
    return {"version": version_json(v)}


class ReviewIn(BaseModel):
    note: str | None = Field(default=None, max_length=2000)
    effective_from: str | None = None


@router.post("/versions/{version_id}/{action}")
async def version_action(version_id: str, action: str, body: ReviewIn | None = None,
                         principal: Principal = Depends(get_principal), db: AsyncSession = Depends(get_db)):
    actor = actor_of(principal)
    body = body or ReviewIn()
    if action == "submit":
        v = await ks.submit_for_review(db, actor, version_id)
    elif action == "approve":
        v = await ks.approve(db, actor, version_id, body.note)
    elif action == "reject":
        v = await ks.reject(db, actor, version_id, body.note or "")
    elif action == "publish":
        v = await ks.publish(db, actor, version_id, _parse_dt(body.effective_from))
    elif action == "unpublish":
        v = await ks.unpublish(db, actor, version_id, body.note)
    elif action == "archive":
        v = await ks.archive_version(db, actor, version_id)
    elif action == "reindex":
        job = await ks.reindex_version(db, actor, version_id)
        await _commit_and_notify(db)
        return {"job": job_json(job)}
    else:
        raise not_found("Action")
    return {"version": version_json(v)}


@router.delete("/versions/{version_id}")
async def delete_version(version_id: str, principal: Principal = Depends(require(Perm.KNOWLEDGE_ARCHIVE)),
                         db: AsyncSession = Depends(get_db)):
    await ks.delete_version(db, actor_of(principal), version_id)
    return {"ok": True}


@router.get("/versions/{version_id}/chunks")
async def version_chunks(version_id: str, limit: int = Query(50, le=500), offset: int = Query(0, ge=0),
                         principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)),
                         db: AsyncSession = Depends(get_db)):
    total = (await db.execute(select(func.count()).select_from(DocumentChunk)
                              .where(DocumentChunk.version_id == version_id))).scalar_one()
    rows = (await db.execute(select(DocumentChunk).where(DocumentChunk.version_id == version_id)
                             .order_by(DocumentChunk.chunk_index).offset(offset).limit(limit))).scalars().all()
    return {"total": total, "chunks": [{"id": c.id, "index": c.chunk_index, "heading": c.heading,
                                        "section_path": c.section_path, "page_start": c.page_start,
                                        "page_end": c.page_end, "token_count": c.token_count, "flagged": c.flagged,
                                        "text": c.text} for c in rows]}


@router.get("/versions/{version_id}/file")
async def version_file(version_id: str, principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)),
                       db: AsyncSession = Depends(get_db)):
    v = await db.get(DocumentVersion, version_id)
    if v is None:
        raise not_found("Version")
    return FileResponse(resolve(v.file_path), media_type=v.mime_type, filename=v.original_filename)


# ------------------------------------------------------------------------------------------------
# Jobs, re-index, retrieval console
# ------------------------------------------------------------------------------------------------
@router.get("/jobs")
async def jobs(status: str | None = None, principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)),
               db: AsyncSession = Depends(get_db)):
    stmt = select(IngestionJob, Document.title).join(Document, Document.id == IngestionJob.document_id)
    if status:
        stmt = stmt.where(IngestionJob.status == status.upper())
    rows = (await db.execute(stmt.order_by(IngestionJob.created_at.desc()).limit(100))).all()
    return {"jobs": [job_json(j) | {"document_title": t} for j, t in rows]}


@router.get("/jobs/{job_id}")
async def job(job_id: str, principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)),
              db: AsyncSession = Depends(get_db)):
    j = await db.get(IngestionJob, job_id)
    if j is None:
        raise not_found("Job")
    return job_json(j)


@router.post("/reindex-all")
async def reindex_all(principal: Principal = Depends(require(Perm.KNOWLEDGE_REINDEX)),
                      db: AsyncSession = Depends(get_db)):
    jobs_ = await ks.reindex_all(db, actor_of(principal))
    await _commit_and_notify(db)
    return {"jobs": jobs_}


class SearchIn(BaseModel):
    query: str = Field(min_length=2, max_length=300)
    include_internal: bool = False
    include_historical: bool = False
    top_k: int = Field(default=5, ge=1, le=10)


@router.post("/search")
async def search(body: SearchIn, principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)),
                 db: AsyncSession = Depends(get_db)):
    audiences = frozenset({"PUBLIC", "INTERNAL"}) if body.include_internal else frozenset({"PUBLIC"})
    res = await retriever.search(db, body.query, audiences=audiences, top_k=body.top_k,
                                 include_historical=body.include_historical)
    return {"query": body.query, "latency_ms": res.latency_ms, "degraded": res.degraded, "error": res.error,
            "results": [c.citation() | {"text": c.meta.text, "vector_score": c.vector_score,
                                        "keyword_score": round(c.keyword_score, 3), "lifecycle": c.meta.lifecycle}
                        for c in res.chunks]}


# ------------------------------------------------------------------------------------------------
# Policy rule sets (deterministic engine parameters)
# ------------------------------------------------------------------------------------------------
def rules_json(r: PolicyRuleSet) -> dict[str, Any]:
    return {"id": r.id, "policy_key": r.policy_key, "version_label": r.version_label, "status": r.status,
            # vertical of the rule set (refund_food / cancellation_food = FOOD) and its audit label
            "vertical": key_vertical(r.policy_key), "label": policy_label(r.policy_key, r.version_label),
            "rules": r.rules, "linked_document_slug": r.linked_document_slug, "created_by": r.created_by,
            "approved_by": r.approved_by, "effective_from": iso(r.effective_from), "created_at": iso(r.created_at)}


@router.get("/policies")
async def policies(principal: Principal = Depends(require(Perm.KNOWLEDGE_READ)), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(PolicyRuleSet).order_by(PolicyRuleSet.policy_key,
                                                            PolicyRuleSet.created_at.desc()))).scalars().all()
    return {"policies": [rules_json(r) for r in rows]}


class RulesIn(BaseModel):
    # market + shared keys, and the food rule sets (SPEC v2 §4)
    policy_key: str = Field(pattern="^(refund|cancellation|payment|refund_food|cancellation_food)$")
    version_label: str = Field(min_length=1, max_length=20)
    rules: dict[str, Any]
    linked_document_slug: str | None = Field(default=None, max_length=120)


@router.post("/policies")
async def create_policy(body: RulesIn, principal: Principal = Depends(require(Perm.POLICY_RULES_MANAGE)),
                        db: AsyncSession = Depends(get_db)):
    unknown = set(body.rules) - set(DEFAULT_RULES[body.policy_key])
    if unknown:
        raise bad_request(f"Unknown rule keys: {sorted(unknown)}")
    for k, v in body.rules.items():
        expected = type(DEFAULT_RULES[body.policy_key][k])
        if not isinstance(v, expected) or isinstance(v, bool) != (expected is bool):
            raise bad_request(f"Rule '{k}' must be of type {expected.__name__}")
    if (await db.execute(select(PolicyRuleSet).where(PolicyRuleSet.policy_key == body.policy_key,
                                                     PolicyRuleSet.version_label == body.version_label))).first():
        raise conflict("That version label already exists")
    row = PolicyRuleSet(policy_key=body.policy_key, version_label=body.version_label, status="DRAFT",
                        rules=body.rules, linked_document_slug=body.linked_document_slug, created_by=principal.user_id)
    db.add(row)
    await db.flush()
    await audit(db, actor_of(principal), "policy_rules.created", entity_type="policy_rule_set", entity_id=row.id,
                details={"policy_key": row.policy_key, "version": row.version_label, "rules": body.rules})
    return rules_json(row)


@router.post("/policies/{rules_id}/activate")
async def activate_policy(rules_id: str, principal: Principal = Depends(require(Perm.KNOWLEDGE_APPROVE)),
                          db: AsyncSession = Depends(get_db)):
    row = await db.get(PolicyRuleSet, rules_id)
    if row is None:
        raise not_found("Policy rule set")
    if row.created_by == principal.user_id:
        raise forbidden("Four-eyes rule: you cannot activate rules you created")
    for other in (await db.execute(select(PolicyRuleSet).where(PolicyRuleSet.policy_key == row.policy_key,
                                                               PolicyRuleSet.status == "ACTIVE"))).scalars():
        other.status = "INACTIVE"
    row.status = "ACTIVE"
    row.approved_by = principal.user_id
    row.effective_from = datetime.now(UTC)
    await audit(db, actor_of(principal), "policy_rules.activated", entity_type="policy_rule_set", entity_id=row.id,
                policy_version=policy_label(row.policy_key, row.version_label),
                details={"policy_key": row.policy_key, "version": row.version_label})
    return rules_json(row)


# ------------------------------------------------------------------------------------------------
# Knowledge viewer (citation "View document")
# ------------------------------------------------------------------------------------------------
@public_router.get("/versions/{version_id}")
async def view_version(version_id: str, principal: Principal = Depends(get_principal),
                       db: AsyncSession = Depends(get_db)):
    v = await db.get(DocumentVersion, version_id)
    if v is None:
        raise not_found("Document")
    d = await db.get(Document, v.document_id)
    assert d is not None
    staff = principal.can(Perm.KNOWLEDGE_READ)
    live = v.lifecycle_status in (Lifecycle.PUBLISHED, Lifecycle.SUPERSEDED)
    if not staff and (d.audience != "PUBLIC" or not live or d.status != "ACTIVE"):
        raise not_found("Document")  # customers only ever see public, published knowledge
    chunks = (await db.execute(select(DocumentChunk).where(DocumentChunk.version_id == v.id)
                               .order_by(DocumentChunk.chunk_index))).scalars().all()
    return {"document_id": d.id, "title": d.title, "doc_type": d.doc_type, "version": v.version_label,
            "lifecycle_status": v.lifecycle_status, "effective_from": iso(v.effective_from),
            "effective_until": iso(v.effective_until), "source_url": d.source_url,
            "sections": [{"chunk_id": c.id, "heading": c.heading, "section_path": c.section_path,
                          "page": c.page_start, "text": c.text} for c in chunks if not (c.flagged and not staff)]}

