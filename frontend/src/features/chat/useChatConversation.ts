import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isApiError } from '../../lib/api';
import type {
  AttachmentRef,
  ChatActionInput,
  ChatMessage,
  ConversationEvent,
  FeedbackRating,
  SuggestedAction,
} from '../../lib/api/types';
import { useAuth } from '../../lib/auth';
import { useFollowConversation, type CustomerServerFrame } from '../../lib/ws';
import { chatKeys, fetchHistory, fetchSnapshot, openSession, postCsat, postFeedback, postMessage, returnToAi } from './api';
import { chatReducer, foldHistoryMessages, initialChatState, type ChatAction, type ChatState, type OutboxEntry, type OutboxError } from './chatState';
import { newClientMessageId } from './ids';
import { readStoredConversation, writeStoredConversation } from './storage';
import type { SessionResponse } from './types';

/** Open-or-create target of the session query. */
const CURRENT = 'current';
/** Prefix of a "start a fresh conversation" target (unique per entry, so a cached session is never reused). */
const FRESH = 'new:';
/** No `message.ack` within this time: resend over REST (same client_message_id, 4.2). */
const ACK_TIMEOUT_MS = 10_000;
/** History polling while the socket is down (REST fallback, 4.7 step 7). */
const POLL_MS = 4000;
const NETWORK_RETRIES = 3;
/** Throttle of `typing` frames. */
const TYPING_EVERY_MS = 3000;
/** Debounce of the snapshot refetch for fields that change without an event (pending_action, language...). */
const REFETCH_DEBOUNCE_MS = 300;

