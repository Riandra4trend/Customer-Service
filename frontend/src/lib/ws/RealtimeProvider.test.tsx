import { act, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createTestQueryClient, signInAs } from '../../test/render';
import { AuthProvider } from '../auth/AuthProvider';
import { sessionStore } from '../auth/session';
import { I18nProvider } from '../i18n/I18nProvider';
import type { ConversationEvent } from '../api/types';
import { RealtimeProvider, useFollowConversation, useRealtimeStatus, useStaffConversationEvents, useStaffSocket } from './RealtimeProvider';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closed = false;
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
  close() {
    this.closed = true;
    this.readyState = 3;
  }
}

function Consumer() {
  const { state, subscribe } = useStaffSocket(['crm']);
  const [last, setLast] = useState('');
  useEffect(() => subscribe((frame) => setLast(frame.type)), [subscribe]);
  return (
    <p>
      state:{state} last:{last}
    </p>
  );
}

function Observer() {
  const { state } = useRealtimeStatus();
  return <p>observer:{state}</p>;
}

describe('RealtimeProvider', () => {
  it('connects lazily on first use, authenticates, subscribes topics and closes on sign-out', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    FakeWebSocket.instances = [];
    signInAs('CUSTOMER_SERVICE_AGENT');
    const { rerender } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <I18nProvider initialLang="en">
          <AuthProvider>
            <RealtimeProvider>
              <Observer />
            </RealtimeProvider>
          </AuthProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    // Observing does not open a connection.
    expect(screen.getByText('observer:idle')).toBeInTheDocument();
    expect(FakeWebSocket.instances).toHaveLength(0);

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <I18nProvider initialLang="en">
          <AuthProvider>
            <RealtimeProvider>
              <Observer />
              <Consumer />
            </RealtimeProvider>
          </AuthProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toMatch(/^ws:\/\/.+\/ws\/staff$/);
    act(() => {
      ws.readyState = 1;
      ws.onopen?.(new Event('open'));
    });
    expect(ws.sent[0]).toEqual({ type: 'auth', token: sessionStore.getToken() });
    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'auth.ok', user: { id: 'u', name: 'Dimas', role: 'CUSTOMER_SERVICE_AGENT' } }) } as MessageEvent);
    });
    expect(ws.sent).toContainEqual({ type: 'subscribe', topic: 'crm' });
    expect(screen.getByText(/state:open/)).toBeInTheDocument();
    expect(screen.getByText('observer:open')).toBeInTheDocument();

    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'case.updated', topic: 'crm', case_id: 'c', conversation_id: null, status: 'OPEN' }) } as MessageEvent);
    });
    expect(screen.getByText(/last:case.updated/)).toBeInTheDocument();

    act(() => sessionStore.signOut('manual', { broadcast: false }));
    expect(ws.closed).toBe(true);
  });
});

function Providers({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <I18nProvider initialLang="en">
        <AuthProvider>
          <RealtimeProvider>{children}</RealtimeProvider>
        </AuthProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

function serverSend(ws: FakeWebSocket, frame: unknown) {
  act(() => {
    ws.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  });
}

function authenticate(ws: FakeWebSocket, user: unknown) {
  act(() => {
    ws.readyState = 1;
    ws.onopen?.(new Event('open'));
  });
  serverSend(ws, { type: 'auth.ok', user });
}

const persisted = (seq: number): ConversationEvent => ({
  type: 'message.state',
  message_id: `m${seq}`,
  state: 'COMPLETED',
  seq,
  conversation_id: 'cnv_1',
  audience: 'all',
  ts: '',
});

describe('useStaffConversationEvents', () => {
  it('subscribes the conversation, catches up after the subscription and repairs gaps in order', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    FakeWebSocket.instances = [];
    signInAs('CUSTOMER_SERVICE_AGENT');
    const applied: number[] = [];
    const fetchAfter = vi.fn(async (_id: string, after: number) => [6, 7].filter((s) => s > after).map(persisted));
    function View() {
      useStaffConversationEvents({
        conversationId: 'cnv_1',
        lastSeq: 5,
        fetchAfter,
        onEvent: (e) => applied.push('seq' in e ? e.seq : -1),
      });
      return null;
    }
    render(
      <Providers>
        <View />
      </Providers>,
    );
    const ws = FakeWebSocket.instances[0];
    authenticate(ws, { id: 'u', name: 'Dimas', role: 'CUSTOMER_SERVICE_AGENT' });
    expect(ws.sent).toContainEqual({ type: 'subscribe', topic: 'conversation:cnv_1' });
    serverSend(ws, { type: 'subscribed', topic: 'conversation:cnv_1' });
    await act(async () => {
      await Promise.resolve();
    });
    serverSend(ws, { ...persisted(9), topic: 'conversation:cnv_1' }); // 8 is missing
    serverSend(ws, { ...persisted(7), topic: 'conversation:cnv_1' }); // duplicate
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(applied).toEqual([6, 7, 9]);
    expect(fetchAfter).toHaveBeenCalledWith('cnv_1', 5, expect.any(AbortSignal));
    expect(fetchAfter).toHaveBeenCalledWith('cnv_1', 7, expect.any(AbortSignal));
  });
});

describe('useFollowConversation', () => {
  it('joins when the socket is already open (component mounted late) and resumes with last_seq', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    FakeWebSocket.instances = [];
    signInAs('CUSTOMER');
    function Early() {
      const { state } = useFollowConversation({ getConversationId: () => null, getLastSeq: () => null });
      return <p>early:{state}</p>;
    }
    function Late() {
      useFollowConversation({ getConversationId: () => 'cnv_9', getLastSeq: () => 12 });
      return null;
    }
    const { rerender } = render(
      <Providers>
        <Early />
      </Providers>,
    );
    const ws = FakeWebSocket.instances[0];
    authenticate(ws, { id: 'u', name: 'Budi', customer_id: 'CUS-1' });
    expect(ws.sent).toContainEqual({ type: 'conversation.join' });
    rerender(
      <Providers>
        <Early />
        <Late />
      </Providers>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(ws.sent).toContainEqual({ type: 'conversation.join', conversation_id: 'cnv_9', last_seq: 12 });
  });
});
