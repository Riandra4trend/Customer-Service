/**
 * Client state of one customer conversation: a pure reducer that is the single code path for REST snapshots,
 * live WebSocket events, WebSocket replays and REST `/history` polling (contract/chat.md 5.3), plus the outbox of
 * not-yet-confirmed sends. Framework-free so every rule is unit tested.
 */
import type {
  AttachmentRef,
  ChatActionInput,
  ChatMessage,
  ConversationEvent,
  ConversationQueueInfo,
  ConversationSnapshot,
  FeedbackRating,
  MessageState,
  ToolDisplay,
} from '../../lib/api/types';
import { IN_FLIGHT_MESSAGE_STATES } from '../../lib/api/types';
import { parseApiDate } from '../../lib/format';
import type { TranscriptMessage } from '../../components/conversation';

/** What the AI is doing right now (rendered with the conversation language). */
export type Progress = { kind: 'thinking' } | { kind: 'retrieving' } | { kind: 'tool'; display: ToolDisplay };

export type OutboxError = 'rate_limited' | 'network' | 'rejected' | 'not_found';

export interface OutboxEntry {
  clientId: string;
  content: string;
  action: ChatActionInput | null;
  attachments: AttachmentRef[];
  createdAt: string;
  status: 'sending' | 'failed';
  /** A `message.ack` (or REST response) confirmed the server stored it; the `message` event may still be pending. */
  acked: boolean;
  messageId: string | null;
  error: OutboxError | null;
  /** Server text for rejected sends (e.g. "Unknown attachment"). */
  errorMessage: string | null;
  attempts: number;
}

export interface ChatState {
  conversation: ConversationSnapshot | null;
  /** Server messages sorted by seq. */
  messages: ChatMessage[];
  /** Last applied persisted seq (never advanced by acks). */
  lastSeq: number;
  /** message id -> accumulated `message.delta` text of AI messages still GENERATING. */
  streaming: Record<string, string>;
  progress: Progress | null;
  outbox: OutboxEntry[];
  /** From conversation.status / handoff events (the snapshot has no agent name). */
  agentName: string | null;
  agentTyping: { name: string; until: number } | null;
  /** `conversation.joined` seen for the loaded conversation on the current socket connection. */
  joined: boolean;
  /** Set by `conversation.status { reopened: true }` until the next status change. */
  reopened: boolean;
}

export const initialChatState: ChatState = {
  conversation: null,
  messages: [],
  lastSeq: 0,
  streaming: {},
  progress: null,
  outbox: [],
  agentName: null,
  agentTyping: null,
  joined: false,
  reopened: false,
};

export type ChatAction =
  /** A conversation was (re)loaded from scratch (bootstrap, switch, new conversation). */
  | { type: 'reset'; conversation: ConversationSnapshot; messages: ChatMessage[] }
  /** A later snapshot of the loaded conversation: merged, never moves backwards. */
  | { type: 'snapshot'; conversation: ConversationSnapshot; messages: ChatMessage[]; advanceSeq?: boolean }
  | { type: 'joined'; conversation: ConversationSnapshot; messages?: ChatMessage[] }
  | { type: 'socketDown' }
  | { type: 'event'; event: ConversationEvent; now: number }
  | { type: 'outboxAdd'; entry: OutboxEntry }
  | { type: 'outboxAttempt'; clientId: string }
  | { type: 'outboxAcked'; clientId: string; messageId: string }
  | { type: 'outboxStored'; message: ChatMessage }
  | { type: 'outboxFailed'; clientId: string; error: OutboxError; message?: string | null }
  | { type: 'outboxRetry'; clientId: string }
  | { type: 'outboxRemove'; clientId: string }
  | { type: 'feedback'; messageId: string; rating: FeedbackRating | null }
  | { type: 'agentTypingExpired'; now: number };

// ------------------------------------------------------------------------------------------ message merging

const TERMINAL: readonly MessageState[] = ['COMPLETED', 'ESCALATED', 'DELIVERED', 'FAILED'];

