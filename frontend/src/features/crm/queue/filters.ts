/**
 * Queue filters: the URL is the source of truth. This module turns URL params into filter state (lenient:
 * unknown values are dropped, legacy links are rewritten), back into canonical params (defaults left out), into
 * the GET /api/crm/queue query, and lists the active refinements for the chips. No React; unit tested.
 *
 *   /crm?view=escalated&vertical=FOOD&queue=refund&priority=urgent,high&assignee=unassigned&sla=breached
 *        &case_status=OPEN&intent=WRONG_ITEM&days=7&q=dewi&sort=recent
 *
 * `view` is one mutually exclusive list (rail / view select); everything else is an AND-ed refinement
 * (CSV = OR within one refinement), matching the backend.
 */
import { KNOWN_CASE_QUEUES, type Priority, type SlaState } from '../../../lib/api';
import type { QueueFilter, QueueQuery, QueueView } from '../types';

export type QueueSort = 'urgency' | 'recent';

export const STATUS_VIEWS = ['all', 'waiting', 'human_active', 'ai_active', 'resolved'] as const satisfies readonly QueueView[];
export const ATTENTION_VIEWS = ['escalated', 'sla_breached', 'mine'] as const satisfies readonly QueueView[];
export const VIEWS: readonly QueueView[] = [...STATUS_VIEWS, ...ATTENTION_VIEWS];

export const PRIORITY_FILTERS: readonly Priority[] = ['urgent', 'high', 'medium', 'low'];
export const SLA_FILTERS: readonly SlaState[] = ['breached', 'due_soon', 'on_track', 'none'];
export const CASE_STATUS_FILTERS = ['OPEN', 'ASSIGNED', 'PENDING_CUSTOMER', 'RESOLVED', 'CLOSED', 'NONE'] as const;
export type CaseStatusFilter = (typeof CASE_STATUS_FILTERS)[number];
/** NONE = conversations without an order (account questions and the like). */
export const VERTICAL_FILTERS = ['MARKET', 'FOOD', 'NONE'] as const;
export type VerticalFilter = (typeof VERTICAL_FILTERS)[number];
export const QUEUE_FILTERS: readonly string[] = KNOWN_CASE_QUEUES;
export const PERIOD_OPTIONS = [1, 7, 14, 30, 90] as const;
export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 90;

/** Old single-select views that are refinements now (links in bookmarks, toasts and other pages). */
const LEGACY_QUEUE_VIEWS = new Set(['payment', 'refund', 'delivery', 'fraud_review']);

export interface QueueFilters {
  view: QueueView;
  q: string;
  sort: QueueSort;
  /** Case queues (latest case of the conversation, any status). */
  queue: string[];
  priority: Priority[];
  /** '' (anyone) | 'me' | 'unassigned' (active case without an agent) | 'usr_<id>' */
  assignee: string;
  sla: SlaState[];
  caseStatus: CaseStatusFilter[];
  intent: string[];
  vertical: VerticalFilter[];
  /** Activity window in days (1..90, default 14). */
  days: number;
}

export const DEFAULT_FILTERS: QueueFilters = {
  view: 'all',
  q: '',
  sort: 'urgency',
  queue: [],
  priority: [],
  assignee: '',
  sla: [],
  caseStatus: [],
  intent: [],
  vertical: [],
  days: DEFAULT_DAYS,
};

/** The refinements (everything except view, search and sort), in display order. */
export type RefinementKey = 'vertical' | 'queue' | 'priority' | 'assignee' | 'sla' | 'caseStatus' | 'intent' | 'days';
export const REFINEMENT_KEYS: readonly RefinementKey[] = ['vertical', 'queue', 'priority', 'assignee', 'sla', 'caseStatus', 'intent', 'days'];
/** Refinements behind "More filters". */
export const MORE_KEYS: readonly RefinementKey[] = ['caseStatus', 'intent', 'days'];

const PARAM_OF: Record<RefinementKey, string> = {
  vertical: 'vertical',
  queue: 'queue',
  priority: 'priority',
  assignee: 'assignee',
  sla: 'sla',
  caseStatus: 'case_status',
  intent: 'intent',
  days: 'days',
};

