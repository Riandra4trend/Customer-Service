/**
 * Pure CRM rules (no React): SLA state, who may do what in a conversation (contract/crm.md 5.3 + ownership
 * rule), applying live conversation events onto the REST snapshot, queue views and small parsers.
 */
import { ACTIVE_CASE_STATUSES, IN_FLIGHT_MESSAGE_STATES, OPEN_CONVERSATION_STATUSES } from '../../lib/api';
import type { CaseStatus, ChatMessage, ConversationStatus, PersistedConversationEvent } from '../../lib/api';
import { parseApiDate } from '../../lib/format';
import type { QueueSort } from './queue/filters';
import type { CaseNote, ConversationDetail, CrmCase, QueueItem, TimelineEvent } from './types';

// ------------------------------------------------------------------------------------------------
// Cases and SLA
// ------------------------------------------------------------------------------------------------
export function isActiveCaseStatus(status: CaseStatus | null | undefined): boolean {
  return !!status && (ACTIVE_CASE_STATUSES as readonly string[]).includes(status);
}

export function isCaseActive(c: Pick<CrmCase, 'status'> | null | undefined): boolean {
  return isActiveCaseStatus(c?.status);
}

export function isOpenConversation(status: ConversationStatus): boolean {
  return (OPEN_CONVERSATION_STATUSES as readonly string[]).includes(status);
}

export type SlaTone = 'none' | 'ok' | 'soon' | 'breached';

export interface SlaInfo {
  tone: SlaTone;
  /** Milliseconds until the due time (negative once breached); null when there is no active case. */
  msLeft: number | null;
}

/** Amber once 15 minutes or a quarter of the SLA window remain. */
const SOON_MS = 15 * 60_000;

/**
 * Live SLA state from the client clock (the server's `sla_minutes_left` is only a snapshot). Only active
 * cases can be at risk or breached.
 */
export function slaInfo(c: Pick<CrmCase, 'status' | 'sla_due_at' | 'created_at'> | null | undefined, now: number): SlaInfo {
  if (!c || !isCaseActive(c)) return { tone: 'none', msLeft: null };
  const due = parseApiDate(c.sla_due_at).getTime();
  if (Number.isNaN(due)) return { tone: 'none', msLeft: null };
  const left = due - now;
  if (left <= 0) return { tone: 'breached', msLeft: left };
  const created = parseApiDate(c.created_at).getTime();
  const windowMs = Number.isNaN(created) ? 0 : Math.max(0, due - created);
  const soon = left <= SOON_MS || (windowMs > 0 && left <= windowMs * 0.25);
  return { tone: soon ? 'soon' : 'ok', msLeft: left };
}

/** "mm:ss" for a countdown under one hour. */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Short duration for one-line chips: "12:04" under an hour (a live countdown; `clock: false` gives "12m"
 * instead, e.g. for time overdue, where "12:04" would read like a time of day), "3j 51m" / "3h 51m" under a
 * day, "10h 2j" / "10d 2h" beyond (id: hari/jam/menit, en: d/h/m).
 */
export function compactDuration(ms: number, lang: 'id' | 'en', { clock = true }: { clock?: boolean } = {}): string {
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  const u = lang === 'id' ? { d: 'h', h: 'j', m: 'm' } : { d: 'd', h: 'h', m: 'm' };
  if (minutes < 60) return clock ? clockText(ms) : `${Math.max(1, minutes)}${u.m}`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return hours ? `${days}${u.d} ${hours}${u.h}` : `${days}${u.d}`;
  const mins = minutes % 60;
  return mins ? `${hours}${u.h} ${mins}${u.m}` : `${hours}${u.h}`;
}

/** Angry is red, frustrated or negative amber (someone should look), the rest neutral. */
export function sentimentTone(sentiment: string | null | undefined): 'danger' | 'attention' | 'neutral' {
  if (sentiment === 'angry') return 'danger';
  if (sentiment === 'frustrated' || sentiment === 'negative') return 'attention';
  return 'neutral';
}