/** Message states only move forward within a turn: a stale payload must never move one back. */
export function stateRank(state: MessageState): number {
  if (TERMINAL.includes(state)) return 4;
  switch (state) {
    case 'RECEIVED':
      return 0;
    case 'PROCESSING':
      return 1;
    case 'GENERATING':
      return 3;
    default:
      return 2; // RETRIEVING, TOOL_CALLING, WAITING_FOR_TOOL
  }
}

/** Placeholder AI bubbles created from a delta before their `message` event sort after everything else. */
const SYNTHETIC_SEQ = Number.MAX_SAFE_INTEGER - 1_000_000;

export function isSynthetic(message: ChatMessage): boolean {
  return message.seq >= SYNTHETIC_SEQ;
}

/**
 * Merges a server copy into the local one: the more advanced state wins (a creation-time `message` payload or a
 * slower REST snapshot never undoes `message.completed`), and a local rating is never erased by an event's null.
 */
export function mergeMessage(local: ChatMessage | undefined, incoming: ChatMessage): ChatMessage {
  if (!local) return incoming;
  const feedback = incoming.feedback ?? local.feedback;
  if (stateRank(incoming.state) < stateRank(local.state)) {
    return { ...local, seq: isSynthetic(local) ? incoming.seq : local.seq, feedback };
  }
  return { ...incoming, feedback };
}

function upsert(messages: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const index = messages.findIndex((m) => m.id === incoming.id);
  if (index >= 0) {
    const merged = mergeMessage(messages[index], incoming);
    const next = messages.slice();
    next[index] = merged;
    if (merged.seq !== messages[index]?.seq) next.sort(bySeq);
    return next;
  }
  const next = [...messages, incoming];
  // Common case: appended in order.
  const prev = messages[messages.length - 1];
  if (prev && prev.seq > incoming.seq) next.sort(bySeq);
  return next;
}

function bySeq(a: ChatMessage, b: ChatMessage): number {
  return a.seq - b.seq;
}