/** URL / API parameter name of a refinement. */
export function paramOf(key: RefinementKey): string {
  return PARAM_OF[key];
}

/** The refinement behind an API parameter name (for 400 invalid_filter `details.param`). */
export function refinementOfParam(param: string): RefinementKey | null {
  const found = REFINEMENT_KEYS.find((k) => PARAM_OF[k] === param);
  return found ?? null;
}

function csv(value: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/** Keeps known values only, deduplicated, in the canonical order of `allowed`. */
function pick<T extends string>(values: readonly string[], allowed: readonly T[], normalize: (v: string) => string): T[] {
  const wanted = new Set(values.map(normalize));
  return allowed.filter((a) => wanted.has(a));
}

const INTENT_CODE = /^[A-Z][A-Z_]{1,39}$/;
const USER_ID = /^usr_[A-Za-z0-9]{1,36}$/;

function parseAssignee(value: string | null): string {
  const first = csv(value)[0] ?? '';
  const lower = first.toLowerCase();
  if (lower === 'me' || lower === 'unassigned') return lower;
  return USER_ID.test(first) ? first : '';
}

function parseDays(value: string | null): number {
  if (value === null || !value.trim()) return DEFAULT_DAYS;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_DAYS ? n : DEFAULT_DAYS;
}

/** Reads (and cleans) the filters from the URL: unknown values are dropped, legacy views are mapped. */
export function parseQueueParams(params: URLSearchParams): QueueFilters {
  const rawView = (params.get('view') ?? '').trim().toLowerCase();
  let view: QueueView = (VIEWS as readonly string[]).includes(rawView) ? (rawView as QueueView) : 'all';
  const queueValues = csv(params.get('queue'));
  const priorityValues = csv(params.get('priority'));
  // Legacy single-select views: ?view=refund -> ?queue=refund, ?view=high_priority -> active cases, urgent + high.
  if (LEGACY_QUEUE_VIEWS.has(rawView)) queueValues.push(rawView);
  if (rawView === 'high_priority') {
    view = 'escalated';
    priorityValues.push('urgent', 'high');
  }
  const intents = [...new Set(csv(params.get('intent')).map((v) => v.toUpperCase()))].filter((v) => INTENT_CODE.test(v));
  const sort = params.get('sort') === 'recent' ? 'recent' : 'urgency';
  return {
    view,
    q: (params.get('q') ?? '').trim().slice(0, 80),
    sort,
    queue: pick(queueValues, QUEUE_FILTERS, (v) => v.toLowerCase()),
    priority: pick(priorityValues, PRIORITY_FILTERS, (v) => v.toLowerCase()),
    assignee: parseAssignee(params.get('assignee')),
    sla: pick(csv(params.get('sla')), SLA_FILTERS, (v) => v.toLowerCase()),
    caseStatus: pick(csv(params.get('case_status')), CASE_STATUS_FILTERS, (v) => v.toUpperCase()),
    intent: intents.slice(0, 20),
    vertical: pick(csv(params.get('vertical')), VERTICAL_FILTERS, (v) => v.toUpperCase()),
    days: parseDays(params.get('days')),
  };
}

/** Filters -> canonical URL params (stable order, defaults left out: a clean queue has a clean URL). */
export function toQueueParams(filters: QueueFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (filters.view !== 'all') p.set('view', filters.view);
  if (filters.vertical.length) p.set('vertical', filters.vertical.join(','));
  if (filters.queue.length) p.set('queue', filters.queue.join(','));
  if (filters.priority.length) p.set('priority', filters.priority.join(','));
  if (filters.assignee) p.set('assignee', filters.assignee);
  if (filters.sla.length) p.set('sla', filters.sla.join(','));
  if (filters.caseStatus.length) p.set('case_status', filters.caseStatus.join(','));
  if (filters.intent.length) p.set('intent', filters.intent.join(','));
  if (filters.days !== DEFAULT_DAYS) p.set('days', String(filters.days));
  if (filters.q.trim()) p.set('q', filters.q.trim());
  if (filters.sort !== 'urgency') p.set('sort', filters.sort);
  return p;
}

/**
 * The canonical search string for `search` when it differs (legacy view, unknown or messy values), else null.
 * The page replaces the URL with it once, so links, the back button and the queue pane all agree.
 */
export function canonicalQueueSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const canonical = toQueueParams(parseQueueParams(params)).toString();
  return canonical === params.toString() ? null : canonical;
}

