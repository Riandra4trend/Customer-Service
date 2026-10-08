import { describe, expect, it } from 'vitest';
import type { ChatMessage, ConversationEvent, ConversationSnapshot } from '../../lib/api/types';
import {
  actionsEnabled,
  chatReducer,
  currentAgentName,
  feedbackTargetId,
  firstCustomerLine,
  foldHistoryMessages,
  hasConversationContent,
  initialChatState,
  isAiWorking,
  mergeMessage,
  transcriptMessages,
  type ChatState,
  type OutboxEntry,
} from './chatState';

const CID = 'cnv_1';
const T0 = Date.parse('2026-09-27T10:00:00Z');

function conv(patch: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    id: CID,
    customer_id: 'CUS-1001',
    status: 'AI_ACTIVE',
    handler: 'AI',
    ai_paused: false,
    current_order_id: null,
    language: 'id',
    last_seq: 0,
    created_at: '2026-09-27T09:00:00+00:00',
    last_activity_at: '2026-09-27T09:00:00+00:00',
    pending_action: null,
    csat: null,
    case_reference: null,
    queue_position: null,
    eta_minutes: null,
    cs_hours_open: null,
    cs_opens_at: null,
    cs_hours: '06.00-24.00 WIB',
    ...patch,
  };
}

function msg(id: string, seq: number, patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    conversation_id: CID,
    seq,
    role: 'customer',
    author_name: 'Budi Santoso',
    content: `text ${id}`,
    state: 'COMPLETED',
    client_message_id: null,
    reply_to_id: null,
    citations: [],
    cards: [],
    suggested_actions: [],
    attachments: [],
    feedback: null,
    created_at: new Date(T0 + seq * 1000).toISOString(),
    completed_at: null,
    ...patch,
  };
}

function ev<T extends ConversationEvent['type']>(type: T, fields: Record<string, unknown>): ConversationEvent {
  return { type, conversation_id: CID, audience: 'all', ts: '2026-09-27T10:00:00+00:00', ...fields } as unknown as ConversationEvent;
}

/** A snapshot as the server sends it: last_seq is the highest seq, whatever order the messages come in. */
function loaded(messages: ChatMessage[] = [], c: Partial<ConversationSnapshot> = {}): ChatState {
  const lastSeq = Math.max(0, ...messages.map((m) => m.seq));
  return chatReducer(initialChatState, { type: 'reset', conversation: conv({ last_seq: lastSeq, ...c }), messages });
}

function apply(state: ChatState, ...events: ConversationEvent[]): ChatState {
  return events.reduce((s, e) => chatReducer(s, { type: 'event', event: e, now: T0 }), state);
}

function outboxEntry(clientId: string, patch: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientId,
    content: 'hello',
    action: null,
    attachments: [],
    createdAt: new Date(T0).toISOString(),
    status: 'sending',
    acked: false,
    messageId: null,
    error: null,
    errorMessage: null,
    attempts: 1,
    ...patch,
  };
}

describe('chatReducer: loading', () => {
  it('reset sorts by seq and takes the conversation last_seq as the baseline', () => {
    const s = loaded([msg('b', 3), msg('a', 1)]);
    expect(s.messages.map((m) => m.id)).toEqual(['a', 'b']);
    expect(s.lastSeq).toBe(3);
  });

  it('ignores events of another conversation', () => {
    const s = loaded([msg('a', 1)]);
    const next = chatReducer(s, {
      type: 'event',
      now: T0,
      event: { ...ev('message', { seq: 5, message: msg('x', 5) }), conversation_id: 'cnv_other' },
    });
    expect(next).toBe(s);
  });
});

