/**
 * CMS data layer: typed fetchers, the query-key factory and TanStack Query hooks (contract/cms.md 1).
 * Kept free of UI imports: navBadge.ts (loaded eagerly by the staff shell) uses the documents query.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch, uploadWithProgress, type UploadProgress } from '../../lib/api';
import { rememberPeople } from './people';
import { IN_PROGRESS_PROCESSING } from './types';
import type {
  ArchiveDocumentRequest,
  CategoriesResponse,
  ChunksResponse,
  CreateCategoryRequest,
  CreateCategoryResponse,
  CreatePolicyRequest,
  DocumentChunk,
  DocumentDetailResponse,
  DocumentListQuery,
  DocumentListResponse,
  DocumentPatchRequest,
  DocumentVersion,
  JobsResponse,
  JobStatus,
  OkResponse,
  PoliciesResponse,
  PolicyRuleSet,
  ReindexAllResponse,
  ReindexVersionResponse,
  SearchRequest,
  SearchResponse,
  SystemInfo,
  UploadDocumentResponse,
  UploadVersionResponse,
  VersionActionRequest,
  VersionPatchRequest,
  VersionResponse,
} from './types';

export const cmsKeys = {
  all: ['cms'] as const,
  documents: () => ['cms', 'documents'] as const,
  documentList: (q: DocumentListQuery) => ['cms', 'documents', q] as const,
  details: () => ['cms', 'document'] as const,
  document: (id: string) => ['cms', 'document', id] as const,
  chunks: (versionId: string) => ['cms', 'chunks', versionId] as const,
  categories: () => ['cms', 'categories'] as const,
  jobs: () => ['cms', 'jobs'] as const,
  jobList: (status: JobStatus | null) => ['cms', 'jobs', status ?? 'ALL'] as const,
  policies: () => ['cms', 'policies'] as const,
  system: () => ['cms', 'system'] as const,
  search: (req: SearchRequest) => ['cms', 'search', req] as const,
};

/** The query the library, the review queue and the nav badge share (active documents). */
export const ACTIVE_DOCUMENTS: DocumentListQuery = { status: 'ACTIVE' };

const enc = encodeURIComponent;

// ---------------------------------------------------------------------------------------------
// Fetchers
// ---------------------------------------------------------------------------------------------

export function fetchDocuments(q: DocumentListQuery, signal?: AbortSignal): Promise<DocumentListResponse> {
  return apiFetch<DocumentListResponse>('/api/cms/documents', { query: { ...q }, signal });
}

export async function fetchDocument(id: string, signal?: AbortSignal): Promise<DocumentDetailResponse> {
  const res = await apiFetch<DocumentDetailResponse>(`/api/cms/documents/${enc(id)}`, { signal });
  rememberPeople(res);
  return res;
}

/** Every chunk of a version, in pages of 500 (the server maximum); versions rarely exceed one page. */
export async function fetchAllChunks(versionId: string, signal?: AbortSignal): Promise<ChunksResponse> {
  const chunks: DocumentChunk[] = [];
  let total = 0;
  const limit = 500;
  for (let offset = 0; offset < 20_000; offset += limit) {
    const page = await apiFetch<ChunksResponse>(`/api/cms/versions/${enc(versionId)}/chunks`, { query: { limit, offset }, signal });
    total = page.total;
    chunks.push(...page.chunks);
    if (page.chunks.length < limit || chunks.length >= total) break;
  }
  return { total, chunks };
}

/**
 * The review queue needs one detail call per document with pending versions (no queue endpoint, contract
 * 6 Q4): at most 4 run at once.
 */
const MAX_PARALLEL_DETAILS = 4;
let running = 0;
const waiting: (() => void)[] = [];
export async function withDetailSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL_DETAILS) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

export function useDocuments(q: DocumentListQuery, options: { enabled?: boolean; refetchInterval?: number | false } = {}) {
  return useQuery({
    queryKey: cmsKeys.documentList(q),
    queryFn: ({ signal }) => fetchDocuments(q, signal),
    enabled: options.enabled ?? true,
    refetchInterval: options.refetchInterval,
  });
}

/** True while a job or a version of this document is still being processed. */
export function isDocumentMoving(d: DocumentDetailResponse): boolean {
  return (
    d.jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ||
    d.versions.some((v) => (IN_PROGRESS_PROCESSING as readonly string[]).includes(v.processing_status))
  );
}

/**
 * Document detail. While something is processing it polls: every 3 s without live events, every 15 s with
 * them (a safety net for the silent retry of a crashed job, contract 4.7).
 */
export function useDocumentDetail(id: string | undefined, options: { live?: boolean } = {}) {
  const live = options.live ?? false;
  return useQuery({
    queryKey: cmsKeys.document(id ?? ''),
    queryFn: ({ signal }) => fetchDocument(id ?? '', signal),
    enabled: !!id,
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d || !isDocumentMoving(d)) return false;
      return live ? 15_000 : 3_000;
    },
  });
}

