/**
 * CMS payload types, copied from contract/cms.md section 2 (exact backend field names).
 * Shared primitives (DocType, lifecycle) come from lib/api so badges and labels stay consistent.
 */
import type { DocType, ISODateTime, KnowledgeLifecycle } from '../../lib/api';

export type { DocType, KnowledgeLifecycle };
export type LifecycleStatus = KnowledgeLifecycle;

export const DOC_TYPES: readonly DocType[] = ['POLICY', 'SOP', 'TNC', 'FAQ', 'GUIDE'];
/** Types that default to requires_approval=true (app/services/knowledge.py:42). */
export const APPROVAL_REQUIRED_TYPES: readonly DocType[] = ['POLICY', 'TNC', 'SOP'];

export type Audience = 'PUBLIC' | 'INTERNAL';
export type DocumentStatus = 'ACTIVE' | 'ARCHIVED';

export type KnowledgeDomain = 'refund' | 'delivery' | 'payment' | 'voucher' | 'cancellation' | 'account' | 'general';
export const KNOWLEDGE_DOMAINS: readonly KnowledgeDomain[] = [
  'refund',
  'delivery',
  'payment',
  'voucher',
  'cancellation',
  'account',
  'general',
];

export const LIFECYCLES: readonly LifecycleStatus[] = [
  'DRAFT',
  'IN_REVIEW',
  'APPROVED',
  'PUBLISHED',
  'SUPERSEDED',
  'REJECTED',
  'ARCHIVED',
];

export type ProcessingStatus =
  | 'UPLOADED'
  | 'PROCESSING'
  | 'OCR_PROCESSING'
  | 'CHUNKING'
  | 'EMBEDDING'
  | 'INDEXING'
  | 'READY'
  | 'FAILED'
  | 'ARCHIVED';

/** Processing states that mean "the pipeline is still working on it". */
export const IN_PROGRESS_PROCESSING: readonly ProcessingStatus[] = [
  'UPLOADED',
  'PROCESSING',
  'OCR_PROCESSING',
  'CHUNKING',
  'EMBEDDING',
  'INDEXING',
];

export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.md', '.txt', '.csv', '.png', '.jpg', '.jpeg', '.webp'] as const;
/** config.max_upload_mb default; the server stays the authority (its 413 message carries the real limit). */
export const MAX_UPLOAD_MB = 25;

export type JobType = 'INGEST' | 'REINDEX';
export type JobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
export const JOB_STATUSES: readonly JobStatus[] = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED'];

export type JobStageKey = 'upload' | 'scan' | 'extract' | 'ocr' | 'metadata' | 'chunking' | 'embedding' | 'indexing';
export const JOB_STAGE_KEYS: readonly JobStageKey[] = [
  'upload',
  'scan',
  'extract',
  'ocr',
  'metadata',
  'chunking',
  'embedding',
  'indexing',
];
export type JobStageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

export type VersionAction = 'submit' | 'approve' | 'reject' | 'publish' | 'unpublish' | 'archive' | 'reindex';

export type PolicyKey = 'refund' | 'cancellation' | 'payment';
export const POLICY_KEYS: readonly PolicyKey[] = ['refund', 'cancellation', 'payment'];
export type PolicyRuleSetStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE';

export interface OkResponse {
  ok: true;
}

// ----- Categories -----
export interface KnowledgeCategory {
  id: string;
  slug: string;
  name: string;
  domain: KnowledgeDomain;
  description: string | null;
  document_count: number;
}
export interface CategoriesResponse {
  categories: KnowledgeCategory[];
}
export interface CreateCategoryRequest {
  name: string;
  domain: KnowledgeDomain;
  description?: string | null;
}
export interface CreateCategoryResponse {
  id: string;
  slug: string;
}