describe('chatReducer: seq rules (contract 4.6)', () => {
  it('applies a persisted event only when seq > lastSeq and never re-applies a replay', () => {
    let s = loaded([msg('a', 1)]);
    s = apply(s, ev('message', { seq: 4, message: msg('b', 4) }));
    expect(s.lastSeq).toBe(4);
    const replay = apply(s, ev('message', { seq: 4, message: msg('b', 4, { content: 'changed' }) }));
    expect(replay).toBe(s);
    // Gaps (staff-only events) are fine.
    s = apply(s, ev('message', { seq: 9, message: msg('c', 9) }));
    expect(s.messages.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('never advances lastSeq from an ack', () => {
    let s = loaded([msg('a', 1)]);
    s = chatReducer(s, { type: 'outboxAdd', entry: outboxEntry('c1') });
    s = chatReducer(s, { type: 'outboxAcked', clientId: 'c1', messageId: 'msg_new' });
    expect(s.lastSeq).toBe(1);
    expect(s.outbox[0]).toMatchObject({ acked: true, messageId: 'msg_new' });
    // The message event with the same seq as the ack still applies.
    s = apply(s, ev('message', { seq: 2, message: msg('msg_new', 2, { client_message_id: 'c1', state: 'RECEIVED' }) }));
    expect(s.outbox).toHaveLength(0);
    expect(s.messages.at(-1)?.id).toBe('msg_new');
  });
});

describe('chatReducer: streaming (contract 4.8)', () => {
  it('accumulates deltas, resets them, and replaces them with message.completed', () => {
    let s = loaded([msg('q', 1, { state: 'PROCESSING' })]);
    s = apply(
      s,
      ev('message', { seq: 2, message: msg('ai', 2, { role: 'ai', content: '', state: 'GENERATING', reply_to_id: 'q' }) }),
      ev('message.delta', { message_id: 'ai', delta: 'Pesanan ' }),
      ev('message.delta', { message_id: 'ai', delta: 'Anda' }),
    );
    expect(s.streaming.ai).toBe('Pesanan Anda');
    s = apply(s, ev('message.reset', { message_id: 'ai' }));
    expect(s.streaming.ai).toBe('');
    s = apply(s, ev('message.delta', { message_id: 'ai', delta: 'Final' }));
    s = apply(s, ev('message.completed', { seq: 3, message_id: 'ai', message: msg('ai', 2, { role: 'ai', content: 'Final text [S1]', state: 'COMPLETED' }) }));
    expect(s.streaming.ai).toBeUndefined();
    expect(s.messages.find((m) => m.id === 'ai')?.content).toBe('Final text [S1]');
    expect(s.progress).toBeNull();
  });

  it('creates a placeholder bubble for a delta of an unknown message (joined mid-stream)', () => {
    let s = loaded([msg('q', 1)]);
    s = apply(s, ev('message.delta', { message_id: 'ai', delta: 'Halo' }));
    const placeholder = s.messages.find((m) => m.id === 'ai');
    expect(placeholder).toMatchObject({ role: 'ai', state: 'GENERATING' });
    // The authoritative message takes the real seq and position.
    s = apply(s, ev('message.completed', { seq: 3, message_id: 'ai', message: msg('ai', 2, { role: 'ai', content: 'Halo Budi', state: 'COMPLETED' }) }));
    expect(s.messages.map((m) => [m.id, m.seq])).toEqual([
      ['q', 1],
      ['ai', 2],
    ]);
  });

  it('a creation-time payload never undoes a completed message, and a null rating never erases one', () => {
    const completed = msg('ai', 2, { role: 'ai', content: 'done', state: 'COMPLETED', feedback: 'up' });
    const creation = msg('ai', 2, { role: 'ai', content: '', state: 'GENERATING', feedback: null });
    expect(mergeMessage(completed, creation)).toMatchObject({ content: 'done', state: 'COMPLETED', feedback: 'up' });
    const final = msg('ai', 2, { role: 'ai', content: 'final', state: 'COMPLETED', feedback: null });
    expect(mergeMessage(completed, final)).toMatchObject({ content: 'final', feedback: 'up' });
  });
});

describe('chatReducer: message states (contract 4.10)', () => {
  it('copies a batch state to earlier in-flight customer messages only', () => {
    let s = loaded([
      msg('old', 1, { state: 'COMPLETED' }),
      msg('b1', 2, { state: 'RECEIVED' }),
      msg('b2', 3, { state: 'RECEIVED' }),
    ]);
    s = apply(s, ev('message', { seq: 4, message: msg('later', 4, { state: 'RECEIVED' }) }));
    s = apply(s, ev('message.state', { seq: 5, message_id: 'b2', state: 'PROCESSING' }));
    const states = Object.fromEntries(s.messages.map((m) => [m.id, m.state]));
    expect(states).toEqual({ old: 'COMPLETED', b1: 'PROCESSING', b2: 'PROCESSING', later: 'RECEIVED' });
    expect(s.progress).toEqual({ kind: 'thinking' });
  });

  it('tracks progress: retrieving, then the tool being run, then nothing once answered', () => {
    let s = loaded([msg('q', 1, { state: 'RECEIVED' })]);
    s = apply(s, ev('message.state', { seq: 2, message_id: 'q', state: 'RETRIEVING' }));
    expect(s.progress).toEqual({ kind: 'retrieving' });
    s = apply(s, ev('tool.started', { tool: 'get_order', display: { id: 'Mengecek pesanan', en: 'Checking the order' } }));
    s = apply(s, ev('message.state', { seq: 3, message_id: 'q', state: 'TOOL_CALLING' }));
    expect(s.progress).toEqual({ kind: 'tool', display: { id: 'Mengecek pesanan', en: 'Checking the order' } });
    s = apply(s, ev('message.state', { seq: 4, message_id: 'q', state: 'COMPLETED' }));
    expect(s.progress).toBeNull();
  });

  it('FAILED is not copied to other messages and drops the streamed text of the orphaned placeholder', () => {
    let s = loaded([msg('a', 1, { state: 'PROCESSING' }), msg('b', 2, { state: 'PROCESSING' })]);
    s = apply(
      s,
      ev('message', { seq: 3, message: msg('ai', 3, { role: 'ai', content: '', state: 'GENERATING', reply_to_id: 'b' }) }),
      ev('message.delta', { message_id: 'ai', delta: 'half an ans' }),
      ev('message.state', { seq: 4, message_id: 'b', state: 'FAILED' }),
    );
    expect(s.messages.find((m) => m.id === 'a')?.state).toBe('PROCESSING');
    expect(s.messages.find((m) => m.id === 'b')?.state).toBe('FAILED');
    expect(s.streaming.ai).toBeUndefined();
    expect(s.progress).toBeNull();
  });
});

describe('chatReducer: handoff and status (contract 4.8, 4.11)', () => {
  it('tracks waiting, the agent by first name, typing, and return to AI', () => {
    let s = loaded([msg('q', 1)]);
    s = apply(
      s,
      ev('conversation.status', { seq: 2, status: 'WAITING_FOR_AGENT', handler: 'AI', ai_paused: true, queue: 'fraud_review' }),
      ev('handoff', { seq: 3, status: 'waiting_for_agent', queue: 'fraud_review', case_reference: 'CS-ABC123' }),
    );
    expect(s.conversation).toMatchObject({ status: 'WAITING_FOR_AGENT', case_reference: 'CS-ABC123' });
    s = apply(
      s,
      ev('conversation.status', { seq: 4, status: 'HUMAN_ACTIVE', handler: 'HUMAN', ai_paused: true, agent_name: 'Dimas' }),
      ev('handoff', { seq: 5, status: 'agent_joined', agent_name: 'Dimas', case_reference: 'CS-ABC123' }),
      ev('agent.typing', { agent_name: 'Dimas' }),
    );
    expect(currentAgentName(s)).toBe('Dimas');
    expect(s.agentTyping?.name).toBe('Dimas');
    expect(chatReducer(s, { type: 'agentTypingExpired', now: T0 + 1000 }).agentTyping).not.toBeNull();
    expect(chatReducer(s, { type: 'agentTypingExpired', now: T0 + 5000 }).agentTyping).toBeNull();
    // An agent message ends the typing indicator.
    const replied = apply(s, ev('message', { seq: 6, message: msg('ag', 6, { role: 'agent', author_name: 'Dimas' }) }));
    expect(replied.agentTyping).toBeNull();

    s = apply(
      s,
      ev('conversation.status', { seq: 7, status: 'AI_ACTIVE', handler: 'AI', ai_paused: false }),
      ev('handoff', { seq: 8, status: 'returned_to_ai' }),
    );
    expect(s.conversation).toMatchObject({ status: 'AI_ACTIVE', case_reference: null });
    expect(s.agentName).toBeNull();
  });

  it('marks a reopened conversation until the next status change', () => {
    let s = loaded([msg('q', 1)], { status: 'RESOLVED', ai_paused: true });
    s = apply(s, ev('conversation.status', { seq: 2, status: 'AI_ACTIVE', handler: 'AI', ai_paused: false, reopened: true }));
    expect(s.reopened).toBe(true);
    s = apply(s, ev('conversation.status', { seq: 3, status: 'WAITING_FOR_AGENT', handler: 'AI', ai_paused: true }));
    expect(s.reopened).toBe(false);
  });

  it('falls back to the latest agent message author for the agent name', () => {
    const s = loaded([msg('a', 1, { role: 'agent', author_name: 'Rina Wulandari' })], { status: 'HUMAN_ACTIVE' });
    expect(currentAgentName(s)).toBe('Rina');
  });
});

describe('chatReducer: snapshots', () => {
  it('merges a fresh snapshot (un-evented fields) without moving lastSeq', () => {
    let s = loaded([msg('q', 1)]);
    s = apply(s, ev('message', { seq: 2, message: msg('ai', 2, { role: 'ai', state: 'GENERATING', content: '' }) }));
    const pending = { id: 'pa_1', type: 'awaiting_order' as const, order_id: null, expires_at: '2026-09-27T10:15:00+00:00' };
    s = chatReducer(s, {
      type: 'snapshot',
      conversation: conv({ last_seq: 5, pending_action: pending, language: 'en' }),
      messages: [msg('q', 1), msg('ai', 2, { role: 'ai', content: 'Which order?', state: 'COMPLETED' })],
    });
    expect(s.conversation?.pending_action).toEqual(pending);
    expect(s.conversation?.language).toBe('en');
    expect(s.lastSeq).toBe(2);
    expect(s.messages.find((m) => m.id === 'ai')?.content).toBe('Which order?');
  });

  it('a snapshot older than the applied events does not move the status back', () => {
    let s = loaded([msg('q', 1)]);
    s = apply(s, ev('conversation.status', { seq: 6, status: 'WAITING_FOR_AGENT', handler: 'AI', ai_paused: true }));
    s = chatReducer(s, { type: 'snapshot', conversation: conv({ last_seq: 4, status: 'AI_ACTIVE' }), messages: [] });
    expect(s.conversation?.status).toBe('WAITING_FOR_AGENT');
  });

  it('a resumed join refreshes the conversation fields but keeps the local cursor', () => {
    let s = loaded([msg('q', 3)]);
    s = chatReducer(s, { type: 'joined', conversation: conv({ last_seq: 40, current_order_id: 'ORD-10001' }) });
    expect(s.lastSeq).toBe(3);
    expect(s.joined).toBe(true);
    expect(s.conversation?.current_order_id).toBe('ORD-10001');
    expect(chatReducer(s, { type: 'socketDown' }).joined).toBe(false);
  });
});

describe('outbox', () => {
  it('shows optimistic bubbles after the stored messages, with delivery status', () => {
    let s = loaded([msg('a', 1)]);
    s = chatReducer(s, { type: 'outboxAdd', entry: outboxEntry('c1', { content: '', attachments: [{ id: 'att_1', filename: 'x.png', mime_type: 'image/png', size: 10 }] }) });
    s = chatReducer(s, { type: 'outboxAdd', entry: outboxEntry('c2') });
    s = chatReducer(s, { type: 'outboxFailed', clientId: 'c2', error: 'rate_limited' });
    const list = transcriptMessages(s.messages, s.outbox, CID, 'Budi');
    expect(list.map((m) => m.id)).toEqual(['a', 'local:c1', 'local:c2']);
    expect(list[1]).toMatchObject({ content: '[photo]', localStatus: 'sending' });
    expect(list[2]).toMatchObject({ localStatus: 'failed' });
    s = chatReducer(s, { type: 'outboxRetry', clientId: 'c2' });
    expect(s.outbox[1]).toMatchObject({ status: 'sending', error: null });
  });

  it('an ack for a message already in the list removes the bubble; a stored REST message replaces it', () => {
    let s = loaded([msg('a', 1, { client_message_id: 'c1' })]);
    s = chatReducer(s, { type: 'outboxAdd', entry: outboxEntry('c1') });
    s = chatReducer(s, { type: 'outboxAcked', clientId: 'c1', messageId: 'a' });
    expect(s.outbox).toHaveLength(0);
    s = chatReducer(s, { type: 'outboxAdd', entry: outboxEntry('c2') });
    s = chatReducer(s, { type: 'outboxStored', message: msg('b', 2, { client_message_id: 'c2', state: 'RECEIVED' }) });
    expect(s.outbox).toHaveLength(0);
    expect(s.messages.at(-1)?.id).toBe('b');
  });

  it('a failure after the ack is ignored (the server has the message)', () => {
    let s = loaded();
    s = chatReducer(s, { type: 'outboxAdd', entry: outboxEntry('c1') });
    s = chatReducer(s, { type: 'outboxAcked', clientId: 'c1', messageId: 'm' });
    s = chatReducer(s, { type: 'outboxFailed', clientId: 'c1', error: 'network' });
    expect(s.outbox[0]?.status).toBe('sending');
  });
});

describe('selectors', () => {
  it('the AI is typing while the latest customer message is in flight and unanswered', () => {
    const base = loaded([msg('q', 1, { state: 'PROCESSING', created_at: new Date(T0).toISOString() })]);
    expect(isAiWorking(base, T0)).toBe(true);
    // A visible GENERATING bubble shows its own indicator.
    const streaming = apply(base, ev('message', { seq: 2, message: msg('ai', 2, { role: 'ai', state: 'GENERATING', content: '', reply_to_id: 'q' }) }));
    expect(isAiWorking(streaming, T0)).toBe(false);
    // Paused conversations never show the AI typing.
    const paused = chatReducer(base, { type: 'event', now: T0, event: ev('conversation.status', { seq: 3, status: 'WAITING_FOR_AGENT', handler: 'AI', ai_paused: true }) });
    expect(isAiWorking(paused, T0)).toBe(false);
    // An old RECEIVED message is stuck, not being worked on.
    const stuck = loaded([msg('q', 1, { state: 'RECEIVED', created_at: new Date(T0).toISOString() })]);
    expect(isAiWorking(stuck, T0 + 10_000)).toBe(true);
    expect(isAiWorking(stuck, T0 + 10 * 60_000)).toBe(false);
  });

  it('suggested actions are live only on the latest AI message, before the customer answered', () => {
    const chips = [{ label: 'ORD-1', action: { type: 'select_order' as const, order_id: 'ORD-1' } }];
    let s = loaded([msg('q', 1), msg('old', 2, { role: 'ai', suggested_actions: chips }), msg('ai', 3, { role: 'ai', suggested_actions: chips })]);
    expect(actionsEnabled(s, 'ai')).toBe(true);
    expect(actionsEnabled(s, 'old')).toBe(false);
    s = apply(s, ev('message', { seq: 4, message: msg('q2', 4) }));
    expect(actionsEnabled(s, 'ai')).toBe(false);
    const paused = loaded([msg('ai', 1, { role: 'ai', suggested_actions: chips })], { status: 'HUMAN_ACTIVE' });
    expect(actionsEnabled(paused, 'ai')).toBe(false);
  });

  it('feedback goes on the latest completed answer only, never on a question back or a handoff', () => {
    const q = msg('q', 1);
    const answer = msg('a1', 2, { role: 'ai', content: 'Refund diproses 1-3 hari kerja.', reply_to_id: 'q' });
    expect(feedbackTargetId(loaded([q, answer]), T0)).toBe('a1');
    // Only the latest one: an older answer loses its thumbs once a newer answer arrives.
    const q2 = msg('q2', 3);
    const answer2 = msg('a2', 4, { role: 'ai', content: 'Voucher berlaku sampai besok.', reply_to_id: 'q2' });
    expect(feedbackTargetId(loaded([q, answer, q2, answer2]), T0)).toBe('a2');
    // A clarifying question (choices to pick from, or a live pending action) is not an answer.
    const which = msg('a3', 4, {
      role: 'ai',
      content: 'Pesanan yang mana?',
      suggested_actions: [{ label: 'ORD-10001', action: { type: 'select_order', order_id: 'ORD-10001' } }],
    });
    expect(feedbackTargetId(loaded([q, answer, q2, which]), T0)).toBeNull();
    const photo = msg('a4', 4, { role: 'ai', content: 'Kirim foto barangnya ya.' });
    const pending = { id: 'pa_1', type: 'awaiting_photo' as const, order_id: 'ORD-10008', expires_at: new Date(T0 + 60_000).toISOString() };
    expect(feedbackTargetId(loaded([q, answer, q2, photo], { pending_action: pending }), T0)).toBeNull();
    expect(feedbackTargetId(loaded([q, answer, q2, photo], { pending_action: pending }), T0 + 120_000)).toBe('a4');
    // A handoff acknowledgement answers an escalated message; waiting or human-handled conversations get none.
    const escalated = msg('q3', 3, { state: 'ESCALATED' });
    const ack = msg('a5', 4, { role: 'ai', content: 'Baik, saya hubungkan ke tim CS.', reply_to_id: 'q3' });
    expect(feedbackTargetId(loaded([q, answer, escalated, ack], { status: 'RESOLVED' }), T0)).toBeNull();
    expect(feedbackTargetId(loaded([q, answer], { status: 'WAITING_FOR_AGENT' }), T0)).toBeNull();
    const agent = msg('ag', 3, { role: 'agent', author_name: 'Dimas Pratama', content: 'Halo, saya bantu cek.' });
    expect(feedbackTargetId(loaded([q, answer, agent], { status: 'RESOLVED' }), T0)).toBeNull();
    // Still streaming, or empty: nothing to rate yet.
    expect(feedbackTargetId(loaded([q, msg('a6', 2, { role: 'ai', content: '', state: 'COMPLETED' })]), T0)).toBeNull();
  });

  it('welcome shows only for an empty conversation', () => {
    expect(hasConversationContent(loaded())).toBe(false);
    expect(hasConversationContent(loaded([msg('ai', 1, { role: 'ai', content: '', state: 'COMPLETED' })]))).toBe(false);
    expect(hasConversationContent(loaded([msg('q', 1)]))).toBe(true);
  });

  it('the history preview is the first line of the first real customer message', () => {
    expect(firstCustomerLine([msg('p', 1, { content: '[photo]' }), msg('q', 2, { content: 'Pesanan saya di mana?\nSudah lama' })])).toBe(
      'Pesanan saya di mana?',
    );
    expect(firstCustomerLine([msg('a', 1, { role: 'ai' })])).toBeNull();
  });

  it('folds /history events into messages for "load earlier"', () => {
    const folded = foldHistoryMessages([
      ev('message', { seq: 1, message: msg('q', 1, { state: 'RECEIVED' }) }),
      ev('message.state', { seq: 2, message_id: 'q', state: 'PROCESSING' }),
      ev('message', { seq: 3, message: msg('ai', 3, { role: 'ai', content: '', state: 'GENERATING' }) }),
      ev('message.completed', { seq: 4, message_id: 'ai', message: msg('ai', 3, { role: 'ai', content: 'Halo', state: 'COMPLETED' }) }),
      ev('message.state', { seq: 5, message_id: 'q', state: 'COMPLETED' }),
    ]);
    expect(folded.map((m) => [m.id, m.state, m.content])).toEqual([
      ['q', 'COMPLETED', 'text q'],
      ['ai', 'COMPLETED', 'Halo'],
    ]);
  });
});

describe('chatReducer: queue info and CSAT (api-core handoff)', () => {
  it('keeps queue position, wait and hours from handoff and queue.updated, and clears them on return to the AI', () => {
    let s = apply(
      loaded([msg('m1', 1)]),
      ev('handoff', { seq: 2, status: 'waiting_for_agent', case_reference: 'CS-ABC123', queue_position: 3, eta_minutes: 12, cs_hours_open: true, cs_opens_at: null, cs_hours: '06.00-24.00 WIB' }),
    );
    expect(s.conversation).toMatchObject({ case_reference: 'CS-ABC123', queue_position: 3, eta_minutes: 12, cs_hours_open: true });
    s = apply(s, ev('queue.updated', { seq: 3, queue_position: 1, eta_minutes: 4, cs_hours_open: true, cs_opens_at: null, cs_hours: '06.00-24.00 WIB', case_reference: 'CS-ABC123' }));
    expect(s.conversation).toMatchObject({ queue_position: 1, eta_minutes: 4 });
    s = apply(s, ev('handoff', { seq: 4, status: 'returned_to_ai', by: 'customer', case_reference: 'CS-ABC123' }));
    expect(s.conversation).toMatchObject({ case_reference: null, queue_position: null, eta_minutes: null });
  });

  it('stores the rating from conversation.csat', () => {
    const s = apply(loaded([msg('m1', 1)], { status: 'RESOLVED' }), ev('conversation.csat', { seq: 2, csat: { score: 4, comment: 'Cepat', at: '2026-09-27T10:05:00+00:00' } }));
    expect(s.conversation?.csat).toEqual({ score: 4, comment: 'Cepat', at: '2026-09-27T10:05:00+00:00' });
  });
});
