/**
 * Pure helpers for the Ops dashboard: window parsing, the gap-filled series (contract/ops.md 4.2), the
 * "no data" rules, orderings and number formatting. No React, fully unit tested.
 */
import { formatDuration, formatNumber, parseApiDate } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import type {
  AiMetrics,
  AssistCounts,
  ConversationMetrics,
  CsatScore,
  IntentCounts,
  OutcomeCounts,
  RagMetrics,
  SeriesBucket,
  SeriesSlot,
  WindowHours,
} from '../types';
import { CSAT_SCORES, WINDOW_HOURS } from '../types';

export const DEFAULT_WINDOW: WindowHours = 24;
const HOUR_MS = 3_600_000;

/** `?hours=` from the URL: one of 1, 24, 168, 720; anything else becomes 24 (contract 5.2). */
export function parseWindowParam(value: string | null | undefined): WindowHours {
  const n = Number(value);
  return (WINDOW_HOURS as readonly number[]).includes(n) ? (n as WindowHours) : DEFAULT_WINDOW;
}

/** Bucket size in ms: hourly up to 48 h, daily above (ops.py:94). */
export function bucketMs(hours: number): number {
  return (hours <= 48 ? 1 : 24) * HOUR_MS;
}

export function slotCount(hours: number): number {
  return Math.max(1, Math.ceil((hours * HOUR_MS) / bucketMs(hours)));
}

/**
 * Rebuilds the full, gap-filled grid from the sparse server series. The grid is anchored on the server's bucket
 * phase (a returned key) and on the time the response arrived, so client clock skew below half a bucket cannot
 * drop a bucket. Empty slots get 0 turns and a null latency (never a fake 0 ms). Idempotent for a full grid.
 */
export function rebuildSeries(series: readonly SeriesBucket[], hours: number, fetchedAt: number): SeriesSlot[] {
  if (series.length === 0) return [];
  const B = bucketMs(hours);
  const N = slotCount(hours);
  const first = series[0];
  if (!first) return [];
  const anchor = parseApiDate(first.t).getTime();
  if (Number.isNaN(anchor)) return [];
  const start = anchor + Math.round((fetchedAt - hours * HOUR_MS - anchor) / B) * B;
  const slots: SeriesSlot[] = Array.from({ length: N }, (_, i) => ({
    t: start + i * B,
    turns: 0,
    escalated: 0,
    avg_latency_ms: null,
  }));
  for (const b of series) {
    const t = parseApiDate(b.t).getTime();
    if (Number.isNaN(t)) continue;
    const i = Math.round((t - start) / B);
    const slot = slots[i];
    if (!slot) continue;
    slot.turns += b.turns;
    slot.escalated += b.escalated;
    slot.avg_latency_ms = b.avg_latency_ms;
  }
  return slots;
}

/** a / b, or null when b is 0 (no denominator, no rate). */
export function ratio(numerator: number, denominator: number): number | null {
  if (!denominator) return null;
  return numerator / denominator;
}

/** rag.avg_latency_ms is 0 rather than null without queries (contract Q4): treat that as no data. */
export function ragLatency(rag: RagMetrics): number | null {
  return rag.queries > 0 ? rag.avg_latency_ms : null;
}

/** rag.avg_top_score only averages queries with hits; with none it is 0, which means no data. */
export function ragTopScore(rag: RagMetrics): number | null {
  const withHits = rag.queries - rag.failures - rag.empty_results;
  return withHits > 0 ? rag.avg_top_score : null;
}

export function ragQueriesWithHits(rag: RagMetrics): number {
  return Math.max(0, rag.queries - rag.failures - rag.empty_results);
}

/** Suggestions used as-is or after an edit, over suggestions generated. */
export function assistAcceptance(assist: AssistCounts): number | null {
  const generated = assist.generated ?? 0;
  if (generated <= 0) return null;
  return ((assist.accepted ?? 0) + (assist.edited ?? 0)) / generated;
}

export const ASSIST_ORDER = ['generated', 'accepted', 'edited', 'regenerated', 'ignored'] as const;

/** Intents by count, descending; UNKNOWN always last (contract 5.2). */
export function sortedIntents(intents: IntentCounts): { key: string; count: number }[] {
  return Object.entries(intents)
    .filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => {
      if (a.key === 'UNKNOWN') return 1;
      if (b.key === 'UNKNOWN') return -1;
      return b.count - a.count || a.key.localeCompare(b.key);
    });
}