function dropStored(outbox: OutboxEntry[], messages: readonly ChatMessage[]): OutboxEntry[] {
  if (outbox.length === 0) return outbox;
  const ids = new Set(messages.map((m) => m.client_message_id).filter((x): x is string => !!x));
  const msgIds = new Set(messages.map((m) => m.id));
  const next = outbox.filter((o) => !ids.has(o.clientId) && !(o.messageId && msgIds.has(o.messageId)));
  return next.length === outbox.length ? outbox : next;
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function placeholderAi(conversationId: string, id: string, now: number): ChatMessage {
  return {
    id,
    conversation_id: conversationId,
    seq: SYNTHETIC_SEQ,
    role: 'ai',
    author_name: null,
    content: '',
    state: 'GENERATING',
    client_message_id: null,
    reply_to_id: null,
    citations: [],
    cards: [],
    suggested_actions: [],
    attachments: [],
    feedback: null,
    created_at: new Date(now).toISOString(),
    completed_at: null,
  };
}

// ------------------------------------------------------------------------------------------ events

function applyMessageState(state: ChatState, messageId: string, next: MessageState): ChatState {
  const target = state.messages.find((m) => m.id === messageId);
  if (!target) return state;
  let changed = false;
  const messages = state.messages.map((m) => {
    if (m.id === messageId) {
      if (m.state === next) return m;
      changed = true;
      return { ...m, state: next };
    }
    // Batching (4.10): only the last message of a batch gets events; earlier in-flight ones share its state.
    if (next !== 'FAILED' && m.role === 'customer' && m.seq < target.seq && IN_FLIGHT_MESSAGE_STATES.includes(m.state)) {
      changed = true;
      return { ...m, state: next };
    }
    return m;
  });
  let streaming = state.streaming;
  if (next === 'FAILED') {
    // Crashed turn (4.8): the placeholder that answered this message never completes; drop its streamed text.
    for (const m of state.messages) {
      if (m.role === 'ai' && m.reply_to_id === messageId && m.state === 'GENERATING') streaming = withoutKey(streaming, m.id);
    }
  }
  let progress = state.progress;
  switch (next) {
    case 'PROCESSING':
      progress = { kind: 'thinking' };
      break;
    case 'RETRIEVING':
      progress = { kind: 'retrieving' };
      break;
    case 'TOOL_CALLING':
    case 'WAITING_FOR_TOOL':
      progress = state.progress?.kind === 'tool' ? state.progress : { kind: 'thinking' };
      break;
    case 'GENERATING':
      progress = { kind: 'thinking' };
      break;
    default:
      progress = null;
  }
  return { ...state, messages: changed ? messages : state.messages, streaming, progress };
}

/** Queue position / wait / CS hours carried by `handoff` (waiting) and `queue.updated`; missing fields keep their value. */
function queueFields(event: Partial<ConversationQueueInfo>, conversation: ConversationSnapshot): ConversationQueueInfo {
  return {
    queue_position: event.queue_position !== undefined ? event.queue_position : conversation.queue_position,
    eta_minutes: event.eta_minutes !== undefined ? event.eta_minutes : conversation.eta_minutes,
    cs_hours_open: event.cs_hours_open !== undefined ? event.cs_hours_open : conversation.cs_hours_open,
    cs_opens_at: event.cs_opens_at !== undefined ? event.cs_opens_at : conversation.cs_opens_at,
    cs_hours: event.cs_hours ?? conversation.cs_hours,
  };
}

function applyEvent(state: ChatState, event: ConversationEvent, now: number): ChatState {
  const conversation = state.conversation;
  if (!conversation || event.conversation_id !== conversation.id) return state;
  let s = state;
  if ('seq' in event && typeof event.seq === 'number') {
    if (event.seq <= s.lastSeq) return state; // replayed / duplicate
    s = { ...s, lastSeq: event.seq };
  }
  switch (event.type) {
    case 'message': {
      const m = event.message;
      let next: ChatState = { ...s, messages: upsert(s.messages, m) };
      if (m.client_message_id) next = { ...next, outbox: next.outbox.filter((o) => o.clientId !== m.client_message_id) };
      if (m.role === 'agent') next = { ...next, agentTyping: null };
      return next;
    }
    case 'message.completed':
      return {
        ...s,
        messages: upsert(s.messages, event.message),
        streaming: withoutKey(s.streaming, event.message_id),
        progress: null,
      };
    case 'message.state':
      return applyMessageState(s, event.message_id, event.state);
    case 'message.delta': {
      const known = s.messages.some((m) => m.id === event.message_id);
      return {
        ...s,
        messages: known ? s.messages : upsert(s.messages, placeholderAi(conversation.id, event.message_id, now)),
        streaming: { ...s.streaming, [event.message_id]: (s.streaming[event.message_id] ?? '') + event.delta },
      };
    }
    case 'message.reset':
      return { ...s, streaming: { ...s.streaming, [event.message_id]: '' } };
    case 'tool.started':
      return { ...s, progress: { kind: 'tool', display: event.display } };
    case 'conversation.status': {
      const next: ChatState = {
        ...s,
        conversation: { ...conversation, status: event.status, handler: event.handler, ai_paused: event.ai_paused },
        agentName: event.agent_name ?? s.agentName,
        reopened: !!event.reopened,
      };
      if (event.status !== 'AI_ACTIVE') next.progress = null;
      if (event.status === 'AI_ACTIVE' || event.status === 'RESOLVED' || event.status === 'CLOSED') next.agentTyping = null;
      return next;
    }
    case 'handoff': {
      if (event.status === 'returned_to_ai') {
        return {
          ...s,
          conversation: { ...conversation, case_reference: null, queue_position: null, eta_minutes: null, cs_hours_open: null, cs_opens_at: null },
          agentName: null,
          agentTyping: null,
        };
      }
      if (event.status === 'waiting_for_agent') {
        return {
          ...s,
          conversation: {
            ...conversation,
            ...queueFields(event, conversation),
            case_reference: event.case_reference || conversation.case_reference,
          },
        };
      }
      return {
        ...s,
        conversation: {
          ...conversation,
          case_reference: event.case_reference || conversation.case_reference,
          queue_position: null,
          eta_minutes: null,
        },
        agentName: event.agent_name,
      };
    }
    case 'queue.updated':
      return {
        ...s,
        conversation: { ...conversation, ...queueFields(event, conversation), case_reference: event.case_reference ?? conversation.case_reference },
      };
    case 'conversation.csat':
      return { ...s, conversation: { ...conversation, csat: event.csat } };
    case 'agent.typing':
      return { ...s, agentTyping: { name: event.agent_name, until: now + 4500 } };
    default:
      // tool.completed, retrieval (progress bookkeeping only), staff-only and unknown types.
      return s;
  }
}

// ------------------------------------------------------------------------------------------ reducer

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return {
        ...initialChatState,
        conversation: action.conversation,
        messages: [...action.messages].sort(bySeq),
        lastSeq: action.conversation.last_seq,
      };
    case 'snapshot': {
      if (!state.conversation || state.conversation.id !== action.conversation.id) return state;
      let messages = state.messages;
      for (const m of action.messages) messages = upsert(messages, m);
      let streaming = state.streaming;
      for (const m of action.messages) if (m.role === 'ai' && m.state !== 'GENERATING') streaming = withoutKey(streaming, m.id);
      // A snapshot older than what the socket already applied must not move the status back.
      const stale = action.conversation.last_seq < state.lastSeq;
      return {
        ...state,
        conversation: stale ? state.conversation : action.conversation,
        messages,
        streaming,
        outbox: dropStored(state.outbox, messages),
        lastSeq: action.advanceSeq ? Math.max(state.lastSeq, action.conversation.last_seq) : state.lastSeq,
      };
    }
    case 'joined': {
      if (!state.conversation || state.conversation.id !== action.conversation.id) return state;
      let messages = state.messages;
      for (const m of action.messages ?? []) messages = upsert(messages, m);
      return {
        ...state,
        // Fresh fields (pending_action, language...) but NOT last_seq: the replay of newer events follows.
        conversation: { ...action.conversation, last_seq: state.conversation.last_seq },
        messages,
        outbox: dropStored(state.outbox, messages),
        lastSeq: action.messages ? Math.max(state.lastSeq, action.conversation.last_seq) : state.lastSeq,
        joined: true,
      };
    }
    case 'socketDown':
      // Deltas are ephemeral: what was streamed so far is replaced by message.completed after the resume.
      return state.joined ? { ...state, joined: false } : state;
    case 'event':
      return applyEvent(state, action.event, action.now);
    case 'outboxAdd':
      return { ...state, outbox: [...state.outbox, action.entry] };
    case 'outboxAttempt':
      return mapOutbox(state, action.clientId, (o) => ({ ...o, attempts: o.attempts + 1 }));
    case 'outboxAcked': {
      if (state.messages.some((m) => m.id === action.messageId || m.client_message_id === action.clientId)) {
        return { ...state, outbox: state.outbox.filter((o) => o.clientId !== action.clientId) };
      }
      return mapOutbox(state, action.clientId, (o) => ({ ...o, acked: true, messageId: action.messageId, status: 'sending', error: null }));
    }
    case 'outboxStored': {
      const messages = upsert(state.messages, action.message);
      return { ...state, messages, outbox: state.outbox.filter((o) => o.clientId !== action.message.client_message_id) };
    }
    case 'outboxFailed':
      return mapOutbox(state, action.clientId, (o) =>
        o.acked ? o : { ...o, status: 'failed', error: action.error, errorMessage: action.message ?? null },
      );
    case 'outboxRetry':
      return mapOutbox(state, action.clientId, (o) => ({ ...o, status: 'sending', error: null, errorMessage: null }));
    case 'outboxRemove':
      return { ...state, outbox: state.outbox.filter((o) => o.clientId !== action.clientId) };
    case 'feedback': {
      const messages = state.messages.map((m) => (m.id === action.messageId ? { ...m, feedback: action.rating } : m));
      return { ...state, messages };
    }
    case 'agentTypingExpired':
      return state.agentTyping && state.agentTyping.until <= action.now ? { ...state, agentTyping: null } : state;
    default:
      return state;
  }
}