// ------------------------------------------------------------------------------------------------
// Text
// ------------------------------------------------------------------------------------------------
/** Plain one-line preview of AI markdown ("**ORD-1**" -> "ORD-1", "[S1]" markers dropped). */
export function plainPreview(text: string): string {
  return text
    .replace(/\[S\d+\]/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>]+/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------------------------------------
// What the signed-in staff member may do in a conversation
// ------------------------------------------------------------------------------------------------
export type ComposerBlock = 'readOnly' | 'resolved' | 'ownedByOther' | 'notTakenOver';

export interface Abilities {
  caseActive: boolean;
  ownerIsMe: boolean;
  /** Someone else owns the conversation (by id). */
  ownedByOther: boolean;
  /** Owner rule passes: nobody owns it, I do, or I may act on others' conversations (crm:assign). */
  ownerOk: boolean;
  takeover: { show: boolean; fromName: string | null };
  returnToAi: { show: boolean; blockedByQueue: string | null };
  resolve: boolean;
  rejectClaim: boolean;
  escalate: boolean;
  assign: boolean;
  addNote: boolean;
  composer: { enabled: true } | { enabled: false; reason: ComposerBlock };
}

export function computeAbilities(detail: Pick<ConversationDetail, 'conversation' | 'case' | 'can'>, meId: string | null | undefined): Abilities {
  const { conversation: conv, case: c, can } = detail;
  const owner = conv.assigned_agent_id;
  const ownerIsMe = !!owner && owner === meId;
  const ownedByOther = !!owner && owner !== meId;
  const ownerOk = !owner || ownerIsMe || can.assign;
  const caseActive = isCaseActive(c);
  const open = isOpenConversation(conv.status);

  const takeoverShow = can.takeover && open && !(conv.status === 'HUMAN_ACTIVE' && ownerIsMe) && ownerOk;
  const returnShow =
    can.takeover && (conv.status === 'HUMAN_ACTIVE' || conv.status === 'WAITING_FOR_AGENT') && ownerOk;
  const blockedByQueue = caseActive && c && !c.allow_return_to_ai ? c.queue : null;

  let composer: Abilities['composer'];
  if (!can.reply) composer = { enabled: false, reason: 'readOnly' };
  else if (!open) composer = { enabled: false, reason: 'resolved' };
  else if (!ownerOk) composer = { enabled: false, reason: 'ownedByOther' };
  else if (conv.status !== 'HUMAN_ACTIVE') composer = { enabled: false, reason: 'notTakenOver' };
  else composer = { enabled: true };

  return {
    caseActive,
    ownerIsMe,
    ownedByOther,
    ownerOk,
    takeover: { show: takeoverShow, fromName: takeoverShow && ownedByOther ? conv.assigned_agent_name : null },
    returnToAi: { show: returnShow, blockedByQueue },
    resolve: can.resolve && caseActive && ownerOk,
    rejectClaim: can.resolve && caseActive && ownerOk,
    escalate: can.reply && caseActive,
    assign: can.assign && caseActive,
    addNote: can.reply && !!c,
    composer,
  };
}

// ------------------------------------------------------------------------------------------------
// Live events on top of the REST snapshot
// ------------------------------------------------------------------------------------------------
const TIMELINE_TYPES = new Set(['tool.completed', 'retrieval', 'handoff', 'conversation.status', 'agent.action', 'case.note']);

function upsertMessage(messages: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = messages.findIndex((m) => m.id === message.id);
  if (index >= 0) {
    const next = messages.slice();
    next[index] = message;
    return next;
  }
  const next = [...messages, message];
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

/**
 * Applies persisted conversation events (seq > snapshot.conversation.last_seq, ascending) onto the REST
 * snapshot. The view is always "snapshot + newer events", so a refetch that raced a live event never loses it.
 */
export function applyConversationEvents(detail: ConversationDetail, events: readonly PersistedConversationEvent[]): ConversationDetail {
  let next = detail;
  for (const event of events) {
    if (event.seq <= next.conversation.last_seq) continue;
    let { messages, timeline, notes, conversation } = next;
    switch (event.type) {
      case 'message':
        messages = upsertMessage(messages, event.message);
        break;
      case 'message.completed':
        messages = upsertMessage(messages, event.message);
        break;
      case 'message.state': {
        const target = messages.find((m) => m.id === event.message_id);
        messages = messages.map((m) => {
          if (m.id === event.message_id) return { ...m, state: event.state };
          // One AI turn can answer several customer messages; the event names only the last one.
          if (target && m.role === 'customer' && m.seq < target.seq && IN_FLIGHT_MESSAGE_STATES.includes(m.state)) {
            return { ...m, state: event.state };
          }
          return m;
        });
        break;
      }
      case 'conversation.status':
        conversation = { ...conversation, status: event.status, handler: event.handler, ai_paused: event.ai_paused };
        break;
      default:
        break;
    }
    if (TIMELINE_TYPES.has(event.type) && !timeline.some((e) => e.seq === event.seq)) {
      timeline = [...timeline, event as TimelineEvent];
    }
    if (event.type === 'case.note' && next.case && !notes.some((n) => n.id === event.note_id)) {
      const note: CaseNote = { id: event.note_id, author_name: event.author_name, body: event.body, created_at: event.ts };
      notes = [...notes, note];
    }
    next = { ...next, messages, timeline, notes, conversation: { ...conversation, last_seq: event.seq } };
  }
  return next;
}

// ------------------------------------------------------------------------------------------------
// Queue rows
// ------------------------------------------------------------------------------------------------
export function isBreached(item: QueueItem, now: number): boolean {
  return slaInfo(item.case, now).tone === 'breached';
}

/** Server order is urgency order (active cases by priority then SLA, then recent activity); keep it. */
export function sortQueue(items: readonly QueueItem[], sort: QueueSort): QueueItem[] {
  if (sort === 'urgency') return [...items];
  return [...items].sort((a, b) => parseApiDate(b.last_activity_at).getTime() - parseApiDate(a.last_activity_at).getTime());
}

/** MARKET, FOOD, or null when no order is involved. A missing vertical on an order row means MARKET. */
export function rowVertical(item: Pick<QueueItem, 'vertical' | 'order_id' | 'case'>): 'MARKET' | 'FOOD' | null {
  const v = (item.vertical ?? '').toUpperCase();
  if (v === 'FOOD') return 'FOOD';
  if (v === 'MARKET') return 'MARKET';
  if (v === 'NONE') return null;
  return item.order_id || item.case?.order_id ? 'MARKET' : null;
}

/** Any vertical value (order detail, customer rows) -> MARKET | FOOD; missing or unknown means MARKET. */
export function verticalOf(value: string | null | undefined): 'MARKET' | 'FOOD' {
  return (value ?? '').toUpperCase() === 'FOOD' ? 'FOOD' : 'MARKET';
}

// ------------------------------------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------------------------------------
/** "25.000", "Rp 25.000", "25000" -> 25000; anything without digits -> null. */
export function parseRupiahInput(text: string): number | null {
  const digits = text.replace(/[^\d]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : null;
}

/** 25000 -> "25.000" (id-ID grouping, both languages, like formatRupiah). */
export function groupRupiah(n: number | null): string {
  if (n === null) return '';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function newClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** "Dimas Pratama" -> "Dimas". */
export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}
