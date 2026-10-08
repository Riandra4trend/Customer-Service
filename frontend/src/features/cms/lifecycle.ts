/**
 * Version lifecycle rules from contract/cms.md 4.1 and 5.4: what a version's live state is, which actions a
 * person may take on it right now, and why an action is blocked. Pure functions (unit tested).
 */
import { parseApiDate } from '../../lib/format';
import type { Permission } from '../../lib/api';
import {
  IN_PROGRESS_PROCESSING,
  type DocumentDetail,
  type DocumentListItem,
  type DocumentVersion,
  type IngestionJob,
  type ProcessingStatus,
} from './types';

export function timeOf(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = parseApiDate(value).getTime();
  return Number.isNaN(t) ? null : t;
}

export function isProcessing(status: ProcessingStatus): boolean {
  return IN_PROGRESS_PROCESSING.includes(status);
}

/** A version the retrieval index serves (or will serve): PUBLISHED or SUPERSEDED. */
export function isLiveLifecycle(v: Pick<DocumentVersion, 'lifecycle_status'>): boolean {
  return v.lifecycle_status === 'PUBLISHED' || v.lifecycle_status === 'SUPERSEDED';
}

/** Display state from contract 4.2 (null = no window state worth showing). */
export type LiveState =
  | { kind: 'live' }
  | { kind: 'scheduled'; from: string }
  | { kind: 'expired' }
  | { kind: 'liveUntil'; until: string }
  | { kind: 'history' }
  | { kind: 'windowClosed' };

/**
 * The page clock (`useNow`) ticks every 30-60 s while "publish now" stamps the server's current time, so a start
 * or end within this margin after `now` counts as reached: a version published a moment ago is live, not
 * "akan aktif" with the old version still shown as serving (the same one-minute margin as `publishPlan`).
 */
const CLOCK_MARGIN_MS = 60_000;

export function liveState(v: DocumentVersion, now: number): LiveState | null {
  const from = timeOf(v.effective_from);
  const until = timeOf(v.effective_until);
  const reached = (t: number) => t <= now + CLOCK_MARGIN_MS;
  const active = isLiveLifecycle(v) && (from === null || reached(from)) && (until === null || !reached(until));
  if (v.lifecycle_status === 'PUBLISHED') {
    if (active) return { kind: 'live' };
    if (from !== null && !reached(from) && v.effective_from) return { kind: 'scheduled', from: v.effective_from };
    return { kind: 'expired' };
  }
  if (v.lifecycle_status === 'SUPERSEDED') {
    if (active && until !== null && v.effective_until) return { kind: 'liveUntil', until: v.effective_until };
    if (active) return { kind: 'live' };
    return { kind: 'history' };
  }
  if (v.lifecycle_status === 'APPROVED' && until !== null && until <= now) return { kind: 'windowClosed' };
  return null;
}

/** The version customers and agents get answers from right now (null = nothing live). */
export function servingVersion(versions: readonly DocumentVersion[], now: number): DocumentVersion | null {
  return versions.find((v) => {
    const s = liveState(v, now);
    return s?.kind === 'live' || s?.kind === 'liveUntil';
  }) ?? null;
}

/** QUEUED or RUNNING job of a version (reindex is blocked while one exists). */
export function inFlightJob(jobs: readonly IngestionJob[], versionId: string): IngestionJob | null {
  return jobs.find((j) => j.version_id === versionId && (j.status === 'QUEUED' || j.status === 'RUNNING')) ?? null;
}

/** Newest job of a version (jobs arrive newest first). */
export function latestJob(jobs: readonly IngestionJob[], versionId: string): IngestionJob | null {
  return jobs.find((j) => j.version_id === versionId) ?? null;
}

/** A QUEUED job that already ran once is a silent retry after a crash (contract 4.7). */
export function isRetrying(job: Pick<IngestionJob, 'status' | 'attempts'>): boolean {
  return job.status === 'QUEUED' && job.attempts >= 1;
}

/**
 * Delete is offered only for never-approved, never-published drafts: stricter than the server, which checks
 * `approved_by` only (a PATCH on an APPROVED version nulls it, contract 4.1).
 */
export function canDeleteVersion(v: DocumentVersion): boolean {
  return (
    (v.lifecycle_status === 'DRAFT' || v.lifecycle_status === 'REJECTED') &&
    v.approved_by === null &&
    v.approved_at === null &&
    v.published_at === null
  );
}

export type VersionActionKey =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'publish'
  | 'unpublish'
  | 'edit'
  | 'reindex'
  | 'archive'
  | 'delete';

export type BlockReason =
  | 'fourEyes'
  | 'notReady'
  | 'windowEnded'
  | 'jobInFlight'
  | 'processing';

export interface ActionState {
  key: VersionActionKey;
  /** null = allowed; otherwise the single reason it is disabled (shown next to the control). */
  blocked: BlockReason | null;
}