function mapOutbox(state: ChatState, clientId: string, fn: (o: OutboxEntry) => OutboxEntry): ChatState {
  let changed = false;
  const outbox = state.outbox.map((o) => {
    if (o.clientId !== clientId) return o;
    changed = true;
    return fn(o);
  });
  return changed ? { ...state, outbox } : state;
}

// ------------------------------------------------------------------------------------------ selectors

/** Server messages plus optimistic bubbles for the outbox (sorted after every stored message). */
export function transcriptMessages(
  messages: readonly ChatMessage[],
  outbox: readonly OutboxEntry[],
  conversationId: string,
  authorName: string,
): readonly TranscriptMessage[] {
  const pending: TranscriptMessage[] = outbox.map((o, i) => ({
    id: `local:${o.clientId}`,
    conversation_id: conversationId,
    seq: SYNTHETIC_SEQ + 1 + i,
    role: 'customer',
    author_name: authorName,
    content: o.content.trim() === '' && o.attachments.length > 0 ? '[photo]' : o.content,
    state: 'RECEIVED',
    client_message_id: o.clientId,
    reply_to_id: null,
    citations: [],
    cards: [],
    suggested_actions: [],
    attachments: o.attachments,
    feedback: null,
    created_at: o.createdAt,
    completed_at: null,
    localStatus: o.status === 'failed' ? 'failed' : o.acked ? undefined : 'sending',
  }));
  if (pending.length === 0) return messages;
  // Placeholder AI bubbles (synthetic seq) stay after the customer's own pending messages.
  const stored = messages.filter((m) => !isSynthetic(m));
  const synthetic = messages.filter((m) => isSynthetic(m));
  return [...stored, ...pending, ...synthetic];
}

