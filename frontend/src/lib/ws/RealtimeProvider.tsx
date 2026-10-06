import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { apiFetch, isApiError } from '../api/client';
import type { ConversationEvent, Permission } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { hasPermission, isStaffRole } from '../auth/permissions';
import { sessionStore } from '../auth/session';
import {
  conversationTopic,
  isConversationFrame,
  type CustomerAuthOk,
  type CustomerClientFrame,
  type StaffClientFrame,
  type StaffTopic,
} from './events';
import type { AuthenticatedInfo, RealtimeSocketOptions, SocketState } from './RealtimeSocket';
import { SeqTracker } from './seq';
import { CustomerSocket, StaffSocket, type FollowConversationOptions } from './sockets';

interface RealtimeContextValue {
  customer: CustomerSocket | null;
  staff: StaffSocket | null;
}

const RealtimeContext = createContext<RealtimeContextValue>({ customer: null, staff: null });

/** 4401 policy (contract/auth.md 5.8): expired -> sign out; else check /me, retry once, second 4401 -> sign out. */
async function handleAuthRejected({ attempt }: { attempt: number }): Promise<boolean> {
  if (attempt >= 2) {
    sessionStore.signOut('unauthorized');
    return false;
  }
  if (!sessionStore.getToken()) {
    sessionStore.signOut('expired');
    return false;
  }
  try {
    await apiFetch('/api/auth/me');
    return true; // it was the 10 s auth timeout: retry once
  } catch (error) {
    // A 401 already signed us out through the API client; a network error means "try again later".
    return !(isApiError(error) && error.status === 401);
  }
}

/** Permission the staff gateway requires per topic (ws.py `_topic_permission`). */
export function topicPermission(topic: StaffTopic): Permission | null {
  if (topic === 'crm' || topic.startsWith('conversation:')) return 'crm:read';
  if (topic === 'cms') return 'knowledge:read';
  if (topic === 'ops') return 'metrics:read';
  return null;
}

function canSubscribe(topic: StaffTopic): boolean {
  const permission = topicPermission(topic);
  return !!permission && hasPermission(sessionStore.getUser(), permission);
}

function socketOptions(): Omit<RealtimeSocketOptions, 'path'> {
  return {
    getToken: () => sessionStore.getToken(),
    onAuthRejected: handleAuthRejected,
    onExpired: () => sessionStore.signOut('expired'),
    onForbidden: () => {
      console.error('Realtime gateway rejected this account kind (4403): the app opened the wrong socket.');
    },
  };
}

/**
 * Owns one connection per tab per kind (customer or staff), created for the signed-in user and closed on
 * sign-out. Sockets connect lazily: the first `useCustomerSocket()` / `useStaffSocket()` consumer starts it.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { user, session } = useAuth();
  const kind = !user ? null : isStaffRole(user.role) ? 'staff' : 'customer';
  const token = session?.token ?? null;
  const [value, setValue] = useState<RealtimeContextValue>({ customer: null, staff: null });

  useEffect(() => {
    if (!kind || !token) return undefined;
    const next: RealtimeContextValue =
      kind === 'staff'
        ? { customer: null, staff: new StaffSocket({ ...socketOptions(), canSubscribe }) }
        : { customer: new CustomerSocket(socketOptions()), staff: null };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sockets are external resources created per session
    setValue(next);
    const offSignOut = sessionStore.onSignOut(() => {
      next.customer?.close();
      next.staff?.close();
    });
    return () => {
      offSignOut();
      next.customer?.dispose();
      next.staff?.dispose();
      setValue({ customer: null, staff: null });
    };
  }, [kind, token]);

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

const noopSubscribe = () => () => undefined;
const idleState = (): SocketState => 'idle';

function useSocketState(socket: CustomerSocket | StaffSocket | null): SocketState {
  return useSyncExternalStore(socket ? socket.onStateChange : noopSubscribe, socket ? socket.getState : idleState, idleState);
}

export interface CustomerSocketApi {
  state: SocketState;
  /** Returns false when not connected (keep an outbox and resend after `onAuthenticated`). */
  send: (frame: CustomerClientFrame) => boolean;
  subscribe: CustomerSocket['subscribe'];
  onAuthenticated: CustomerSocket['onAuthenticated'];
  /** `conversation.join` (fresh when lastSeq is null/undefined, else a resume). False when not connected. */
  join: (conversationId?: string | null, lastSeq?: number | null) => boolean;
  /** See CustomerSocket.follow (prefer the `useFollowConversation` hook). */
  follow: (options: FollowConversationOptions) => () => void;
  retryNow: () => void;
  socket: CustomerSocket | null;
}

