import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ConnectionBanner,
  SuggestedActions,
  Transcript,
  TypingIndicator,
  useOnlineStatus,
  type ActivationOrigin,
  type TranscriptHandle,
  type TranscriptMessage,
} from '../../components/conversation';
import type { ChatMessage, Citation, Intent, OrderSummary, PendingAction, SuggestedAction } from '../../lib/api/types';
import { useAuth } from '../../lib/auth';
import { formatTime, parseApiDate, useNow } from '../../lib/format';
import { translate, useLang, useT, type Lang } from '../../lib/i18n';
import { Avatar, Button, ConfirmDialog, ErrorState, Icon, Skeleton, Spinner } from '../../ui';
import { ChatBar } from './ChatBar';
import {
  actionsEnabled,
  currentAgentName,
  feedbackTargetId,
  firstCustomerLine,
  firstName,
  hasConversationContent,
  isAiWorking,
  latestAiMessage,
  transcriptMessages,
  type OutboxEntry,
  type Progress,
} from './chatState';
import styles from './ChatScreen.module.css';
import { Composer, type ComposerHandle } from './Composer';
import { HistorySheet } from './HistorySheet';
import { chatMessages } from './i18n';
import { CancelCountdown, FailedNote, FeedbackButtons, ItemPicker } from './MessageExtras';
import { OrdersSheet } from './OrdersSheet';
import { SourceDrawer } from './SourceDrawer';
import { markConversationSeen } from '../help/seen';
import { CsatCard, EndedPanel, HandoffBanner, ReopenedNote } from './StatusNotices';
import { useChatConversation, type ChatController, type ChatStart } from './useChatConversation';
import { Welcome } from './Welcome';

/**
 * How the help page was opened (features/help/entry): an order to talk about (a fresh conversation), a specific
 * conversation, and what to send right away (the cancel request, or a question from the home page).
 */
export interface ChatEntry {
  /** Unique per navigation: a new entry starts a new fresh conversation. */
  id: string;
  orderId: string | null;
  conversationId: string | null;
  topic?: 'cancel' | 'status';
  ask?: string;
}

function progressText(progress: Progress | null, lang: Lang): string | undefined {
  if (!progress) return undefined;
  if (progress.kind === 'tool') return progress.display[lang] ?? progress.display.en;
  if (progress.kind === 'retrieving') return translate(chatMessages, 'progress.retrieving', undefined, lang);
  return undefined;
}

function isExpired(pending: PendingAction | null | undefined, now: number): boolean {
  return !!pending && parseApiDate(pending.expires_at).getTime() <= now;
}

function startOf(entry: ChatEntry | null | undefined): ChatStart {
  if (entry?.conversationId) return { kind: 'conversation', id: entry.conversationId };
  if (entry && (entry.orderId || entry.ask)) return { kind: 'fresh', key: entry.id };
  return { kind: 'resume' };
}

/**
 * The customer help chat at /help: who is answering, the live transcript (streaming AI replies, cards, sources,
 * suggested actions, feedback), the handoff banner, CSAT after resolution, and a composer that keeps working when
 * the socket is down.
 */
export function ChatScreen({ entry }: { entry?: ChatEntry | null }) {
  const chat = useChatConversation(startOf(entry));
  if (chat.phase === 'loading') return <ChatSkeleton />;
  if (chat.phase === 'error') return <ChatLoadError chat={chat} />;
  return <ChatReady chat={chat} entry={entry ?? null} />;
}

function ChatSkeleton() {
  const t = useT(chatMessages);
  return (
    <div className={styles.screen} aria-busy="true">
      <div className={styles.skeletonBar}>
        <Skeleton width={36} height={36} radius="full" />
        <div className={styles.skeletonTitles}>
          <Skeleton width={140} height={16} />
          <Skeleton width={90} height={12} />
        </div>
      </div>
      <div className={styles.skeletonBody}>
        <span className="visually-hidden" role="status">
          {t('transcript.loading')}
        </span>
        <Skeleton width="62%" height={56} radius="lg" />
        <div className={styles.skeletonRight}>
          <Skeleton width="44%" height={40} radius="lg" />
        </div>
        <Skeleton width="70%" height={72} radius="lg" />
      </div>
      <div className={styles.skeletonComposer}>
        <Skeleton height={44} radius="lg" />
      </div>
    </div>
  );
}