export function useChunks(versionId: string | undefined) {
  return useQuery({
    queryKey: cmsKeys.chunks(versionId ?? ''),
    queryFn: ({ signal }) => fetchAllChunks(versionId ?? '', signal),
    enabled: !!versionId,
  });
}

export function useCategories() {
  return useQuery({
    queryKey: cmsKeys.categories(),
    queryFn: ({ signal }) => apiFetch<CategoriesResponse>('/api/cms/categories', { signal }),
    staleTime: 60_000,
  });
}

export function useJobs(status: JobStatus | null, options: { refetchInterval?: number | false | ((data: JobsResponse | undefined) => number | false) } = {}) {
  const interval = options.refetchInterval;
  return useQuery({
    queryKey: cmsKeys.jobList(status),
    queryFn: ({ signal }) => apiFetch<JobsResponse>('/api/cms/jobs', { query: { status }, signal }),
    refetchInterval: typeof interval === 'function' ? (query) => interval(query.state.data) : interval,
  });
}

export function usePolicies() {
  return useQuery({
    queryKey: cmsKeys.policies(),
    queryFn: ({ signal }) => apiFetch<PoliciesResponse>('/api/cms/policies', { signal }),
  });
}

/** Current embedding model and OCR provider (GET /api/ops/system, any staff): "needs re-index" hints. */
export function useSystemInfo() {
  return useQuery({
    queryKey: cmsKeys.system(),
    queryFn: ({ signal }) => apiFetch<SystemInfo>('/api/ops/system', { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Retrieval console. Every search is logged server-side, so it never refetches by itself. */
export function useSearch(req: SearchRequest | null) {
  return useQuery({
    queryKey: cmsKeys.search(req ?? { query: '', include_internal: false, include_historical: false, top_k: 5 }),
    queryFn: ({ signal }) => apiFetch<SearchResponse>('/api/cms/search', { method: 'POST', json: req, signal }),
    enabled: !!req,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

// ---------------------------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------------------------

/**
 * Most CMS mutations answer before the server commits (contract 3.1 commit timing): apply the response to the
 * cache now, and refetch a moment later (the matching WS event refetches again once it is committed).
 */
export function refreshSoon(qc: QueryClient, documentId?: string | null, delayMs = 700): void {
  window.setTimeout(() => {
    void qc.invalidateQueries({ queryKey: cmsKeys.documents() });
    void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
    if (documentId) void qc.invalidateQueries({ queryKey: cmsKeys.document(documentId) });
  }, delayMs);
}

export function patchVersionInCache(qc: QueryClient, version: DocumentVersion): void {
  qc.setQueryData<DocumentDetailResponse>(cmsKeys.document(version.document_id), (prev) => {
    if (!prev) return prev;
    const exists = prev.versions.some((v) => v.id === version.id);
    const merged = (v: DocumentVersion): DocumentVersion => ({
      ...v,
      ...version,
      // Action responses carry raw ids; keep the display names the detail endpoint resolved.
      created_by: v.created_by,
      approved_by: version.approved_by === null ? null : (v.approved_by ?? version.approved_by),
      published_by: version.published_by === null ? null : (v.published_by ?? version.published_by),
    });
    const versions = exists
      ? prev.versions.map((v) => (v.id === version.id ? merged(v) : v))
      : [version, ...prev.versions].sort((a, b) => b.version_number - a.version_number);
    return { ...prev, versions };
  });
}

// ---------------------------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------------------------

export interface UploadDocumentInput {
  form: FormData;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

export function useUploadDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ form, onProgress, signal }: UploadDocumentInput) =>
      uploadWithProgress<UploadDocumentResponse>('/api/cms/documents', form, { onProgress, signal }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: cmsKeys.documents() });
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      void qc.invalidateQueries({ queryKey: cmsKeys.categories() });
      void qc.invalidateQueries({ queryKey: cmsKeys.document(res.document_id) });
    },
    meta: { silentError: true },
  });
}

export function useUploadVersion(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ form, onProgress, signal }: UploadDocumentInput) =>
      uploadWithProgress<UploadVersionResponse>(`/api/cms/documents/${enc(documentId)}/versions`, form, { onProgress, signal }),
    onSuccess: (res) => {
      patchVersionInCache(qc, res.version);
      void qc.invalidateQueries({ queryKey: cmsKeys.document(documentId) });
      void qc.invalidateQueries({ queryKey: cmsKeys.documents() });
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
    },
    meta: { silentError: true },
  });
}

export function usePatchDocument(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: DocumentPatchRequest) =>
      apiFetch<OkResponse>(`/api/cms/documents/${enc(documentId)}`, { method: 'PATCH', json: body }),
    onSuccess: (_res, body) => {
      qc.setQueryData<DocumentDetailResponse>(cmsKeys.document(documentId), (prev) => {
        if (!prev) return prev;
        const doc = { ...prev.document };
        if (body.title !== undefined) doc.title = body.title;
        if (body.source_url !== undefined) doc.source_url = body.source_url;
        if (body.tags !== undefined) doc.tags = body.tags;
        if (body.audience !== undefined) doc.audience = body.audience;
        if (body.requires_approval !== undefined) doc.requires_approval = body.requires_approval;
        return { ...prev, document: doc };
      });
      refreshSoon(qc, documentId);
      void qc.invalidateQueries({ queryKey: cmsKeys.categories() });
    },
    meta: { silentError: true },
  });
}