const noop = () => undefined;
const unsubscribeNoop = () => noop;
const falseNoop = () => false;

/** The customer's shared socket (connects on first use). Only valid for CUSTOMER users. */
export function useCustomerSocket(): CustomerSocketApi {
  const { customer } = useContext(RealtimeContext);
  const state = useSocketState(customer);
  useEffect(() => {
    customer?.connect();
  }, [customer]);
  return useMemo(
    () => ({
      state,
      send: (frame: CustomerClientFrame) => customer?.send(frame) ?? false,
      subscribe: customer?.subscribe ?? unsubscribeNoop,
      onAuthenticated: customer?.onAuthenticated ?? unsubscribeNoop,
      join: customer ? (id?: string | null, lastSeq?: number | null) => customer.join(id, lastSeq) : falseNoop,
      follow: customer ? (options: FollowConversationOptions) => customer.follow(options) : unsubscribeNoop,
      retryNow: customer?.retryNow ?? noop,
      socket: customer,
    }),
    [customer, state],
  );
}

/** Keeps a value in a ref that is updated after every render (for callbacks read by long-lived listeners). */
function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

export interface UseFollowConversationOptions {
  /** Read at join time: the conversation to (re)join, null/undefined = open-or-create. */
  getConversationId: () => string | null | undefined;
  /** Read at join time: the last applied persisted seq, null/undefined for a fresh join. */
  getLastSeq: () => number | null | undefined;
  /** After each join (fresh or resumed): resend the unacked outbox with the original client_message_id. */
  afterJoin?: (info: AuthenticatedInfo<CustomerAuthOk['user']>) => void;
  /** Default true. */
  enabled?: boolean;
}

/**
 * Customer resume (contract/chat.md 4.7): joins after every `auth.ok`, with `last_seq` once known, and right
 * away when the socket is already open (e.g. coming back from the knowledge viewer). To switch conversations,
 * call `join(newId)` yourself and make the getters return the new id / seq.
 */
export function useFollowConversation({ getConversationId, getLastSeq, afterJoin, enabled = true }: UseFollowConversationOptions): CustomerSocketApi {
  const api = useCustomerSocket();
  const idRef = useLatest(getConversationId);
  const seqRef = useLatest(getLastSeq);
  const afterRef = useLatest(afterJoin);
  const { socket } = api;
  useEffect(() => {
    if (!socket || !enabled) return undefined;
    return socket.follow({
      conversationId: () => idRef.current(),
      lastSeq: () => seqRef.current(),
      afterJoin: (info) => afterRef.current?.(info),
    });
  }, [socket, enabled, idRef, seqRef, afterRef]);
  return api;
}

export interface StaffSocketApi {
  state: SocketState;
  /** For `typing` (crm:reply) and `resync` (crm:read) frames. Subscriptions are managed by `topics`. */
  send: (frame: StaffClientFrame) => boolean;
  subscribe: StaffSocket['subscribe'];
  onAuthenticated: StaffSocket['onAuthenticated'];
  retryNow: () => void;
  socket: StaffSocket | null;
}

/**
 * The staff socket, subscribed to `topics` while the calling component is mounted (ref-counted and re-sent
 * after every reconnect). Only subscribe to topics the user may use (crm/conversation:* need crm:read,
 * cms needs knowledge:read). Refetch REST state when `onAuthenticated` reports `reconnect: true`.
 */
export function useStaffSocket(topics: readonly StaffTopic[] = []): StaffSocketApi {
  const { staff } = useContext(RealtimeContext);
  const state = useSocketState(staff);
  const topicKey = [...topics].sort().join('|');

  useEffect(() => {
    staff?.connect();
  }, [staff]);

  useEffect(() => {
    if (!staff || !topicKey) return undefined;
    const list = topicKey.split('|') as StaffTopic[];
    list.forEach((t) => staff.addTopic(t));
    return () => list.forEach((t) => staff.removeTopic(t));
  }, [staff, topicKey]);

  return useMemo(
    () => ({
      state,
      send: (frame: StaffClientFrame) => staff?.send(frame) ?? false,
      subscribe: staff?.subscribe ?? unsubscribeNoop,
      onAuthenticated: staff?.onAuthenticated ?? unsubscribeNoop,
      retryNow: staff?.retryNow ?? noop,
      socket: staff,
    }),
    [staff, state],
  );
}