const RECENT_RECEIVED_MS = 90_000;

/**
 * Whether to show "the AI is typing" as a separate row: the latest customer message is being worked on and no
 * AI bubble for it is visible yet (a GENERATING bubble shows its own indicator). A message still RECEIVED counts
 * only while the AI is active and it is recent (older ones can be stuck, 4.10).
 */
export function isAiWorking(state: ChatState, now: number): boolean {
  const conversation = state.conversation;
  if (!conversation || conversation.status !== 'AI_ACTIVE') return false;
  if (state.messages.some((m) => m.role === 'ai' && m.state === 'GENERATING' && isLiveGenerating(state, m))) return false;
  let lastCustomer: ChatMessage | undefined;
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const m = state.messages[i];
    if (m && m.role === 'customer') {
      lastCustomer = m;
      break;
    }
  }
  const hasPendingSend = state.outbox.some((o) => o.status === 'sending' && o.acked);
  if (!lastCustomer) return hasPendingSend;
  const later = state.messages.some((m) => m.seq > lastCustomer.seq && m.role !== 'customer' && m.state !== 'GENERATING');
  if (later) return hasPendingSend;
  if (lastCustomer.state === 'RECEIVED') {
    return now - parseApiDate(lastCustomer.created_at).getTime() < RECENT_RECEIVED_MS || hasPendingSend;
  }
  return IN_FLIGHT_MESSAGE_STATES.includes(lastCustomer.state) || hasPendingSend;
}

/** A GENERATING AI message that will render (not an orphaned placeholder of a failed turn). */
function isLiveGenerating(state: ChatState, message: ChatMessage): boolean {
  if (state.streaming[message.id]) return true;
  if (message.content.trim()) return true;
  if (message.reply_to_id) {
    const answered = state.messages.find((m) => m.id === message.reply_to_id);
    if (answered?.state === 'FAILED') return false;
  }
  return !state.messages.some((m) => m.seq > message.seq && m.role !== 'customer');
}