export const OUTCOME_ORDER = ['answered', 'action', 'needs_info', 'escalated', 'failed'] as const;

/** Outcomes in the fixed reading order, then anything unexpected (e.g. "unknown"); zero rows dropped. */
export function orderedOutcomes(outcomes: OutcomeCounts): { key: string; count: number }[] {
  const known = OUTCOME_ORDER.map((key) => ({ key, count: outcomes[key] ?? 0 }));
  const extra = Object.entries(outcomes)
    .filter(([key]) => !(OUTCOME_ORDER as readonly string[]).includes(key))
    .map(([key, count]) => ({ key, count: count ?? 0 }));
  return [...known, ...extra].filter((o) => o.count > 0);
}

export interface CsatSummary {
  /** Average score 1..5 (two decimals from the API). */
  avg: number;
  count: number;
  /** Share of ratings that are 4 or 5. */
  satisfied: number;
  /** Every score from 5 down to 1, zero counts included (a distribution reads best with its empty steps). */
  rows: { score: CsatScore; count: number }[];
}

/** Customer ratings given in the window (POST /api/chat/csat), or null when nobody rated a conversation. */
export function csatSummary(c: ConversationMetrics): CsatSummary | null {
  const count = c.csat_count ?? 0;
  if (count <= 0 || c.csat_avg === null || c.csat_avg === undefined) return null;
  const dist = c.csat_distribution ?? {};
  const rows = CSAT_SCORES.map((score) => ({ score, count: dist[score] ?? 0 }));
  return { avg: c.csat_avg, count, satisfied: ((dist['5'] ?? 0) + (dist['4'] ?? 0)) / count, rows };
}

export type HealthState = 'attention' | 'ok';

/**
 * LLM health hint (contract Q8), only meaningful with a real provider and enough turns: amber when more than
 * 5 % of LLM calls failed or more than 20 % of turns fell back to templates.
 */
export function llmHealth(ai: AiMetrics): HealthState | null {
  if (ai.provider !== 'gemini' || ai.turns < 10) return null;
  const errorRate = ratio(ai.gemini_errors, ai.llm_calls) ?? 0;
  const fallbackRate = ratio(ai.fallback_turns, ai.turns) ?? 0;
  return errorRate > 0.05 || fallbackRate > 0.2 ? 'attention' : 'ok';
}

// ---- formatting ---------------------------------------------------------------------------------

/** "136 ms", "1,2 detik" / "1.2 s". */
export function formatMs(ms: number, lang: Lang): string {
  if (ms < 1000) return `${formatNumber(Math.round(ms), lang)} ms`;
  const seconds = formatNumber(ms / 1000, lang, { maximumFractionDigits: ms < 10_000 ? 1 : 0 });
  return lang === 'id' ? `${seconds} detik` : `${seconds} s`;
}

/** "75,7%" / "75.7%" from a 0..1 fraction. */
export function formatPercent(fraction: number, lang: Lang, digits = 1): string {
  return formatNumber(fraction, lang, { style: 'percent', maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** "12,3 rb" / "12.3K" for token counts; small numbers stay exact. */
export function formatCompact(n: number, lang: Lang): string {
  if (Math.abs(n) < 10_000) return formatNumber(n, lang);
  return formatNumber(n, lang, { notation: 'compact', maximumFractionDigits: 1 });
}

/** Estimated cost in USD with up to four decimals ("$0.0123" / "US$0,0123"). */
export function formatUsd(amount: number, lang: Lang): string {
  return formatNumber(amount, lang, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

/** Whole minutes from the API: 0 means under a minute, which is a real value, not "no data". */
export function formatMinutes(minutes: number, lang: Lang): string {
  if (minutes <= 0) return lang === 'id' ? '< 1 menit' : '< 1 min';
  return formatDuration(minutes, lang);
}

/** "4,5" / "4.5" (an average rating out of 5). */
export function formatCsat(avg: number, lang: Lang): string {
  return formatNumber(avg, lang, { minimumFractionDigits: 1, maximumFractionDigits: 2 });
}

/** "0,506" / "0.506". */
export function formatScore(score: number, lang: Lang): string {
  return formatNumber(score, lang, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

/** Clean axis ticks from 0 to at least `max` (1, 2, 5 x 10^n steps). */
export function niceTicks(max: number, target = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
  const niceStep = Math.max(1, step);
  const top = Math.ceil(max / niceStep) * niceStep;
  const ticks: number[] = [];
  for (let v = 0; v <= top + niceStep / 2; v += niceStep) ticks.push(v);
  return ticks;
}