/** GET /api/crm/conversations/{id}/events?after_seq= (seq > after, ascending, max 500, staff-only events included). */
export async function fetchStaffConversationEvents(
  conversationId: string,
  afterSeq: number,
  signal?: AbortSignal,
): Promise<ConversationEvent[]> {
  const res = await apiFetch<{ events: ConversationEvent[] }>(`/api/crm/conversations/${encodeURIComponent(conversationId)}/events`, {
    query: { after_seq: Math.max(0, Math.floor(afterSeq)) },
    signal,
  });
  return res.events;
}

export interface UseStaffConversationEventsOptions {
  /** The open conversation (null = nothing to follow). */
  conversationId: string | null | undefined;
  /** `conversation.last_seq` from GET /api/crm/conversations/{id}. Live events are held until it is known. */
  lastSeq: number | null | undefined;
  /** Every event of this conversation exactly once, in seq order (ephemeral ones as they arrive). */
  onEvent: (event: ConversationEvent) => void;
  /** Override the catch-up fetch (default `fetchStaffConversationEvents`). */
  fetchAfter?: (conversationId: string, afterSeq: number, signal: AbortSignal) => Promise<readonly ConversationEvent[]>;
  /** A catch-up failed (network): refetch the detail to fill the hole. */
  onError?: (error: unknown) => void;
}

/**
 * Live transcript for a staff conversation view (contract/crm.md "Realtime"): subscribes `conversation:<id>`
 * while mounted, dedupes by seq, repairs gaps and catches up with REST after the subscription is confirmed and
 * after every reconnect. Returns the staff socket API (state for a ConnectionBanner, `send` for typing frames).
 */
export function useStaffConversationEvents({
  conversationId,
  lastSeq,
  onEvent,
  fetchAfter,
  onError,
}: UseStaffConversationEventsOptions): StaffSocketApi & { getLastSeq: () => number | null } {
  const api = useStaffSocket(conversationId ? [conversationTopic(conversationId)] : []);
  const onEventRef = useLatest(onEvent);
  const fetchRef = useLatest(fetchAfter);
  const onErrorRef = useLatest(onError);
  const trackerRef = useRef<SeqTracker<ConversationEvent> | null>(null);
  const { socket } = api;

  useEffect(() => {
    if (!conversationId) return undefined;
    const tracker = new SeqTracker<ConversationEvent>({
      mode: 'staff',
      apply: (event) => onEventRef.current(event),
      fetchAfter: (after, signal) => (fetchRef.current ?? fetchStaffConversationEvents)(conversationId, after, signal),
      onError: (error) => onErrorRef.current?.(error),
    });
    trackerRef.current = tracker;
    const topic = conversationTopic(conversationId);
    const off = socket?.subscribe((frame) => {
      if (frame.type === 'subscribed' && frame.topic === topic) {
        void tracker.catchUp(); // fills the window between the REST detail and the subscription
        return;
      }
      if (isConversationFrame(frame) && frame.topic === topic) {
        const { topic: _topic, ...event } = frame;
        void _topic;
        tracker.push(event);
      }
    });
    return () => {
      off?.();
      tracker.dispose();
      if (trackerRef.current === tracker) trackerRef.current = null;
    };
  }, [conversationId, socket, onEventRef, fetchRef, onErrorRef]);

  useEffect(() => {
    if (typeof lastSeq === 'number') void trackerRef.current?.start(lastSeq);
  }, [conversationId, socket, lastSeq]);

  const getLastSeq = useCallback(() => trackerRef.current?.lastSeq ?? null, []);
  return useMemo(() => ({ ...api, getLastSeq }), [api, getLastSeq]);
}

/**
 * Observes the socket state WITHOUT starting a connection (shell connection indicator).
 * `idle` means no feature has opened the socket yet.
 */
export function useRealtimeStatus(): { state: SocketState; kind: 'customer' | 'staff' | null; retryNow: () => void } {
  const { customer, staff } = useContext(RealtimeContext);
  const socket = staff ?? customer;
  const state = useSocketState(socket);
  return { state, kind: staff ? 'staff' : customer ? 'customer' : null, retryNow: socket?.retryNow ?? noop };
}