interface ChatStore {
  getState: () => ChatState;
  dispatch: (action: ChatAction) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createChatStore(): ChatStore {
  let state = initialChatState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch: (action) => {
      const next = chatReducer(state, action);
      if (next === state) return;
      state = next;
      for (const l of [...listeners]) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface SendInput {
  content: string;
  action?: ChatActionInput | null;
  attachments?: AttachmentRef[];
}

function isConversationEvent(frame: CustomerServerFrame): frame is ConversationEvent {
  return 'conversation_id' in frame && typeof frame.conversation_id === 'string';
}

const REFETCH_EVENTS = new Set(['message.completed', 'conversation.status', 'handoff', 'conversation.csat']);

/** Where the chat starts: the stored / latest conversation (default), a given one, or a fresh one. */
export type ChatStart = { kind: 'resume' } | { kind: 'conversation'; id: string } | { kind: 'fresh'; key: string };

/**
 * The live customer conversation: bootstraps it (stored id, else open-or-create), follows it over the customer
 * socket (join + resume + replay), keeps the outbox (optimistic bubbles, acks, REST resend, retry), falls back to
 * REST + `/history` polling while the socket is down, and refetches the snapshot for un-evented fields.
 */
export function useChatConversation(start: ChatStart = { kind: 'resume' }) {
  const { user } = useAuth();
  const customerId = user?.customer_id ?? user?.id ?? 'anon';
  const queryClient = useQueryClient();
  const [store] = useState(createChatStore);
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [target, setTarget] = useState<string>(() =>
    start.kind === 'conversation' ? start.id : start.kind === 'fresh' ? `${FRESH}${start.key}` : (readStoredConversation(customerId) ?? CURRENT),
  );
  const [restInFlight, setRestInFlight] = useState(0);
  const [rateLimitedUntil, setRateLimitedUntil] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);

  const session = useQuery({
    queryKey: chatKeys.session(target),
    queryFn: async ({ signal }): Promise<SessionResponse> => {
      if (target === CURRENT) return openSession({ signal });
      if (target.startsWith(FRESH)) return openSession({ fresh: true, signal });
      try {
        return await fetchSnapshot(target, signal);
      } catch (error) {
        // A stored id of a conversation that is gone (or not ours): open-or-create instead (3.1).
        if (isApiError(error) && error.status === 404) {
          writeStoredConversation(customerId, null);
          return openSession({ signal });
        }
        throw error;
      }
    },
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const conversationId = state.conversation?.id ?? null;
  const socket = useFollowConversation({
    enabled: !!conversationId,
    getConversationId: () => store.getState().conversation?.id,
    getLastSeq: () => (store.getState().conversation ? store.getState().lastSeq : null),
    afterJoin: () => flushOutboxRef.current(),
  });
  const socketRef = useRef(socket);
  useEffect(() => {
    socketRef.current = socket;
  });

  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingAt = useRef(0);

  // ------------------------------------------------------------------ loading a conversation
  useEffect(() => {
    const data = session.data;
    if (!data) return;
    const current = store.getState().conversation;
    if (!current || current.id !== data.conversation.id) {
      store.dispatch({ type: 'reset', conversation: data.conversation, messages: data.messages });
      writeStoredConversation(customerId, data.conversation.id);
      // Switching while connected: join the new one now (the follower joins it on every later auth.ok).
      if (current) socketRef.current.join(data.conversation.id, data.conversation.last_seq);
    } else {
      store.dispatch({ type: 'snapshot', conversation: data.conversation, messages: data.messages });
    }
  }, [session.data, store, customerId]);

  const scheduleRefetch = useCallback(() => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(() => {
      refetchTimer.current = null;
      const id = store.getState().conversation?.id;
      if (!id) return;
      fetchSnapshot(id)
        .then((snap) => {
          store.dispatch({ type: 'snapshot', conversation: snap.conversation, messages: snap.messages });
          queryClient.setQueryData(chatKeys.snapshot(id), snap);
        })
        .catch(() => undefined);
      void queryClient.invalidateQueries({ queryKey: chatKeys.conversations() });
      void queryClient.invalidateQueries({ queryKey: chatKeys.orders() });
    }, REFETCH_DEBOUNCE_MS);
  }, [store, queryClient]);

  const applyEvent = useCallback(
    (event: ConversationEvent) => {
      store.dispatch({ type: 'event', event, now: Date.now() });
      if (REFETCH_EVENTS.has(event.type) && event.conversation_id === store.getState().conversation?.id) scheduleRefetch();
    },
    [store, scheduleRefetch],
  );

  // ------------------------------------------------------------------ sending
  const clearTimer = useCallback((clientId: string) => {
    const t = timers.current.get(clientId);
    if (t) clearTimeout(t);
    timers.current.delete(clientId);
  }, []);

  const failWith = useCallback(
    (clientId: string, error: OutboxError, message?: string | null) => {
      clearTimer(clientId);
      store.dispatch({ type: 'outboxFailed', clientId, error, message });
      if (error === 'rate_limited') setRateLimitedUntil(Date.now() + 30_000);
    },
    [store, clearTimer],
  );

  const pollNowRef = useRef<() => void>(() => undefined);
  /** Late retries call the latest sendViaRest (it cannot reference itself while being declared). */
  const sendViaRestRef = useRef<(clientId: string) => Promise<void>>(async () => undefined);

  const sendViaRest = useCallback(
    async (clientId: string): Promise<void> => {
      const s = store.getState();
      const entry = s.outbox.find((o) => o.clientId === clientId);
      const conversation = s.conversation;
      if (!entry || !conversation || entry.acked) return;
      clearTimer(clientId);
      store.dispatch({ type: 'outboxAttempt', clientId });
      setRestInFlight((n) => n + 1);
      try {
        const res = await postMessage({
          conversation_id: conversation.id,
          client_message_id: clientId,
          content: entry.content,
          action: entry.action,
          attachment_ids: entry.attachments.map((a) => a.id),
        });
        store.dispatch({ type: 'outboxStored', message: res.message });
        if (socketRef.current.state !== 'open') setTimeout(() => pollNowRef.current(), 600);
      } catch (error) {
        if (!isApiError(error)) return;
        if (error.status === 401) return; // signed out by the API client
        if (error.status === 429) failWith(clientId, 'rate_limited');
        else if (error.status === 404) failWith(clientId, 'not_found');
        else if (error.isNetwork || error.status >= 500) {
          const attempts = store.getState().outbox.find((o) => o.clientId === clientId)?.attempts ?? NETWORK_RETRIES;
          if (attempts < NETWORK_RETRIES) {
            timers.current.set(
              clientId,
              setTimeout(() => void sendViaRestRef.current(clientId), 2500 * attempts),
            );
          } else failWith(clientId, 'network');
        } else failWith(clientId, 'rejected', error.message);
      } finally {
        setRestInFlight((n) => Math.max(0, n - 1));
      }
    },
    [store, clearTimer, failWith],
  );
  useEffect(() => {
    sendViaRestRef.current = sendViaRest;
  });

  const dispatchSend = useCallback(
    (clientId: string, viaSocket = socketRef.current.state === 'open') => {
      const s = store.getState();
      const entry = s.outbox.find((o) => o.clientId === clientId);
      const conversation = s.conversation;
      if (!entry || !conversation) return;
      if (viaSocket) {
        const ok = socketRef.current.send({
          type: 'message.send',
          client_message_id: clientId,
          conversation_id: conversation.id,
          content: entry.content,
          action: entry.action,
          attachment_ids: entry.attachments.map((a) => a.id),
        });
        if (ok) {
          store.dispatch({ type: 'outboxAttempt', clientId });
          clearTimer(clientId);
          timers.current.set(
            clientId,
            setTimeout(() => {
              timers.current.delete(clientId);
              const still = store.getState().outbox.find((o) => o.clientId === clientId);
              if (still && !still.acked && still.status === 'sending') void sendViaRest(clientId);
            }, ACK_TIMEOUT_MS),
          );
          return;
        }
      }
      void sendViaRest(clientId);
    },
    [store, clearTimer, sendViaRest],
  );

  /** Resend every unacked message with its ORIGINAL client_message_id (after each join, 4.7 step 5). */
  const flushOutbox = useCallback(() => {
    for (const o of store.getState().outbox) {
      if (o.status === 'sending' && !o.acked) dispatchSend(o.clientId, true);
    }
  }, [store, dispatchSend]);
  const flushOutboxRef = useRef(flushOutbox);
  useEffect(() => {
    flushOutboxRef.current = flushOutbox;
  });

  const send = useCallback(
    (input: SendInput) => {
      const s = store.getState();
      if (!s.conversation) return;
      const clientId = newClientMessageId();
      const entry: OutboxEntry = {
        clientId,
        content: input.content,
        action: input.action ?? null,
        attachments: input.attachments ?? [],
        createdAt: new Date().toISOString(),
        status: 'sending',
        acked: false,
        messageId: null,
        error: null,
        errorMessage: null,
        attempts: 0,
      };
      store.dispatch({ type: 'outboxAdd', entry });
      dispatchSend(clientId);
    },
    [store, dispatchSend],
  );

  const sendSuggested = useCallback(
    (suggestion: SuggestedAction) => {
      const a = suggestion.action;
      // Send the action verbatim; content = the reply text, else the button label (4.12).
      send({ content: a.type === 'reply' ? a.text : suggestion.label, action: a });
    },
    [send],
  );

  /** Retry a failed bubble: an unsent outbox entry keeps its id; a FAILED stored message is resent as new (4.2). */
  const retry = useCallback(
    (message: ChatMessage & { localStatus?: 'sending' | 'failed' }) => {
      if (message.localStatus === 'failed' && message.client_message_id) {
        store.dispatch({ type: 'outboxRetry', clientId: message.client_message_id });
        dispatchSend(message.client_message_id);
        return;
      }
      send({ content: message.content === '[photo]' ? '' : message.content, attachments: message.attachments });
    },
    [store, dispatchSend, send],
  );

  const discard = useCallback((clientId: string) => store.dispatch({ type: 'outboxRemove', clientId }), [store]);

  // ------------------------------------------------------------------ socket frames
  const { subscribe } = socket;
  useEffect(
    () =>
      subscribe((frame) => {
        switch (frame.type) {
          case 'conversation.joined': {
            const messages = frame.resumed ? undefined : frame.messages;
            store.dispatch({ type: 'joined', conversation: frame.conversation, messages });
            return;
          }
          case 'message.ack': {
            const clientId = frame.client_message_id === null ? null : String(frame.client_message_id);
            if (!clientId) return;
            clearTimer(clientId);
            store.dispatch({ type: 'outboxAcked', clientId, messageId: frame.message_id });
            return;
          }
          case 'error': {
            if (frame.ref) {
              const code = frame.code;
              if (code === 'rate_limited') failWith(frame.ref, 'rate_limited');
              else if (code === 'not_found' || code === 'not_joined') void sendViaRest(frame.ref);
              else failWith(frame.ref, 'rejected', frame.message);
            } else if (frame.code === 'rate_limited') {
              // Frame limiter: we cannot tell which frame was dropped; resend what is unacked a bit later.
              setTimeout(() => flushOutboxRef.current(), 3000);
            }
            return;
          }
          default:
            if (isConversationEvent(frame)) applyEvent(frame);
            // api-commerce: the customer's order moved (simulator, demo, payment): refresh the shop views.
            else if ((frame as { type?: string }).type === 'order.updated') void queryClient.invalidateQueries({ queryKey: ['shop'] });
        }
      }),
    [subscribe, store, clearTimer, failWith, sendViaRest, applyEvent, queryClient],
  );

  // The socket dropped: forget "joined" (the next auth.ok re-joins with last_seq).
  const socketState = socket.state;
  useEffect(() => {
    if (socketState !== 'open') store.dispatch({ type: 'socketDown' });
  }, [socketState, store]);

  // ------------------------------------------------------------------ REST fallback: history polling
  const polling = useRef(false);
  const pollNow = useCallback(async () => {
    const s = store.getState();
    const id = s.conversation?.id;
    if (!id || polling.current) return;
    polling.current = true;
    try {
      let after = s.lastSeq;
      for (let page = 0; page < 4; page += 1) {
        const res = await fetchHistory(id, after);
        if (store.getState().conversation?.id !== id) return;
        for (const event of res.events) applyEvent(event);
        if (res.events.length < 500) break;
        after = res.last_seq;
      }
    } catch {
      // offline: the next tick tries again
    } finally {
      polling.current = false;
    }
  }, [store, applyEvent]);
  useEffect(() => {
    pollNowRef.current = () => void pollNow();
  });
  useEffect(() => {
    if (!conversationId || socketState === 'open') return undefined;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollNow();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [conversationId, socketState, pollNow]);

  // ------------------------------------------------------------------ agent typing expiry
  const typingUntil = state.agentTyping?.until ?? null;
  useEffect(() => {
    if (typingUntil === null) return undefined;
    const timer = setTimeout(() => store.dispatch({ type: 'agentTypingExpired', now: Date.now() }), Math.max(0, typingUntil - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [typingUntil, store]);

  // Rate-limit notice expiry.
  useEffect(() => {
    if (rateLimitedUntil === null) return undefined;
    const timer = setTimeout(() => setRateLimitedUntil(null), Math.max(0, rateLimitedUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [rateLimitedUntil]);

  // Timers die with the screen.
  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const t of map.values()) clearTimeout(t);
      map.clear();
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
    };
  }, []);

  // ------------------------------------------------------------------ other actions
  const notifyTyping = useCallback(() => {
    const now = Date.now();
    if (now - lastTypingAt.current < TYPING_EVERY_MS) return;
    if (socketRef.current.state !== 'open' || !store.getState().joined) return;
    lastTypingAt.current = now;
    socketRef.current.send({ type: 'typing' });
  }, [store]);

  const setFeedback = useCallback(
    async (messageId: string, rating: FeedbackRating) => {
      const previous = store.getState().messages.find((m) => m.id === messageId)?.feedback ?? null;
      store.dispatch({ type: 'feedback', messageId, rating });
      try {
        await postFeedback({ message_id: messageId, rating });
      } catch (error) {
        store.dispatch({ type: 'feedback', messageId, rating: previous });
        throw error;
      }
    },
    [store],
  );

  const openConversation = useCallback(
    (id: string) => {
      if (store.getState().conversation?.id === id) return;
      const preview = queryClient.getQueryData<SessionResponse>(chatKeys.snapshot(id));
      if (preview) queryClient.setQueryData(chatKeys.session(id), preview);
      setTarget(id);
    },
    [store, queryClient],
  );

  const startNew = useCallback(async () => {
    setSwitching(true);
    try {
      const res = await openSession({ fresh: true });
      queryClient.setQueryData(chatKeys.session(res.conversation.id), res);
      setTarget(res.conversation.id);
      void queryClient.invalidateQueries({ queryKey: chatKeys.conversations() });
    } finally {
      setSwitching(false);
    }
  }, [queryClient]);

  /** Messages older than the latest 100 (contract 6 Q4): fold `/history` from the start into the list. */
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadEarlier = useCallback(async () => {
    const s = store.getState();
    const conversation = s.conversation;
    const oldest = s.messages[0];
    if (!conversation || !oldest) return;
    setLoadingEarlier(true);
    try {
      const events: ConversationEvent[] = [];
      let after = 0;
      for (let page = 0; page < 20; page += 1) {
        const res = await fetchHistory(conversation.id, after);
        events.push(...res.events);
        const last = res.events[res.events.length - 1];
        if (res.events.length < 500 || !last || last.seq >= oldest.seq) break;
        after = res.last_seq;
      }
      const older = foldHistoryMessages(events).filter((m) => m.seq < oldest.seq);
      const current = store.getState().conversation;
      if (current && current.id === conversation.id) store.dispatch({ type: 'snapshot', conversation: current, messages: older });
    } finally {
      setLoadingEarlier(false);
    }
  }, [store]);

  const reload = useCallback(() => {
    void session.refetch();
  }, [session]);

  /** Customer cancels the pending handoff (WAITING_FOR_AGENT): back to the AI. Throws the ApiError on 409. */
  const backToAi = useCallback(async () => {
    const id = store.getState().conversation?.id;
    if (!id) return;
    const res = await returnToAi(id);
    store.dispatch({ type: 'snapshot', conversation: res.conversation, messages: [], advanceSeq: false });
    scheduleRefetch();
  }, [store, scheduleRefetch]);

  /** CSAT of a resolved conversation (1..5, optional comment); rating again overwrites. */
  const rate = useCallback(
    async (score: number, comment?: string) => {
      const id = store.getState().conversation?.id;
      if (!id) return;
      const res = await postCsat(id, score, comment);
      store.dispatch({ type: 'snapshot', conversation: res.conversation, messages: [] });
      void queryClient.invalidateQueries({ queryKey: chatKeys.conversations() });
    },
    [store, queryClient],
  );

  return useMemo(
    () => ({
      /** 'loading' until the first conversation is in, 'error' when that failed. */
      phase: state.conversation ? ('ready' as const) : session.isError ? ('error' as const) : ('loading' as const),
      error: session.error,
      retryLoad: reload,
      loadingOther: session.isFetching && !!state.conversation && session.data?.conversation.id !== state.conversation.id,
      state,
      socketState: socket.state,
      reconnect: socket.retryNow,
      sending: restInFlight > 0,
      rateLimited: rateLimitedUntil !== null,
      switching,
      send,
      sendSuggested,
      retry,
      discard,
      notifyTyping,
      setFeedback,
      openConversation,
      startNew,
      loadEarlier,
      loadingEarlier,
      backToAi,
      rate,
    }),
    [
      backToAi,
      rate,
      loadEarlier,
      loadingEarlier,
      state,
      session.isError,
      session.error,
      session.isFetching,
      session.data,
      reload,
      socket.state,
      socket.retryNow,
      restInFlight,
      rateLimitedUntil,
      switching,
      send,
      sendSuggested,
      retry,
      discard,
      notifyTyping,
      setFeedback,
      openConversation,
      startNew,
    ],
  );
}

export type ChatController = ReturnType<typeof useChatConversation>;