// ----- Versions and jobs -----
export interface DocumentVersion {
  id: string;
  document_id: string;
  version_number: number;
  version_label: string;
  lifecycle_status: LifecycleStatus;
  processing_status: ProcessingStatus;
  is_active: boolean;
  original_filename: string;
  mime_type: string;
  file_size: number;
  file_sha256: string;
  page_count: number | null;
  ocr_used: boolean;
  ocr_pages: number;
  extracted_chars: number;
  chunk_count: number;
  embedding_model: string | null;
  summary: string | null;
  detected_type: DocType | null;
  detected_domain: KnowledgeDomain | null;
  warnings: string[];
  effective_from: ISODateTime | null;
  effective_until: ISODateTime | null;
  change_notes: string | null;
  review_note: string | null;
  error: string | null;
  /** Display name in GET /documents/{id}; raw user id everywhere else. */
  created_by: string | null;
  approved_by: string | null;
  approved_at: ISODateTime | null;
  published_by: string | null;
  published_at: ISODateTime | null;
  created_at: ISODateTime;
  /** Always the raw uploader id: use it for four-eyes gating. */
  created_by_id: string | null;
}

export interface JobStage {
  key: JobStageKey;
  label: string;
  status: JobStageStatus;
  detail: string | null;
  at: ISODateTime | null;
}

export interface IngestionJob {
  id: string;
  document_id: string;
  version_id: string;
  job_type: JobType;
  status: JobStatus;
  stage: ProcessingStatus;
  progress: number;
  stages: JobStage[];
  error: string | null;
  attempts: number;
  created_at: ISODateTime;
  started_at: ISODateTime | null;
  finished_at: ISODateTime | null;
}
export interface JobListItem extends IngestionJob {
  document_title: string;
}
export interface JobsResponse {
  jobs: JobListItem[];
}
export interface ReindexAllResponse {
  jobs: string[];
}

// ----- Documents -----
export interface DocumentCategoryRef {
  slug: string;
  name: string;
  domain?: KnowledgeDomain;
}

export interface DocumentListItem {
  id: string;
  slug: string;
  title: string;
  doc_type: DocType;
  audience: Audience;
  status: DocumentStatus;
  requires_approval: boolean;
  tags: string[];
  source_url: string | null;
  category: DocumentCategoryRef | null;
  version_count: number;
  pending_review: number;
  published_version: DocumentVersion | null;
  latest_version: DocumentVersion | null;
  updated_at: ISODateTime;
}
export interface DocumentListResponse {
  documents: DocumentListItem[];
}
export interface DocumentListQuery {
  q?: string;
  doc_type?: DocType;
  status?: DocumentStatus;
  category?: string;
  audience?: Audience;
}

export interface DocumentDetail {
  id: string;
  slug: string;
  title: string;
  doc_type: DocType;
  audience: Audience;
  status: DocumentStatus;
  requires_approval: boolean;
  tags: string[];
  source_url: string | null;
  published_version_id: string | null;
  category: { slug: string; name: string } | null;
  created_at: ISODateTime;
}
export interface DocumentCapabilities {
  upload: boolean;
  edit: boolean;
  approve: boolean;
  publish: boolean;
  archive: boolean;
  reindex: boolean;
}
export interface DocumentDetailResponse {
  document: DocumentDetail;
  versions: DocumentVersion[];
  jobs: IngestionJob[];
  can: DocumentCapabilities;
}

export interface UploadDocumentResponse {
  document_id: string;
  version: DocumentVersion;
  job: IngestionJob;
}
export interface UploadVersionResponse {
  version: DocumentVersion;
  job: IngestionJob;
}

export interface DocumentPatchRequest {
  title?: string;
  source_url?: string;
  tags?: string[];
  audience?: Audience;
  category_slug?: string;
  requires_approval?: boolean;
}
export interface ArchiveDocumentRequest {
  reason?: string | null;
}
export interface VersionPatchRequest {
  version_label?: string;
  effective_from?: ISODateTime;
  effective_until?: ISODateTime;
  change_notes?: string;
}
export interface VersionActionRequest {
  note?: string | null;
  effective_from?: ISODateTime | null;
}
export interface VersionResponse {
  version: DocumentVersion;
}
export interface ReindexVersionResponse {
  job: IngestionJob;
}

