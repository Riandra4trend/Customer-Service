/**
 * Live CMS updates over the staff socket, topic "cms" (contract/cms.md 4.10). Events carry no seq and cannot
 * be replayed, so they only patch progress in the cache or invalidate the queries they affect; after a
 * reconnect every CMS query refetches. A tiny store keeps the latest ingestion progress per version so the
 * library can show a live percentage without refetching.
 */
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import { isCmsFrame, useStaffSocket, type CmsTopicEvent, type SocketState } from '../../lib/ws';
import { cmsKeys } from './api';
import { isLiveLifecycle } from './lifecycle';
import type { DocumentDetailResponse, JobStage, JobsResponse, ProcessingStatus } from './types';

// ---------------------------------------------------------------------------------------------
// Live progress store (versionId -> latest ingestion.progress)
// ---------------------------------------------------------------------------------------------

export interface LiveProgress {
  jobId: string;
  progress: number;
  stage: ProcessingStatus | null;
}

const progressByVersion = new Map<string, LiveProgress>();
const listeners = new Set<() => void>();
let snapshot = new Map(progressByVersion);

function emitProgress() {
  snapshot = new Map(progressByVersion);
  listeners.forEach((l) => l());
}

function subscribeProgress(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Latest live progress for a version (undefined when no event arrived since the page loaded). */
export function useLiveProgress(versionId: string | null | undefined): LiveProgress | undefined {
  const map = useSyncExternalStore(subscribeProgress, () => snapshot, () => snapshot);
  return versionId ? map.get(versionId) : undefined;
}

export function clearLiveProgress(): void {
  progressByVersion.clear();
  emitProgress();
}

// ---------------------------------------------------------------------------------------------
// Event -> cache
// ---------------------------------------------------------------------------------------------

const PROCESSING: readonly string[] = [
  'UPLOADED',
  'PROCESSING',
  'OCR_PROCESSING',
  'CHUNKING',
  'EMBEDDING',
  'INDEXING',
  'READY',
  'FAILED',
  'ARCHIVED',
];

function asProcessing(value: string | null | undefined): ProcessingStatus | null {
  return value && PROCESSING.includes(value) ? (value as ProcessingStatus) : null;
}

function asStages(value: unknown[]): JobStage[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ok = value.every((s) => !!s && typeof s === 'object' && 'key' in s && 'status' in s);
  return ok ? (value as JobStage[]) : null;
}

/** Everything under ['cms'] except the retrieval console (each search is logged server-side). */
export function invalidateCms(qc: QueryClient): Promise<void> {
  return qc.invalidateQueries({
    queryKey: cmsKeys.all,
    predicate: (q: Query) => q.queryKey[1] !== 'search',
  });
}

function invalidateDocument(qc: QueryClient, documentId: string) {
  void qc.invalidateQueries({ queryKey: cmsKeys.document(documentId) });
  void qc.invalidateQueries({ queryKey: cmsKeys.documents() });
}

function applyProgress(qc: QueryClient, ev: Extract<CmsTopicEvent, { type: 'ingestion.progress' }>) {
  const stages = asStages(ev.stages);
  const stage = asProcessing(ev.processing_status);
  const progress = typeof ev.progress === 'number' ? ev.progress : null;
  if (progress !== null) {
    progressByVersion.set(ev.version_id, { jobId: ev.job_id, progress, stage });
    emitProgress();
  }

  let knownInDetail = false;
  qc.setQueryData<DocumentDetailResponse>(cmsKeys.document(ev.document_id), (prev) => {
    if (!prev) return prev;
    const jobs = prev.jobs.map((j) => {
      if (j.id !== ev.job_id) return j;
      knownInDetail = true;
      return {
        ...j,
        status: 'RUNNING' as const,
        progress: progress ?? j.progress,
        stage: stage ?? j.stage,
        stages: stages ?? j.stages,
      };
    });
    const versions = prev.versions.map((v) => {
      // A live re-index keeps the version READY (only the job moves).
      if (v.id !== ev.version_id || !stage) return v;
      if (isLiveLifecycle(v) && v.chunk_count > 0) return v;
      return { ...v, processing_status: stage };
    });
    return { ...prev, jobs, versions };
  });
  const detailCached = qc.getQueryData(cmsKeys.document(ev.document_id)) !== undefined;
  if (detailCached && !knownInDetail) void qc.invalidateQueries({ queryKey: cmsKeys.document(ev.document_id) });

  let knownInJobs = false;
  let anyJobList = false;
  for (const [key, data] of qc.getQueriesData<JobsResponse>({ queryKey: cmsKeys.jobs() })) {
    if (!data) continue;
    anyJobList = true;
    if (!data.jobs.some((j) => j.id === ev.job_id)) continue;
    knownInJobs = true;
    qc.setQueryData<JobsResponse>(key, {
      jobs: data.jobs.map((j) =>
        j.id === ev.job_id
          ? { ...j, status: 'RUNNING', progress: progress ?? j.progress, stage: stage ?? j.stage, stages: stages ?? j.stages }
          : j,
      ),
    });
  }
  if (anyJobList && !knownInJobs) void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
}

export function applyCmsEvent(qc: QueryClient, ev: CmsTopicEvent): void {
  switch (ev.type) {
    case 'document.created':
      void qc.invalidateQueries({ queryKey: cmsKeys.documents() });
      void qc.invalidateQueries({ queryKey: cmsKeys.categories() });
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      break;
    case 'document.updated':
    case 'document.archived':
      invalidateDocument(qc, ev.document_id);
      void qc.invalidateQueries({ queryKey: cmsKeys.categories() });
      break;
    case 'version.created':
    case 'version.updated':
    case 'version.published':
    case 'version.unpublished':
      invalidateDocument(qc, ev.document_id);
      break;
    case 'version.deleted':
      invalidateDocument(qc, ev.document_id);
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      progressByVersion.delete(ev.version_id);
      emitProgress();
      break;
    case 'job.created':
      invalidateDocument(qc, ev.document_id);
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      break;
    case 'ingestion.progress':
      applyProgress(qc, ev);
      break;
    case 'ingestion.completed':
    case 'ingestion.failed':
      progressByVersion.delete(ev.version_id);
      emitProgress();
      invalidateDocument(qc, ev.document_id);
      void qc.invalidateQueries({ queryKey: cmsKeys.jobs() });
      void qc.invalidateQueries({ queryKey: cmsKeys.chunks(ev.version_id) });
      void qc.invalidateQueries({ queryKey: cmsKeys.categories() });
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------------------------
// Hook + context (pages poll when the socket is down)
// ---------------------------------------------------------------------------------------------

const CmsLiveContext = createContext<SocketState>('idle');

export const CmsLiveProvider = CmsLiveContext.Provider;

/** true while CMS events arrive (the socket is open); pages fall back to polling otherwise. */
export function useCmsLive(): boolean {
  return useContext(CmsLiveContext) === 'open';
}

/** Mount once for the CMS area: subscribes to "cms" and keeps the cache in step. */
export function useCmsRealtime(): SocketState {
  const qc = useQueryClient();
  const { state, subscribe, onAuthenticated } = useStaffSocket(['cms']);
  useEffect(
    () =>
      subscribe((frame) => {
        if (isCmsFrame(frame)) applyCmsEvent(qc, frame);
      }),
    [subscribe, qc],
  );
  useEffect(
    () =>
      onAuthenticated(({ reconnect }) => {
        if (reconnect) void invalidateCms(qc);
      }),
    [onAuthenticated, qc],
  );
  return state;
}