function ChatLoadError({ chat }: { chat: ChatController }) {
  const t = useT(chatMessages);
  return (
    <div className={[styles.screen, styles.centered].join(' ')}>
      <ErrorState error={chat.error} title={t('load.error.title')} onRetry={chat.retryLoad} />
    </div>
  );
}

function ChatReady({ chat, entry }: { chat: ChatController; entry: ChatEntry | null }) {
  const t = useT(chatMessages);
  const { lang } = useLang();
  const { user } = useAuth();
  const { state } = chat;
  const conversation = state.conversation;
  const conversationId = conversation?.id ?? '';
  const status = conversation?.status ?? 'AI_ACTIVE';
  const ended = status === 'RESOLVED' || status === 'CLOSED';
  const contentLang: Lang = conversation?.language === 'en' ? 'en' : 'id';
  const pending = conversation?.pending_action ?? null;
  const now = useNow(5000);
  const titleId = useId();
  const transcriptRef = useRef<TranscriptHandle>(null);
  const composerRef = useRef<ComposerHandle>(null);

  const [pinKey, setPinKey] = useState(0);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [citation, setCitation] = useState<Citation | null>(null);
  const [confirm, setConfirm] = useState<'handoff' | 'new' | null>(null);
  const [replyingIn, setReplyingIn] = useState<string | null>(null);

  const authorName = user?.name ?? '';
  const messages = useMemo(
    () => transcriptMessages(state.messages, state.outbox, conversationId, authorName),
    [state.messages, state.outbox, conversationId, authorName],
  );
  const agentName = currentAgentName(state);
  const aiWorking = isAiWorking(state, now);
  const agentTyping = state.agentTyping ? firstName(state.agentTyping.name) : null;
  const hasContent = hasConversationContent(state);
  const latest = latestAiMessage(state);
  const enabledActionsId = latest && actionsEnabled(state, latest.id) ? latest.id : null;
  const feedbackId = feedbackTargetId(state, now);

  const { send, sendSuggested, setFeedback, discard, retry, notifyTyping, startNew, openConversation } = chat;

  // The chip that was clicked disables (or the welcome unmounts), so focus would fall back to <body>. Keyboard
  // users and mouse users continue in the composer; touch screens keep focus where it is (no keyboard pops up).
  const continueInComposer = useCallback(({ viaKeyboard }: ActivationOrigin) => {
    const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    if (viaKeyboard || !touch) composerRef.current?.focus();
  }, []);

  const sendText = useCallback(
    (content: string, attachments?: ChatMessage['attachments']) => {
      send({ content, attachments });
      setPinKey((k) => k + 1);
    },
    [send],
  );
  const onSuggested = useCallback(
    (action: SuggestedAction, origin: ActivationOrigin) => {
      sendSuggested(action);
      setPinKey((k) => k + 1);
      continueInComposer(origin);
    },
    [sendSuggested, continueInComposer],
  );
  const onStarter = useCallback(
    (text: string, origin: ActivationOrigin) => {
      sendText(text);
      continueInComposer(origin);
    },
    [sendText, continueInComposer],
  );
  /** A question about one order: the reply action carries the order and the intent (the AI never asks "which?"). */
  const askAboutOrder = useCallback(
    (orderId: string, text: string, intent: Intent) => {
      send({ content: text, action: { type: 'reply', text, intent, order_id: orderId } });
      setPinKey((k) => k + 1);
    },
    [send],
  );
  const onOrderQuestion = useCallback(
    (orderId: string, text: string, intent: Intent, origin: ActivationOrigin) => {
      askAboutOrder(orderId, text, intent);
      continueInComposer(origin);
    },
    [askAboutOrder, continueInComposer],
  );

  // Opened with something to send (the cancel request from an order, a question from Beranda): send it once,
  // into the fresh conversation that was opened for it.
  const sentEntry = useRef<string | null>(null);
  const contentNow = hasConversationContent(state);
  useEffect(() => {
    if (!entry || sentEntry.current === entry.id || !conversationId || contentNow) return undefined;
    const { orderId, topic, ask } = entry;
    if (!(orderId && topic) && !ask) return undefined;
    // Next tick: the send updates this screen's state (not allowed synchronously inside an effect).
    const timer = setTimeout(() => {
      if (sentEntry.current === entry.id) return;
      sentEntry.current = entry.id;
      if (orderId && topic === 'cancel') askAboutOrder(orderId, translate(chatMessages, 'q.cancel', { id: orderId }, contentLang), 'CANCEL_ORDER');
      else if (orderId && topic === 'status') askAboutOrder(orderId, translate(chatMessages, 'q.where', { id: orderId }, contentLang), 'ORDER_STATUS');
      else if (ask) sendText(ask);
    }, 0);
    return () => clearTimeout(timer);
  }, [entry, conversationId, contentNow, askAboutOrder, sendText, contentLang]);

  // Read marks for the Bantuan badge: everything shown here counts as seen.
  const customerKey = user?.customer_id ?? user?.id ?? null;
  const lastAt = state.messages[state.messages.length - 1]?.created_at ?? null;
  useEffect(() => {
    if (customerKey && conversationId && lastAt) markConversationSeen(customerKey, conversationId, lastAt);
  }, [customerKey, conversationId, lastAt]);
  const openOrders = useCallback(() => setOrdersOpen(true), []);

  const failedById = useMemo(() => {
    const map = new Map<string, OutboxEntry>();
    for (const o of state.outbox) if (o.status === 'failed') map.set(o.clientId, o);
    return map;
  }, [state.outbox]);

  const renderFooter = useCallback(
    (m: TranscriptMessage, { isLatestAi }: { isLatestAi: boolean }): ReactNode => {
      if (m.role === 'customer') {
        if (m.localStatus === 'failed' && m.client_message_id) {
          const entry = failedById.get(m.client_message_id);
          const clientId = m.client_message_id;
          return <FailedNote reason={entry?.error ?? 'network'} onDiscard={() => discard(clientId)} />;
        }
        if (m.state === 'FAILED') return <FailedNote reason="server" />;
        return null;
      }
      if (m.role !== 'ai' || m.state === 'GENERATING') return null;
      const blocks: ReactNode[] = [];
      if (isLatestAi && m.suggested_actions.length > 0) {
        blocks.push(
          <ActionsBlock
            key="actions"
            message={m}
            enabled={enabledActionsId === m.id}
            pending={pending}
            contentLang={contentLang}
            onAction={onSuggested}
            onMoreOrders={openOrders}
          />,
        );
      }
      if (m.id === feedbackId) {
        blocks.push(<FeedbackButtons key="feedback" messageId={m.id} rating={m.feedback} onRate={setFeedback} />);
      }
      return blocks.length > 0 ? <>{blocks}</> : null;
    },
    [failedById, discard, enabledActionsId, feedbackId, pending, contentLang, onSuggested, openOrders, setFeedback],
  );

  const onCitationOpen = useCallback((c: Citation) => setCitation(c), []);
  const onRetry = useCallback(
    (m: TranscriptMessage) => {
      retry(m);
      setPinKey((k) => k + 1);
    },
    [retry],
  );

  const who =
    status === 'HUMAN_ACTIVE'
      ? agentName
        ? t('who.human', { name: agentName })
        : t('who.humanNoName')
      : status === 'WAITING_FOR_AGENT'
        ? t('who.waiting')
        : t('who.ai');
  const photoPending = status === 'AI_ACTIVE' && pending?.type === 'awaiting_photo' && !isExpired(pending, now);
  const showComposer = !ended || replyingIn === conversationId;
  const placeholder = ended
    ? t('composer.placeholderReopen')
    : status === 'HUMAN_ACTIVE'
      ? agentName
        ? t('composer.placeholderHuman', { name: agentName })
        : t('composer.placeholderWaiting')
      : status === 'WAITING_FOR_AGENT'
        ? t('composer.placeholderWaiting')
        : t('composer.placeholder');

  const typingLabel = progressText(state.progress, contentLang);
  const reopened = state.reopened && status === 'AI_ACTIVE';
  const after = (
    <>
      {aiWorking ? (
        <div className={styles.typingRow}>
          <Avatar name="AI" variant="ai" size="sm" />
          <span className={styles.typingBubble}>
            <TypingIndicator label={typingLabel} />
          </span>
        </div>
      ) : null}
      {agentTyping ? (
        <div className={styles.typingRow}>
          <Avatar name={agentTyping} size="sm" />
          <span className={styles.typingBubble}>
            <TypingIndicator who={{ agentName: agentTyping }} />
          </span>
        </div>
      ) : null}
      {reopened ? <ReopenedNote /> : null}
      {ended && conversation ? <CsatCard key={conversation.id} conversation={conversation} onRate={chat.rate} /> : null}
    </>
  );
  // What `after` shows, as a value: the transcript re-pins when it changes, not on every render (the 5 s clock
  // tick re-renders this screen and would otherwise pull a reader back to the bottom).
  const afterKey = [aiWorking, typingLabel ?? '', agentTyping ?? '', reopened, status, conversation?.csat?.score ?? ''].join('|');

  const olderExist = state.messages.length >= 100 && (state.messages[0]?.seq ?? 1) > 1;
  const before = olderExist ? (
    <div className={styles.earlier}>
      <Button variant="ghost" size="sm" icon="history" onClick={() => void chat.loadEarlier()} loading={chat.loadingEarlier}>
        {t('earlier.load')}
      </Button>
    </div>
  ) : null;

  return (
    <div className={styles.screen}>
      <ChatBar
        conversation={conversation}
        agentName={agentName}
        aiTyping={aiWorking}
        agentTyping={agentTyping}
        socketState={chat.socketState}
        hasContent={hasContent}
        titleId={titleId}
        onOrders={openOrders}
        onHistory={() => setHistoryOpen(true)}
        onNewConversation={() => setConfirm('new')}
        onHandoff={() => setConfirm('handoff')}
        handoffPending={false}
      />
      {conversation ? <HandoffBanner conversation={conversation} agentName={agentName} onReturnToAi={chat.backToAi} /> : null}
      <ConnectionBannerSlot chat={chat} />
      <div className={styles.transcriptWrap} aria-busy={chat.loadingOther || undefined}>
        <Transcript
          key={conversationId}
          ref={transcriptRef}
          messages={messages}
          viewer="customer"
          label={t('transcript.label', { who })}
          streaming={state.streaming}
          progressLabel={typingLabel}
          contentLang={contentLang}
          onCitationOpen={onCitationOpen}
          onRetry={onRetry}
          canLoadAttachments
          renderMessageFooter={renderFooter}
          after={after}
          afterKey={afterKey}
          before={before}
          pinToBottomKey={pinKey}
          empty={
            <Welcome
              firstName={user ? firstName(user.name) : null}
              onStarter={onStarter}
              onOrderQuestion={onOrderQuestion}
              onOrders={openOrders}
              orderContext={entry?.orderId ?? null}
            />
          }
        />
        {chat.loadingOther ? (
          <div className={styles.switching} role="status">
            <Spinner size={20} />
            {t('load.switching')}
          </div>
        ) : null}
      </div>

      {chat.rateLimited ? (
        <p className={styles.rateLimited} role="alert">
          <Icon name="clock" size={16} />
          {t('composer.rateLimited')}
        </p>
      ) : null}
      {photoPending && pending ? (
        <div className={styles.pendingPhoto} role="status">
          <Icon name="image" size={18} />
          <span>{t('pending.photo', { time: formatTime(pending.expires_at, lang) })}</span>
          <Button size="sm" variant="secondary" onClick={() => composerRef.current?.openPhotoPicker()}>
            {t('pending.photoAction')}
          </Button>
        </div>
      ) : null}
      {showComposer ? (
        <Composer
          key={conversationId}
          ref={composerRef}
          conversationId={conversationId}
          placeholder={placeholder}
          sending={chat.sending}
          photoRequested={photoPending}
          onSend={({ content, attachments }) => sendText(content, attachments)}
          onTyping={notifyTyping}
        />
      ) : (
        <EndedPanel
          starting={chat.switching}
          onStartNew={() => void startNew()}
          onReply={() => {
            setReplyingIn(conversationId);
            setTimeout(() => composerRef.current?.focus(), 30);
          }}
        />
      )}

      <OrdersSheet
        open={ordersOpen}
        onClose={() => setOrdersOpen(false)}
        pending={status === 'AI_ACTIVE' && !isExpired(pending, now) ? pending : null}
        currentOrderId={conversation?.current_order_id ?? null}
        onAsk={(text) => {
          setOrdersOpen(false);
          sendText(text);
        }}
        onChoose={(order: OrderSummary) => {
          setOrdersOpen(false);
          send({ content: `${order.order_id} · ${order.merchant || order.order_id}`, action: { type: 'select_order', order_id: order.order_id } });
          setPinKey((k) => k + 1);
        }}
        onWriteOwn={(orderId) => {
          setOrdersOpen(false);
          if (ended) setReplyingIn(conversationId);
          setTimeout(() => composerRef.current?.insert(orderId), 60);
        }}
      />
      <HistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        currentId={conversation?.id ?? null}
        currentFirstLine={firstCustomerLine(state.messages)}
        canStartNew={hasContent}
        onStartNew={() => {
          setHistoryOpen(false);
          setConfirm('new');
        }}
        onOpen={(id) => {
          setHistoryOpen(false);
          setReplyingIn(null);
          openConversation(id);
        }}
      />
      <SourceDrawer citation={citation} onClose={() => setCitation(null)} />

      <ConfirmDialog
        open={confirm === 'handoff'}
        onClose={() => setConfirm(null)}
        title={t('handoff.confirmTitle')}
        description={t('handoff.confirmBody')}
        confirmLabel={t('handoff.confirm')}
        onConfirm={() => {
          send({ content: translate(chatMessages, 'handoff.message', undefined, contentLang), action: { type: 'handoff' } });
          setPinKey((k) => k + 1);
        }}
      />
      <ConfirmDialog
        open={confirm === 'new'}
        onClose={() => setConfirm(null)}
        title={t('newConversation.title')}
        description={t('newConversation.body')}
        confirmLabel={t('newConversation.confirm')}
        onConfirm={() => startNew()}
      />
    </div>
  );
}