// ----- Chunks -----
export interface DocumentChunk {
  id: string;
  index: number;
  heading: string | null;
  section_path: string | null;
  page_start: number | null;
  page_end: number | null;
  token_count: number;
  flagged: boolean;
  text: string;
}
export interface ChunksResponse {
  total: number;
  chunks: DocumentChunk[];
}

// ----- Retrieval console -----
export interface SearchRequest {
  query: string;
  include_internal: boolean;
  include_historical: boolean;
  top_k: number;
}
export interface SearchResult {
  ref: string;
  document_id: string;
  version_id: string;
  chunk_id: string;
  title: string;
  version: string;
  doc_type: DocType;
  section: string | null;
  page: number | string | null;
  source_url: string | null;
  effective_from: ISODateTime | null;
  snippet: string;
  score: number;
  text: string;
  vector_score: number | null;
  keyword_score: number;
  lifecycle: 'PUBLISHED' | 'SUPERSEDED';
}
export interface SearchResponse {
  query: string;
  latency_ms: number;
  degraded: boolean;
  error: string | null;
  results: SearchResult[];
}

// ----- Policy rule sets (spec section 2: marketplace refund, cancellation and payment rules) -----
export type RefundReason = 'WRONG_ITEM' | 'MISSING_ITEM' | 'DAMAGED_ITEM' | 'NOT_AS_DESCRIBED' | 'NOT_RECEIVED';
export const REFUND_REASONS: readonly RefundReason[] = [
  'WRONG_ITEM',
  'MISSING_ITEM',
  'DAMAGED_ITEM',
  'NOT_AS_DESCRIBED',
  'NOT_RECEIVED',
];

/** Order statuses the cancellation rules can name (Order.status). */
export type PolicyOrderStatus =
  | 'AWAITING_PAYMENT'
  | 'PAID'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED';
export const POLICY_ORDER_STATUSES: readonly PolicyOrderStatus[] = [
  'AWAITING_PAYMENT',
  'PAID',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
];

export interface RefundRules {
  /** Hours after delivery during which a complaint can be filed, per reason. */
  claim_window_hours: Record<RefundReason, number>;
  auto_approve_max_amount: number;
  photo_required_above: number;
  high_value_order_threshold: number;
  max_claims_per_order: number;
  not_received_include_fees: boolean;
  /** Hours past the estimated arrival after which a shipped parcel counts as late (lost-parcel check). */
  late_shipment_hours: number;
}
export interface CancellationRules {
  free_cancel_statuses: PolicyOrderStatus[];
  /** Minutes after the seller starts packing during which the customer may still cancel. */
  processing_grace_minutes: number;
  non_cancellable_statuses: PolicyOrderStatus[];
}
export interface PaymentRules {
  duplicate_window_minutes: number;
  duplicate_auto_reverse_max: number;
}
export interface PolicyRulesByKey {
  refund: RefundRules;
  cancellation: CancellationRules;
  payment: PaymentRules;
}

export interface PolicyRuleSet {
  id: string;
  policy_key: PolicyKey;
  version_label: string;
  status: PolicyRuleSetStatus;
  /** Only the overrides; effective = {...DEFAULT_RULES[key], ...rules} (shallow). */
  rules: Record<string, unknown>;
  linked_document_slug: string | null;
  created_by: string | null;
  approved_by: string | null;
  effective_from: ISODateTime;
  created_at: ISODateTime;
}
export interface PoliciesResponse {
  policies: PolicyRuleSet[];
}
export interface CreatePolicyRequest {
  policy_key: PolicyKey;
  version_label: string;
  rules: Record<string, unknown>;
  linked_document_slug?: string | null;
}

// ----- System info (GET /api/ops/system, any staff) -----
export interface SystemInfo {
  env: string;
  embeddings: string;
  ocr: string;
  knowledge_revision: number;
}