export function useArchiveDocument(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ArchiveDocumentRequest) =>
      apiFetch<OkResponse>(`/api/cms/documents/${enc(documentId)}/archive`, { method: 'POST', json: body }),
    onSuccess: () => {
      qc.setQueryData<DocumentDetailResponse>(cmsKeys.document(documentId), (prev) =>
        prev ? { ...prev, document: { ...prev.document, status: 'ARCHIVED', published_version_id: null } } : prev,
      );
      refreshSoon(qc, documentId);
      void qc.invalidateQueries({ queryKey: cmsKeys.categories() });
    },
    meta: { silentError: true },
  });
}

export function usePatchVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ versionId, body }: { versionId: string; body: VersionPatchRequest }) =>
      apiFetch<VersionResponse>(`/api/cms/versions/${enc(versionId)}`, { method: 'PATCH', json: body }),
    onSuccess: (res) => {
      patchVersionInCache(qc, res.version);
      refreshSoon(qc, res.version.document_id);
    },
    meta: { silentError: true },
  });
}

export type LifecycleAction = 'submit' | 'approve' | 'reject' | 'publish' | 'unpublish' | 'archive';

export function useVersionAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ versionId, action, body }: { versionId: string; action: LifecycleAction; body?: VersionActionRequest }) =>
      apiFetch<VersionResponse>(`/api/cms/versions/${enc(versionId)}/${action}`, { method: 'POST', json: body ?? {} }),
    onSuccess: (res) => {
      patchVersionInCache(qc, res.version);
      refreshSoon(qc, res.version.document_id);
    },
    meta: { silentError: true },
  });
}

export function useReindexVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ versionId }: { versionId: string; documentId: string }) =>
      apiFetch<ReindexVersionResponse>(`/api/cms/versions/${enc(versionId)}/reindex`, { method: 'POST', json: {} }),
    onSuccess: (res, { documentId }) => {
      qc.setQueryData<DocumentDetailResponse>(cmsKeys.document(documentId), (prev) =>
        prev ? { ...prev, jobs: [res.job, ...prev.jobs.filter((j) => j.id !== res.job.id)] } : prev,
      );
      void qc.invalidateQueries({ queryKey: cmsKeys.document(documentId) });
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      void qc.invalidateQueries({ queryKey: cmsKeys.documents() });
    },
    meta: { silentError: true },
  });
}

export function useDeleteVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ versionId }: { versionId: string; documentId: string }) =>
      apiFetch<OkResponse>(`/api/cms/versions/${enc(versionId)}`, { method: 'DELETE' }),
    onSuccess: (_res, { versionId, documentId }) => {
      qc.setQueryData<DocumentDetailResponse>(cmsKeys.document(documentId), (prev) =>
        prev
          ? { ...prev, versions: prev.versions.filter((v) => v.id !== versionId), jobs: prev.jobs.filter((j) => j.version_id !== versionId) }
          : prev,
      );
      qc.removeQueries({ queryKey: cmsKeys.chunks(versionId) });
      refreshSoon(qc, documentId);
    },
    meta: { silentError: true },
  });
}

export function useReindexAll() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<ReindexAllResponse>('/api/cms/reindex-all', { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      void qc.invalidateQueries({ queryKey: cmsKeys.details() });
    },
    meta: { silentError: true },
  });
}

export function useCreateCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCategoryRequest) => apiFetch<CreateCategoryResponse>('/api/cms/categories', { method: 'POST', json: body }),
    onSuccess: () => {
      window.setTimeout(() => void qc.invalidateQueries({ queryKey: cmsKeys.categories() }), 400);
    },
    meta: { silentError: true },
  });
}

export function useCreatePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreatePolicyRequest) => apiFetch<PolicyRuleSet>('/api/cms/policies', { method: 'POST', json: body }),
    onSuccess: (created) => {
      qc.setQueryData<PoliciesResponse>(cmsKeys.policies(), (prev) =>
        prev ? { policies: [created, ...prev.policies.filter((p) => p.id !== created.id)] } : prev,
      );
      window.setTimeout(() => void qc.invalidateQueries({ queryKey: cmsKeys.policies() }), 500);
    },
    meta: { silentError: true },
  });
}

export function useActivatePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<PolicyRuleSet>(`/api/cms/policies/${enc(id)}/activate`, { method: 'POST' }),
    onSuccess: (activated) => {
      qc.setQueryData<PoliciesResponse>(cmsKeys.policies(), (prev) =>
        prev
          ? {
              policies: prev.policies.map((p) =>
                p.id === activated.id ? activated : p.policy_key === activated.policy_key && p.status === 'ACTIVE' ? { ...p, status: 'INACTIVE' } : p,
              ),
            }
          : prev,
      );
      window.setTimeout(() => void qc.invalidateQueries({ queryKey: cmsKeys.policies() }), 500);
    },
    meta: { silentError: true },
  });
}