export interface ActionContext {
  version: DocumentVersion;
  document: Pick<DocumentDetail, 'status' | 'requires_approval'>;
  jobs: readonly IngestionJob[];
  can: (permission: Permission) => boolean;
  meId: string | null;
  now: number;
}

/** Publish is blocked when the version's window already ended (contract 4.1 hazard, 6 Q3). */
export function windowEndedBy(v: DocumentVersion, start: number): boolean {
  const until = timeOf(v.effective_until);
  return until !== null && until <= start;
}

/**
 * Every action this person may see on the version, in display order. Actions the role cannot take or the
 * state forbids are left out; actions blocked only by a temporary condition come back with `blocked`.
 */
export function versionActions({ version: v, document: doc, jobs, can, meId, now }: ActionContext): ActionState[] {
  const out: ActionState[] = [];
  const active = doc.status === 'ACTIVE';
  const lc = v.lifecycle_status;
  const ready = v.processing_status === 'READY';
  if (!active || lc === 'ARCHIVED') {
    return out;
  }
  if (can('knowledge:approve') && lc === 'IN_REVIEW') {
    const blocked: BlockReason | null = meId !== null && v.created_by_id === meId ? 'fourEyes' : !ready ? 'notReady' : null;
    out.push({ key: 'approve', blocked });
    out.push({ key: 'reject', blocked: null });
  }
  if (can('knowledge:publish')) {
    const publishable = lc === 'APPROVED' || (lc === 'DRAFT' && !doc.requires_approval);
    if (publishable) {
      const blocked: BlockReason | null = !ready ? 'notReady' : windowEndedBy(v, now) ? 'windowEnded' : null;
      out.push({ key: 'publish', blocked });
    }
    if (lc === 'PUBLISHED') out.push({ key: 'unpublish', blocked: null });
  }
  if (can('knowledge:edit') && (lc === 'DRAFT' || lc === 'REJECTED')) {
    out.push({ key: 'submit', blocked: null });
  }
  if (can('knowledge:edit') && (lc === 'DRAFT' || lc === 'IN_REVIEW' || lc === 'APPROVED' || lc === 'REJECTED')) {
    out.push({ key: 'edit', blocked: null });
  }
  if (can('knowledge:reindex')) {
    out.push({ key: 'reindex', blocked: inFlightJob(jobs, v.id) ? 'jobInFlight' : null });
  }
  if (can('knowledge:archive') && lc !== 'PUBLISHED') {
    out.push({ key: 'archive', blocked: null });
  }
  if (can('knowledge:archive') && canDeleteVersion(v)) {
    out.push({ key: 'delete', blocked: null });
  }
  return out;
}

/**
 * The one action that moves this version forward (shown as the primary button), or null.
 * FAILED processing: retry (reindex). IN_REVIEW: approve. APPROVED / publishable draft: publish.
 * Draft that needs approval, or rejected: submit.
 */
export function primaryAction(v: DocumentVersion, actions: readonly ActionState[], requiresApproval: boolean): VersionActionKey | null {
  const has = (k: VersionActionKey) => actions.some((a) => a.key === k);
  if (v.processing_status === 'FAILED' && has('reindex')) return 'reindex';
  if (v.lifecycle_status === 'IN_REVIEW' && has('approve')) return 'approve';
  if (has('publish') && (v.lifecycle_status === 'APPROVED' || !requiresApproval)) return 'publish';
  if (has('submit')) return 'submit';
  return null;
}

export interface UnpublishOutcome {
  /** The SUPERSEDED version that becomes live again (null = nothing will be live). */
  restored: DocumentVersion | null;
  /** The highest SUPERSEDED version exists but is not READY, so the server restores nothing. */
  candidateNotReady: DocumentVersion | null;
}

/** contract 4.1: the highest-numbered SUPERSEDED version is restored if READY, else nothing. */
export function unpublishOutcome(versions: readonly DocumentVersion[], unpublishing: DocumentVersion): UnpublishOutcome {
  const candidate =
    [...versions]
      .filter((v) => v.id !== unpublishing.id && v.lifecycle_status === 'SUPERSEDED')
      .sort((a, b) => b.version_number - a.version_number)[0] ?? null;
  if (!candidate) return { restored: null, candidateNotReady: null };
  if (candidate.processing_status !== 'READY') return { restored: null, candidateNotReady: candidate };
  return { restored: candidate, candidateNotReady: null };
}

export interface PublishPlan {
  /** The start instant the server will use: chosen ?? version.effective_from ?? now. */
  start: number;
  /** start is in the past (before now minus one minute): a backdated publish. */
  backdated: boolean;
  scheduled: boolean;
  /** The PUBLISHED version this one replaces. */
  replaces: DocumentVersion | null;
  /** Publishing an older version_number than the one currently published. */
  olderThanLive: boolean;
  blocked: 'windowEnded' | 'untilBeforeStart' | null;
}