function ConnectionBannerSlot({ chat }: { chat: ChatController }) {
  const online = useOnlineStatus();
  if (chat.socketState !== 'reconnecting' && chat.socketState !== 'closed' && online) return null;
  return (
    <div className={styles.connection}>
      <ConnectionBanner state={chat.socketState} onRetry={chat.reconnect} />
    </div>
  );
}

function ActionsBlock({
  message,
  enabled,
  pending,
  contentLang,
  onAction,
  onMoreOrders,
}: {
  message: ChatMessage;
  enabled: boolean;
  pending: PendingAction | null;
  contentLang: Lang;
  onAction: (action: SuggestedAction, origin: ActivationOrigin) => void;
  onMoreOrders: () => void;
}) {
  const t = useT(chatMessages);
  const actions = message.suggested_actions;
  const cancelPending =
    pending?.type === 'cancel_order' && actions.some((a) => a.action.type === 'confirm' && a.action.action_id === pending.id) ? pending : null;
  const now = useNow(1000, { enabled: !!cancelPending });
  const expired = !!cancelPending && parseApiDate(cancelPending.expires_at).getTime() <= now;
  const itemActions = actions.filter((a) => a.action.type === 'select_items');
  const picker = itemActions.length >= 2;
  const rest = picker ? actions.filter((a) => a.action.type !== 'select_items') : actions;
  const orderChips = actions.some((a) => a.action.type === 'select_order');
  return (
    <div className={styles.actionsBlock}>
      {picker ? <ItemPicker actions={itemActions} disabled={!enabled} contentLang={contentLang} onSend={onAction} /> : null}
      {rest.length > 0 ? (
        <SuggestedActions
          actions={rest}
          onAction={onAction}
          disabled={!enabled || expired}
          resetKey={message.id}
          viewer="customer"
          label={t('actions.label')}
          contentLang={contentLang}
        />
      ) : null}
      {cancelPending && enabled ? <CancelCountdown expiresAt={cancelPending.expires_at} /> : null}
      {orderChips && enabled ? (
        <Button variant="ghost" size="sm" icon="bag" onClick={onMoreOrders} className={styles.moreOrders}>
          {t('actions.moreOrders')}
        </Button>
      ) : null}
    </div>
  );
}
