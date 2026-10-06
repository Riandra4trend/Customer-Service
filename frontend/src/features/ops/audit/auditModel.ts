/**
 * Audit log helpers: URL <-> filter state, client-side refinements over loaded rows, and display mapping.
 * No React; unit tested.
 */
import type { TFunction } from '../../../lib/i18n';
import type { StatusTone } from '../../../lib/status';
import { normalizeOrderId, sanitizeActionPrefix } from '../api';
import type { OpsMessageKey } from '../i18n';
import { isOpsKey } from '../labels';
import type { AuditActorType, AuditEntry, AuditQuery, AuditResult } from '../types';

export const AUDIT_ACTION_PREFIXES = ['auth.', 'case.', 'crm.', 'knowledge.', 'policy_rules.', 'security.', 'tool.'] as const;
export const AUDIT_ACTOR_TYPES: readonly AuditActorType[] = ['customer', 'ai', 'agent', 'system'];
export const AUDIT_RESULTS: readonly AuditResult[] = ['success', 'denied', 'rejected', 'failed', 'duplicate'];
export const AUDIT_LIMITS = [50, 100, 200, 500] as const;
export const DEFAULT_AUDIT_LIMIT = 100;

export interface AuditFilters {
  /** Server filters. */
  action: string;
  actor: AuditActorType | '';
  order: string;
  limit: number;
  /** Client refinements over the loaded rows. */
  result: AuditResult | '';
  q: string;
}

export const EMPTY_FILTERS: AuditFilters = { action: '', actor: '', order: '', limit: DEFAULT_AUDIT_LIMIT, result: '', q: '' };

/** Reads (and cleans) the filters from the URL: unknown values fall back to the defaults. */
export function parseAuditParams(params: URLSearchParams): AuditFilters {
  const actor = params.get('actor') ?? '';
  const result = params.get('result') ?? '';
  const limit = Number(params.get('limit'));
  return {
    action: sanitizeActionPrefix(params.get('action') ?? ''),
    actor: (AUDIT_ACTOR_TYPES as readonly string[]).includes(actor) ? (actor as AuditActorType) : '',
    order: normalizeOrderId(params.get('order') ?? '').slice(0, 40),
    limit: (AUDIT_LIMITS as readonly number[]).includes(limit) ? limit : DEFAULT_AUDIT_LIMIT,
    result: (AUDIT_RESULTS as readonly string[]).includes(result) ? (result as AuditResult) : '',
    q: (params.get('q') ?? '').slice(0, 80),
  };
}

/** Filters -> URL params, leaving out defaults so a clean log has a clean URL. */
export function toAuditParams(filters: AuditFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (filters.action) p.set('action', filters.action);
  if (filters.actor) p.set('actor', filters.actor);
  if (filters.order) p.set('order', filters.order);
  if (filters.limit !== DEFAULT_AUDIT_LIMIT) p.set('limit', String(filters.limit));
  if (filters.result) p.set('result', filters.result);
  if (filters.q.trim()) p.set('q', filters.q.trim());
  return p;
}

export function toAuditQuery(filters: AuditFilters): AuditQuery {
  return {
    action: filters.action || undefined,
    actor_type: filters.actor || undefined,
    order_id: filters.order || undefined,
    limit: filters.limit,
  };
}

export function hasServerFilters(f: AuditFilters): boolean {
  return !!(f.action || f.actor || f.order || f.limit !== DEFAULT_AUDIT_LIMIT);
}

export function hasRefinements(f: AuditFilters): boolean {
  return !!(f.result || f.q.trim());
}

/** Result + free-text search over action, entity id, reason and actor id (within the loaded rows only). */
export function refineEntries(entries: readonly AuditEntry[], filters: Pick<AuditFilters, 'result' | 'q'>): AuditEntry[] {
  const q = filters.q.trim().toLowerCase();
  return entries.filter((e) => {
    if (filters.result && e.result !== filters.result) return false;
    if (!q) return true;
    return [e.action, e.entity_id, e.reason, e.actor_id, e.order_id, e.conversation_id]
      .filter((v): v is string => typeof v === 'string')
      .some((v) => v.toLowerCase().includes(q));
  });
}

/** Badge tone per result (contract 5.3): denied and failed red, rejected amber (often needs a human review). */
export function resultTone(result: string): StatusTone {
  switch (result) {
    case 'success':
      return 'success';
    case 'denied':
    case 'failed':
      return 'danger';
    case 'rejected':
      return 'attention';
    default:
      return 'neutral';
  }
}

function humanizeTail(action: string): string {
  const tail = action.includes('.') ? action.slice(action.indexOf('.') + 1) : action;
  const words = tail.replace(/[._-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Versi diterbitkan" for knowledge.published, "Alat: create_refund_request" for tool rows, else humanized. */
export function actionLabel(t: TFunction<OpsMessageKey>, action: string): string {
  if (action.startsWith('tool.')) return t('action.tool', { name: action.slice(5) });
  const key = `action.${action}`;
  return isOpsKey(key) ? t(key) : humanizeTail(action);
}

/** "usr_4661d9d765d2e1916736" -> "usr_4661d9"; natural keys (CUS-1001, ai-agent) stay whole. */
export function shortId(id: string): string {
  const m = /^([a-z]+_)([0-9a-f]{8,})$/.exec(id);
  if (!m) return id;
  return `${m[1]}${m[2]?.slice(0, 6) ?? ''}`;
}

/** Pretty JSON for the details block (values are already PII-masked by the server). */
export function prettyDetails(details: Record<string, unknown> | null | undefined): string | null {
  if (!details || typeof details !== 'object' || Object.keys(details).length === 0) return null;
  return JSON.stringify(details, null, 2);
}