export function publishPlan(
  versions: readonly DocumentVersion[],
  v: DocumentVersion,
  chosenStart: number | null,
  now: number,
): PublishPlan {
  const start = chosenStart ?? timeOf(v.effective_from) ?? now;
  const replaces = versions.find((x) => x.id !== v.id && x.lifecycle_status === 'PUBLISHED') ?? null;
  const until = timeOf(v.effective_until);
  let blocked: PublishPlan['blocked'] = null;
  if (until !== null && until <= now) blocked = 'windowEnded';
  else if (until !== null && until <= start) blocked = 'untilBeforeStart';
  return {
    start,
    backdated: start < now - 60_000,
    scheduled: start > now + 60_000,
    replaces,
    olderThanLive: replaces !== null && replaces.version_number > v.version_number,
    blocked,
  };
}

export type NextStep =
  | { kind: 'archived' }
  | { kind: 'empty' }
  | { kind: 'failed'; version: DocumentVersion }
  | { kind: 'processing'; version: DocumentVersion }
  | { kind: 'review'; version: DocumentVersion }
  | { kind: 'publish'; version: DocumentVersion }
  | { kind: 'submit'; version: DocumentVersion }
  | { kind: 'rejected'; version: DocumentVersion }
  | { kind: 'scheduled'; version: DocumentVersion }
  | { kind: 'settled' };

/**
 * What the document is waiting for, judged from its newest version that is still moving through the
 * workflow (older history is ignored). Drives the "next step" line on the document page.
 */
export function nextStep(doc: Pick<DocumentDetail, 'status' | 'requires_approval'>, versions: readonly DocumentVersion[], now: number): NextStep {
  if (doc.status === 'ARCHIVED') return { kind: 'archived' };
  const newest = versions[0];
  if (!newest) return { kind: 'empty' };
  const open = versions.find((v) => ['DRAFT', 'IN_REVIEW', 'APPROVED', 'REJECTED'].includes(v.lifecycle_status) && !(v.lifecycle_status === 'APPROVED' && windowEndedBy(v, now)));
  const scheduled = versions.find((v) => liveState(v, now)?.kind === 'scheduled');
  if (open && (open.version_number >= (versions.find(isLiveLifecycle)?.version_number ?? 0))) {
    if (open.processing_status === 'FAILED') return { kind: 'failed', version: open };
    if (isProcessing(open.processing_status)) return { kind: 'processing', version: open };
    switch (open.lifecycle_status) {
      case 'IN_REVIEW':
        return { kind: 'review', version: open };
      case 'APPROVED':
        return { kind: 'publish', version: open };
      case 'REJECTED':
        return { kind: 'rejected', version: open };
      default:
        return doc.requires_approval ? { kind: 'submit', version: open } : { kind: 'publish', version: open };
    }
  }
  if (scheduled) return { kind: 'scheduled', version: scheduled };
  return { kind: 'settled' };
}

/** Attention counts for the library summary line, from the list payload only (no extra calls). */
export interface LibraryAttention {
  inReview: number;
  readyToPublish: DocumentListItem[];
  failed: DocumentListItem[];
  processing: DocumentListItem[];
  flagged: DocumentListItem[];
  live: number;
  total: number;
}

export function hasInjectionWarning(v: Pick<DocumentVersion, 'warnings'> | null | undefined): boolean {
  return !!v?.warnings.some((w) => w.startsWith('Instruction-like text detected'));
}

export function libraryAttention(docs: readonly DocumentListItem[]): LibraryAttention {
  const active = docs.filter((d) => d.status === 'ACTIVE');
  return {
    inReview: active.reduce((n, d) => n + d.pending_review, 0),
    readyToPublish: active.filter((d) => d.latest_version?.lifecycle_status === 'APPROVED'),
    failed: active.filter((d) => d.latest_version?.processing_status === 'FAILED'),
    processing: active.filter((d) => !!d.latest_version && isProcessing(d.latest_version.processing_status)),
    flagged: active.filter((d) => hasInjectionWarning(d.published_version) || hasInjectionWarning(d.latest_version)),
    live: active.filter((d) => d.published_version?.is_active).length,
    total: active.length,
  };
}

/** Earliest future effective_from/effective_until among the versions (no server event fires then). */
export function nextWindowChange(versions: readonly DocumentVersion[], now: number): number | null {
  let best: number | null = null;
  for (const v of versions) {
    if (!isLiveLifecycle(v)) continue;
    for (const t of [timeOf(v.effective_from), timeOf(v.effective_until)]) {
      if (t !== null && t > now && (best === null || t < best)) best = t;
    }
  }
  return best;
}