/** The legacy server view behind a view (`sla_breached` is `all` + the sla refinement). */
export function serverFilterOf(view: QueueView): QueueFilter {
  return view === 'sla_breached' ? 'all' : view;
}

/** GET /api/crm/queue query for the filters (CSV values, defaults not sent). */
export function toQueueQuery(filters: QueueFilters): QueueQuery {
  const query: QueueQuery = { filter: serverFilterOf(filters.view) };
  const q = filters.q.trim();
  if (q) query.q = q;
  if (filters.vertical.length) query.vertical = filters.vertical.join(',');
  if (filters.queue.length) query.queue = filters.queue.join(',');
  if (filters.priority.length) query.priority = filters.priority.join(',');
  if (filters.assignee) query.assignee = filters.assignee;
  // The "Past SLA" view is the breached refinement; it wins over a different SLA choice.
  if (filters.view === 'sla_breached') query.sla = 'breached';
  else if (filters.sla.length) query.sla = filters.sla.join(',');
  if (filters.caseStatus.length) query.case_status = filters.caseStatus.join(',');
  if (filters.intent.length) query.intent = filters.intent.join(',');
  if (filters.days !== DEFAULT_DAYS) query.days = String(filters.days);
  return query;
}

/** Stable string for a query (query keys, comparisons): keys sorted, empty values left out. */
export function queueQueryKey(query: QueueQuery): string {
  return Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v ?? ''}`)
    .join('&');
}

/** The counts query of the rail and the facets: the same period, no view, search or refinements. */
export function overviewQuery(days: number = DEFAULT_DAYS): QueueQuery {
  return days === DEFAULT_DAYS ? { filter: 'all' } : { filter: 'all', days: String(days) };
}

export function isRefinementActive(filters: QueueFilters, key: RefinementKey): boolean {
  if (key === 'days') return filters.days !== DEFAULT_DAYS;
  if (key === 'assignee') return filters.assignee !== '';
  if (key === 'sla' && filters.view === 'sla_breached') return false;
  return filters[key].length > 0;
}

/** Number of active refinements (one per dimension, not per value). */
export function countRefinements(filters: QueueFilters, keys: readonly RefinementKey[] = REFINEMENT_KEYS): number {
  return keys.filter((k) => isRefinementActive(filters, k)).length;
}

export function hasRefinements(filters: QueueFilters): boolean {
  return countRefinements(filters) > 0;
}

export interface FilterChip {
  key: RefinementKey;
  /** Raw values (codes, ids or the number of days) for the label. */
  values: string[];
}

/** One removable chip per active refinement, in display order. */
export function activeChips(filters: QueueFilters): FilterChip[] {
  return REFINEMENT_KEYS.filter((k) => isRefinementActive(filters, k)).map((key) => {
    if (key === 'days') return { key, values: [String(filters.days)] };
    if (key === 'assignee') return { key, values: [filters.assignee] };
    return { key, values: [...filters[key]] };
  });
}

/** Resets one refinement to its default. */
export function removeRefinement(filters: QueueFilters, key: RefinementKey): QueueFilters {
  if (key === 'days') return { ...filters, days: DEFAULT_DAYS };
  if (key === 'assignee') return { ...filters, assignee: '' };
  return { ...filters, [key]: [] };
}

/** "Clear filters": every refinement back to its default; the view, search and sort stay. */
export function clearRefinements(filters: QueueFilters): QueueFilters {
  return { ...DEFAULT_FILTERS, view: filters.view, q: filters.q, sort: filters.sort };
}

/** Adds or removes one value of a multi-value refinement, keeping the canonical order of `allowed`. */
export function toggleValue<T extends string>(values: readonly T[], value: T, allowed: readonly T[]): T[] {
  const next = values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
  return allowed.filter((a) => next.includes(a));
}

/** Base-set size from the facets (every conversation has exactly one priority), or null without facets. */
export function baseTotal(facets: { priority?: Record<string, number> } | undefined): number | null {
  if (!facets?.priority) return null;
  return Object.values(facets.priority).reduce((sum, n) => sum + n, 0);
}