/** The human agent's first name: from events, else the latest agent message. */
export function currentAgentName(state: ChatState): string | null {
  if (state.agentName) return firstName(state.agentName);
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const m = state.messages[i];
    if (m?.role === 'agent' && m.author_name) return firstName(m.author_name);
  }
  return null;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** Latest message that can carry suggested actions, and whether the customer already answered it. */
export function latestAiMessage(state: ChatState): ChatMessage | null {
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const m = state.messages[i];
    if (m?.role === 'ai' && m.state !== 'GENERATING') return m;
  }
  return null;
}

/**
 * Suggested actions are live only on the latest AI message, while the AI is active and before the customer has
 * written anything after it (contract/chat.md 4.12).
 */
export function actionsEnabled(state: ChatState, messageId: string): boolean {
  if (state.conversation?.status !== 'AI_ACTIVE') return false;
  const latest = latestAiMessage(state);
  if (!latest || latest.id !== messageId) return false;
  if (state.outbox.length > 0) return false;
  return !state.messages.some((m) => m.role === 'customer' && m.seq > latest.seq);
}

/** Suggested actions that ask the customer to choose: the AI is waiting for an answer, it did not give one. */
const QUESTION_ACTIONS: ReadonlySet<string> = new Set(['select_order', 'select_items', 'confirm', 'decline']);

/**
 * The one AI message that asks "was this helpful?": the latest completed answer. Never a question back to the
 * customer (a live pending action, or choices to pick from) and never a handoff acknowledgement (it answers an
 * escalated message, or the team took over after it).
 */
export function feedbackTargetId(state: ChatState, now: number): string | null {
  const conversation = state.conversation;
  if (!conversation || conversation.status === 'WAITING_FOR_AGENT' || conversation.status === 'HUMAN_ACTIVE') return null;
  const latest = latestAiMessage(state);
  if (!latest || latest.state !== 'COMPLETED' || !latest.content.trim()) return null;
  const pending = conversation.pending_action;
  if (pending && parseApiDate(pending.expires_at).getTime() > now) return null;
  if (latest.suggested_actions.some((a) => QUESTION_ACTIONS.has(a.action.type))) return null;
  const answered = latest.reply_to_id ? state.messages.find((m) => m.id === latest.reply_to_id) : undefined;
  if (answered?.state === 'ESCALATED') return null;
  if (state.messages.some((m) => m.seq > latest.seq && m.role === 'agent')) return null;
  return latest.id;
}

/** Visible messages exist (hidden placeholders excluded): used for the welcome state. */
export function hasConversationContent(state: ChatState): boolean {
  if (state.outbox.length > 0) return true;
  return state.messages.some((m) => m.role !== 'ai' || m.state === 'GENERATING' || m.content.trim() !== '' || m.cards.length > 0);
}

/** First line of the customer's first message (history list preview). */
export function firstCustomerLine(messages: readonly ChatMessage[]): string | null {
  const first = messages.find((m) => m.role === 'customer' && m.content.trim() && m.content.trim() !== '[photo]');
  return first ? first.content.trim().split('\n')[0]?.slice(0, 140) ?? null : null;
}

/**
 * Rebuilds messages from `/history` events (for messages older than the latest 100 of a snapshot): a `message`
 * event holds the creation-time copy, `message.completed` the final AI message, `message.state` later states.
 */
export function foldHistoryMessages(events: readonly ConversationEvent[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const ev of events) {
    if (ev.type === 'message' || ev.type === 'message.completed') {
      byId.set(ev.message.id, mergeMessage(byId.get(ev.message.id), ev.message));
    } else if (ev.type === 'message.state') {
      const m = byId.get(ev.message_id);
      if (m && stateRank(ev.state) >= stateRank(m.state)) byId.set(m.id, { ...m, state: ev.state });
    }
  }
  return [...byId.values()].sort(bySeq);
}
