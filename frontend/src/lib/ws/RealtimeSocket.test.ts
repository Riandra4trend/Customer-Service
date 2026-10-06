import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerServerFrame } from './events';
import { backoffDelay, DEFAULT_BACKOFF, type WebSocketLike } from './RealtimeSocket';
import { classifySeq, CustomerSocket, StaffSocket } from './sockets';

/** Minimal controllable WebSocket double. */
class FakeWebSocket implements WebSocketLike {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  // --- test controls ---
  serverOpen() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  serverSend(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  }
  serverClose(code: number, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason, wasClean: code !== 1006 } as CloseEvent);
  }
  static last(): FakeWebSocket {
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!ws) throw new Error('no socket created');
    return ws;
  }
}

const customerOk = { type: 'auth.ok', user: { id: 'usr_1', name: 'Budi', customer_id: 'CUS-1001' } };
const staffOk = { type: 'auth.ok', user: { id: 'usr_2', name: 'Dimas', role: 'CUSTOMER_SERVICE_AGENT' } };

function makeCustomer(overrides: Partial<ConstructorParameters<typeof CustomerSocket>[0]> = {}) {
  return new CustomerSocket({
    getToken: () => 'tok',
    WebSocketImpl: FakeWebSocket,
    url: 'ws://test/ws/customer-service',
    random: () => 1, // deterministic: the full backoff delay
    ...overrides,
  });
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('backoffDelay', () => {
  it('grows exponentially up to the cap, with jitter in [50%, 100%]', () => {
    expect(backoffDelay(0, DEFAULT_BACKOFF, () => 1)).toBe(500);
    expect(backoffDelay(1, DEFAULT_BACKOFF, () => 1)).toBe(1000);
    expect(backoffDelay(3, DEFAULT_BACKOFF, () => 1)).toBe(4000);
    expect(backoffDelay(20, DEFAULT_BACKOFF, () => 1)).toBe(30_000);
    expect(backoffDelay(3, DEFAULT_BACKOFF, () => 0)).toBe(2000);
  });
});

describe('RealtimeSocket handshake and dispatch', () => {
  it('authenticates with the first frame and reports open only after auth.ok', () => {
    const socket = makeCustomer();
    const states: string[] = [];
    socket.onStateChange(() => states.push(socket.getState()));
    socket.connect();
    const ws = FakeWebSocket.last();
    expect(ws.url).toBe('ws://test/ws/customer-service');
    expect(socket.getState()).toBe('connecting');
    ws.serverOpen();
    expect(ws.sent[0]).toEqual({ type: 'auth', token: 'tok' });
    expect(socket.send({ type: 'typing' })).toBe(false); // nothing before auth.ok
    ws.serverSend(customerOk);
    expect(socket.getState()).toBe('open');
    expect(socket.send({ type: 'typing' })).toBe(true);
    expect(states).toContain('open');
  });

  it('answers server pings with pong and does not forward them', () => {
    const socket = makeCustomer();
    const frames: CustomerServerFrame[] = [];
    socket.subscribe((f) => frames.push(f));
    socket.connect();
    const ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(customerOk);
    ws.serverSend({ type: 'ping', ts: 1 });
    expect(ws.sent.at(-1)).toEqual({ type: 'pong' });
    expect(frames.map((f) => f.type)).toEqual(['auth.ok']);
  });

  it('dispatches typed events to every subscriber and ignores malformed frames', () => {
    const socket = makeCustomer();
    const a = vi.fn();
    const b = vi.fn();
    socket.subscribe(a);
    const off = socket.subscribe(b);
    socket.connect();
    const ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(customerOk);
    ws.onmessage?.({ data: 'not json' } as MessageEvent);
    ws.onmessage?.({ data: '[]' } as MessageEvent);
    off();
    ws.serverSend({ type: 'message.delta', conversation_id: 'c', message_id: 'm', delta: 'Hai', audience: 'all', ts: '' });
    expect(a).toHaveBeenCalledTimes(2);
    expect(a.mock.calls[1]?.[0]).toMatchObject({ type: 'message.delta', delta: 'Hai' });
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('RealtimeSocket reconnect policy', () => {
  it('reconnects with exponential backoff after 4408 and reports reconnect: true', () => {
    const socket = makeCustomer();
    const auths: boolean[] = [];
    socket.onAuthenticated((info) => auths.push(info.reconnect));
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverSend(customerOk);

    FakeWebSocket.last().serverClose(4408);
    expect(socket.getState()).toBe('reconnecting');
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // Second failure before auth: the delay doubles.
    FakeWebSocket.last().serverClose(1006);
    vi.advanceTimersByTime(999);
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverSend(customerOk);
    expect(socket.getState()).toBe('open');
    expect(socket.getSnapshot().attempt).toBe(0);
    expect(auths).toEqual([false, true]);
  });

  it('never retries a 4403 (wrong account kind)', () => {
    const onForbidden = vi.fn();
    const socket = makeCustomer({ onForbidden });
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverSend({ type: 'auth.error', message: 'Customer account required' });
    FakeWebSocket.last().serverClose(4403);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket.getState()).toBe('closed');
    expect(onForbidden).toHaveBeenCalledTimes(1);
  });

  it('on 4401 asks onAuthRejected: retries once, then stops', async () => {
    const onAuthRejected = vi.fn(({ attempt }: { attempt: number }) => attempt < 2);
    const socket = makeCustomer({ onAuthRejected });
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverClose(4401);
    await vi.advanceTimersByTimeAsync(500);
    expect(onAuthRejected).toHaveBeenLastCalledWith({ attempt: 1 });
    expect(FakeWebSocket.instances).toHaveLength(2);

    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverClose(4401);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onAuthRejected).toHaveBeenLastCalledWith({ attempt: 2 });
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(socket.getState()).toBe('closed');
  });

  it('does not reconnect after a client close()', () => {
    const socket = makeCustomer();
    socket.connect();
    const ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(customerOk);
    socket.close();
    expect(ws.closedWith?.code).toBe(1000);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket.getState()).toBe('closed');
  });

  it('stops (and reports expiry) when the token is gone at reconnect time', () => {
    let token: string | null = 'tok';
    const onExpired = vi.fn();
    const socket = makeCustomer({ getToken: () => token, onExpired });
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverSend(customerOk);
    token = null;
    FakeWebSocket.last().serverClose(1006);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket.getState()).toBe('closed');
    expect(onExpired).toHaveBeenCalled();
  });

  it('drops a silent connection after staleAfterMs and reconnects', () => {
    const socket = makeCustomer({ staleAfterMs: 4000 });
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverSend(customerOk);
    vi.advanceTimersByTime(5000);
    expect(FakeWebSocket.instances[0]?.closedWith?.code).toBe(4000);
    expect(socket.getState()).toBe('reconnecting');
    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});

describe('StaffSocket topics', () => {
  it('subscribes after auth, ref-counts topics and re-subscribes after a reconnect', () => {
    const socket = new StaffSocket({ getToken: () => 'tok', WebSocketImpl: FakeWebSocket, url: 'ws://test/ws/staff', random: () => 1 });
    socket.addTopic('crm');
    socket.connect();
    let ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(staffOk);
    expect(ws.sent).toContainEqual({ type: 'subscribe', topic: 'crm' });

    socket.addTopic('conversation:cnv_1');
    socket.addTopic('conversation:cnv_1');
    expect(ws.sent.filter((f) => f.topic === 'conversation:cnv_1')).toHaveLength(1);
    socket.removeTopic('conversation:cnv_1');
    expect(ws.sent).not.toContainEqual({ type: 'unsubscribe', topic: 'conversation:cnv_1' });
    socket.removeTopic('conversation:cnv_1');
    expect(ws.sent).toContainEqual({ type: 'unsubscribe', topic: 'conversation:cnv_1' });

    ws.serverClose(1012);
    vi.advanceTimersByTime(500);
    ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(staffOk);
    expect(ws.sent).toEqual([
      { type: 'auth', token: 'tok' },
      { type: 'subscribe', topic: 'crm' },
    ]);
    expect(socket.activeTopics).toEqual(['crm']);
  });
});

describe('classifySeq', () => {
  it('dedupes by seq; staff mode flags gaps, customer mode applies them', () => {
    expect(classifySeq(10, 10, 'customer')).toBe('duplicate');
    expect(classifySeq(10, 13, 'customer')).toBe('apply');
    expect(classifySeq(10, 11, 'staff')).toBe('apply');
    expect(classifySeq(10, 13, 'staff')).toBe('gap');
  });
});

describe('RealtimeSocket races and late listeners', () => {
  it('keeps exactly one live socket when retryNow() fires during the 4401 check', async () => {
    let resolveCheck: (retry: boolean) => void = () => undefined;
    const onAuthRejected = vi.fn(() => new Promise<boolean>((resolve) => (resolveCheck = resolve)));
    const socket = makeCustomer({ onAuthRejected });
    const frames = vi.fn();
    socket.subscribe(frames);
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverClose(4401);
    expect(socket.getState()).toBe('reconnecting');

    // "Reconnect now", the online event and a mounting consumer all wait for the check.
    socket.retryNow();
    socket.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);

    resolveCheck(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeWebSocket.instances).toHaveLength(2);
    socket.retryNow(); // a socket is already open: no second one
    expect(FakeWebSocket.instances).toHaveLength(2);

    const ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(customerOk);
    ws.serverSend({ type: 'message.delta', conversation_id: 'c', message_id: 'm', delta: 'x', audience: 'all', ts: '' });
    expect(frames).toHaveBeenCalledTimes(2); // auth.ok + delta, each once
    socket.dispose();
    expect(ws.closedWith?.code).toBe(1000);
  });

  it('tells a listener that subscribes after auth.ok about it once (replay)', async () => {
    const socket = makeCustomer();
    socket.connect();
    FakeWebSocket.last().serverOpen();
    FakeWebSocket.last().serverSend(customerOk);
    const late = vi.fn();
    socket.onAuthenticated(late);
    await Promise.resolve();
    expect(late).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenLastCalledWith({ user: customerOk.user, reconnect: false, replay: true });

    const unsubscribed = vi.fn();
    const off = socket.onAuthenticated(unsubscribed);
    off();
    await Promise.resolve();
    expect(unsubscribed).not.toHaveBeenCalled();
  });

  it('follow() joins fresh first, then resumes with last_seq after a reconnect', async () => {
    const socket = makeCustomer();
    let lastSeq: number | null = null;
    let conversationId: string | null = null;
    const afterJoin = vi.fn();
    socket.follow({ conversationId: () => conversationId, lastSeq: () => lastSeq, afterJoin });
    socket.connect();
    let ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(customerOk);
    expect(ws.sent.at(-1)).toEqual({ type: 'conversation.join' });
    expect(afterJoin).toHaveBeenCalledTimes(1);

    conversationId = 'cnv_1';
    lastSeq = 42;
    ws.serverClose(1006);
    await vi.advanceTimersByTimeAsync(500);
    ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(customerOk);
    expect(ws.sent.at(-1)).toEqual({ type: 'conversation.join', conversation_id: 'cnv_1', last_seq: 42 });
    expect(afterJoin).toHaveBeenLastCalledWith(expect.objectContaining({ reconnect: true }));
  });
});

describe('StaffSocket topic permissions', () => {
  it('never sends topics the user may not use and stops re-sending topics the server refused', () => {
    const socket = new StaffSocket({
      getToken: () => 'tok',
      WebSocketImpl: FakeWebSocket,
      url: 'ws://test/ws/staff',
      random: () => 1,
      canSubscribe: (topic) => topic !== 'ops',
    });
    socket.addTopic('crm');
    socket.addTopic('ops');
    socket.addTopic('cms');
    socket.connect();
    let ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(staffOk);
    expect(ws.sent.filter((f) => f.type === 'subscribe').map((f) => f.topic)).toEqual(['crm', 'cms']);
    ws.serverSend({ type: 'error', code: 'forbidden', message: "Cannot subscribe to 'cms'", ref: null });
    expect(socket.rejectedTopics.sort()).toEqual(['cms', 'ops']);

    ws.serverClose(1012);
    vi.advanceTimersByTime(500);
    ws = FakeWebSocket.last();
    ws.serverOpen();
    ws.serverSend(staffOk);
    expect(ws.sent.filter((f) => f.type === 'subscribe').map((f) => f.topic)).toEqual(['crm']);
    socket.removeTopic('cms');
    expect(ws.sent).not.toContainEqual({ type: 'unsubscribe', topic: 'cms' });
  });
});
