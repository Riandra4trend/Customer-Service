import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { NotFoundContent, useStaffShellLayout } from '../../../app';
import { ConnectionBanner, Transcript, TypingIndicator, type TranscriptMessage } from '../../../components/conversation';
import { describeError, isApiError, type ChatMessage, type Citation, type ConversationEvent, type PersistedConversationEvent } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useLang, useT } from '../../../lib/i18n';
import { fetchStaffConversationEvents, useStaffConversationEvents, type StaffCrmFrame } from '../../../lib/ws';
import { Button, EmptyState, ErrorState, Icon, LinkButton, Skeleton, Tabs, toast, type IconName } from '../../../ui';
import { crmKeys, postMessage, postRequestInfo, useAgents, useConversationDetail, useCustomerProfile, useOrderDetail } from '../api';
import { crmMessages } from '../i18n';
import { useCrmQueueLive } from '../live';
import { applyConversationEvents, computeAbilities, firstName, newClientId, verticalOf } from '../logic';
import { useAssistFeedback, useTakeover, upsertMessageInDetail } from '../mutations';
import { queueLocation } from '../navigation';
import { OrderDrawer, SourceDrawer } from '../OrderDrawer';
import { ActionsPanel } from '../tools/ActionsPanel';
import type { ToolContext } from '../tools/ToolDialogs';
import type { AssistResponse, ConversationDetail } from '../types';
import { useElementWidth, useMediaQuery } from '../useMediaQuery';
import { AssistPanel } from './AssistPanel';
import { AssignDialog, EscalateDialog, RejectClaimDialog, ResolveDialog, ReturnToAiDialog } from './CaseDialogs';
import { CasePanel, type CaseAction } from './CasePanel';
import { Composer, ComposerBlock } from './Composer';
import { CustomerPanel } from './CustomerPanel';
import { readDraft, writeDraft } from './drafts';
import { HistoryPanel } from './HistoryPanel';
import { QueuePane } from './QueuePane';
import { WorkspaceHeader } from './WorkspaceHeader';
import styles from './Workspace.module.css';

const MESSAGE_CAP = 300;
const TYPING_SHOW_MS = 5_000;
const TYPING_SEND_EVERY_MS = 2_500;
const QUEUE_PANE_KEY = 'cs.crm.queuePane';

type SideTab = 'case' | 'customer' | 'assist' | 'actions' | 'history';
type MobileTab = SideTab | 'conversation';

const TAB_ICONS: Record<MobileTab, IconName> = {
  conversation: 'chat',
  case: 'ticket',
  customer: 'person',
  assist: 'note',
  actions: 'receipt',
  history: 'history',
};

/** Middle-column widths below which the header gets compact: icon-only back link, then Resolve in the menu. */
const HEADER_COMPACT_PX = 760;
const HEADER_TIGHT_PX = 600;

/** Icon over a short label: five (six on phones) tabs fit a 300px side panel without hiding any. */
function tabLabel(tab: MobileTab, text: string) {
  return (
    <span className={styles.tabLabel}>
      <Icon name={TAB_ICONS[tab]} size={18} />
      <span className={styles.tabText}>{text}</span>
    </span>
  );
}

interface OutboxItem {
  clientId: string;
  content: string;
  kind: 'message' | 'request_info';
  assist: 'accepted' | 'edited' | null;
  status: 'sending' | 'failed';
  error?: string;
  createdAt: string;
}

/** /crm/c/:conversationId */
export function ConversationWorkspace() {
  useStaffShellLayout('fill');
  const t = useT(crmMessages);
  const { conversationId } = useParams();
  const query = useConversationDetail(conversationId);

  if (!conversationId) return <NotFoundContent />;
  if (query.data) return <Workspace key={conversationId} snapshot={query.data} />;
  if (query.isPending) {
    return (
      <div className={styles.loading} aria-busy="true">
        <span className="visually-hidden">{t('ws.loading')}</span>
        <div className={styles.loadingHeader}>
          <Skeleton width={36} height={36} radius="full" />
          <Skeleton width="40%" height={20} />
        </div>
        <div className={styles.loadingBody}>
          <Skeleton lines={3} width="70%" />
          <Skeleton lines={2} width="55%" />
          <Skeleton lines={3} width="65%" />
        </div>
      </div>
    );
  }
  const notFound = isApiError(query.error) && query.error.status === 404;
  return (
    <div className={styles.stateWrap}>
      {notFound ? (
        <EmptyState
          headingLevel={1}
          icon="chat"
          title={t('ws.notFound.title')}
          body={t('ws.notFound.body')}
          action={
            <LinkButton to={queueLocation()} icon="chevron-left">
              {t('ws.back')}
            </LinkButton>
          }
        />
      ) : (
        <ErrorState headingLevel={1} error={query.error} title={t('ws.error')} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      )}
    </div>
  );
}

function readQueuePaneOpen(): boolean {
  try {
    return window.localStorage.getItem(QUEUE_PANE_KEY) !== '0';
  } catch {
    return true;
  }
}

function Workspace({ snapshot }: { snapshot: ConversationDetail }) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const id = snapshot.conversation.id;
  const meId = user?.id ?? null;
  const narrow = useMediaQuery('(max-width: 1023px)');
  const wide = useMediaQuery('(min-width: 1440px)');

  // ---------------- Live events on top of the REST snapshot ----------------
  const [log, setLog] = useState<PersistedConversationEvent[]>([]);
  const [streaming, setStreaming] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<string | undefined>();
  const [customerTyping, setCustomerTyping] = useState(false);
  const [agentTyping, setAgentTyping] = useState<string | null>(null);
  const snapshotSeq = useRef(snapshot.conversation.last_seq);
  const langRef = useRef(lang);
  const typingTimers = useRef<{ customer?: number; agent?: number; refetch?: number }>({});
  useEffect(() => {
    snapshotSeq.current = snapshot.conversation.last_seq;
    langRef.current = lang;
  });
  useEffect(() => {
    const timers = typingTimers.current;
    return () => {
      window.clearTimeout(timers.customer);
      window.clearTimeout(timers.agent);
      window.clearTimeout(timers.refetch);
    };
  }, []);

  const scheduleRefetch = useCallback(() => {
    window.clearTimeout(typingTimers.current.refetch);
    typingTimers.current.refetch = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: crmKeys.conversation(id) });
    }, 400);
  }, [queryClient, id]);

  const myFirstName = firstName(user?.name);
  const onEvent = useCallback(
    (ev: ConversationEvent) => {
      switch (ev.type) {
        case 'message.delta':
          setStreaming((s) => ({ ...s, [ev.message_id]: (s[ev.message_id] ?? '') + ev.delta }));
          return;
        case 'message.reset':
          setStreaming((s) => ({ ...s, [ev.message_id]: '' }));
          return;
        case 'tool.started':
          setProgress(ev.display[langRef.current] || ev.display.en);
          return;
        case 'customer.typing':
          setCustomerTyping(true);
          window.clearTimeout(typingTimers.current.customer);
          typingTimers.current.customer = window.setTimeout(() => setCustomerTyping(false), TYPING_SHOW_MS);
          return;
        case 'agent.typing':
          if (ev.agent_name === myFirstName) return;
          setAgentTyping(ev.agent_name);
          window.clearTimeout(typingTimers.current.agent);
          typingTimers.current.agent = window.setTimeout(() => setAgentTyping(null), TYPING_SHOW_MS);
          return;
        default:
          break;
      }
      if (!('seq' in ev) || typeof ev.seq !== 'number') return;
      setLog((prev) => [...prev.filter((e) => e.seq > snapshotSeq.current), ev]);
      if (ev.type === 'message.completed' || (ev.type === 'message' && ev.message.state !== 'GENERATING')) {
        const messageId = ev.type === 'message' ? ev.message.id : ev.message_id;
        setStreaming((s) => {
          if (!(messageId in s)) return s;
          const next = { ...s };
          delete next[messageId];
          return next;
        });
        if (ev.type === 'message.completed' || ev.message.role === 'ai') setProgress(undefined);
        if (ev.type === 'message' && ev.message.role === 'customer') setCustomerTyping(false);
        if (ev.type === 'message' && ev.message.role === 'agent') setAgentTyping(null);
      }
      if (ev.type === 'conversation.status' || ev.type === 'handoff') scheduleRefetch();
      if (ev.type === 'agent.action') {
        void queryClient.invalidateQueries({ queryKey: crmKeys.customers() });
        void queryClient.invalidateQueries({ queryKey: crmKeys.orders() });
        void queryClient.invalidateQueries({ queryKey: crmKeys.pendingRefunds() });
      }
      if (ev.type === 'agent.action' || ev.type === 'case.note' || ev.type === 'handoff') {
        void queryClient.invalidateQueries({ queryKey: ['crm', 'audit'] });
      }
    },
    [myFirstName, scheduleRefetch, queryClient],
  );

  const live = useStaffConversationEvents({
    conversationId: id,
    lastSeq: snapshot.conversation.last_seq,
    onEvent,
    onError: scheduleRefetch,
  });
  useEffect(
    () =>
      live.onAuthenticated(({ reconnect }) => {
        if (reconnect) scheduleRefetch();
      }),
    [live, scheduleRefetch],
  );

  const detail = useMemo(() => applyConversationEvents(snapshot, log), [snapshot, log]);
  const caseIdRef = useRef<string | null>(detail.case?.id ?? null);
  useEffect(() => {
    caseIdRef.current = detail.case?.id ?? null;
  });
  const onCrmFrame = useCallback(
    (frame: StaffCrmFrame) => {
      if (frame.type === 'conversation.message') return; // the conversation topic already delivered it
      const caseMatch = 'case_id' in frame && !!caseIdRef.current && frame.case_id === caseIdRef.current;
      if (frame.conversation_id === id || caseMatch) scheduleRefetch();
    },
    [id, scheduleRefetch],
  );
  useCrmQueueLive(onCrmFrame);

  // ---------------- Derived ----------------
  const abilities = computeAbilities(detail, meId);
  const conv = detail.conversation;
  const profile = useCustomerProfile(conv.customer_id);
  const agents = useAgents();
  const orderId = detail.case?.order_id ?? conv.current_order_id;
  const order = useOrderDetail(orderId);
  // Unknown until the order loads (never flash the wrong service); a missing vertical means MARKET.
  const vertical = orderId && order.data ? verticalOf(order.data.vertical) : null;
  const [centerRef, centerWidth] = useElementWidth<HTMLDivElement>();
  const compactHeader = narrow || (centerWidth !== null && centerWidth < HEADER_COMPACT_PX);
  const tightHeader = narrow || (centerWidth !== null && centerWidth < HEADER_TIGHT_PX);
  const customerName =
    profile.data?.customer.name ?? detail.messages.find((m) => m.role === 'customer')?.author_name ?? conv.customer_id;
  const agentName = useCallback(
    (agentId: string | null) => {
      if (!agentId) return t('case.unassigned');
      if (agentId === meId) return t('case.you');
      const found = agents.data?.find((a) => a.id === agentId)?.name;
      if (found) return found;
      return agentId === conv.assigned_agent_id && conv.assigned_agent_name ? conv.assigned_agent_name : t('case.otherStaff');
    },
    [agents.data, conv.assigned_agent_id, conv.assigned_agent_name, meId, t],
  );

  // ---------------- Layout state ----------------
  // Most AI-only conversations have no case: open on the customer then, not on an empty case panel.
  const [sideTab, setSideTab] = useState<SideTab>(() => (snapshot.case ? 'case' : 'customer'));
  const [mobileTab, setMobileTab] = useState<MobileTab>('conversation');
  const [queueOpen, setQueueOpen] = useState(readQueuePaneOpen);
  const [dialog, setDialog] = useState<CaseAction | null>(null);
  const [handedBack, setHandedBack] = useState(false);
  const [orderDrawer, setOrderDrawer] = useState<string | null>(null);
  const [source, setSource] = useState<Citation | null>(null);
  const [suggestion, setSuggestion] = useState<AssistResponse | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const toggleQueue = () => {
    setQueueOpen((open) => {
      try {
        window.localStorage.setItem(QUEUE_PANE_KEY, open ? '0' : '1');
      } catch {
        // storage unavailable
      }
      return !open;
    });
  };
  const showPanel = (tab: SideTab) => (narrow ? setMobileTab(tab) : setSideTab(tab));

  // ---------------- Composer, outbox, typing ----------------
  const [draft, setDraftState] = useState(() => readDraft(id).text);
  const [assistOrigin, setAssistOrigin] = useState<string | null>(() => readDraft(id).assistOrigin);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [pinKey, setPinKey] = useState(0);
  const lastTypingSent = useRef(0);
  const feedback = useAssistFeedback(id);
  const takeover = useTakeover(id);

  const setDraft = (text: string, origin: string | null = assistOrigin) => {
    setDraftState(text);
    setAssistOrigin(origin);
    writeDraft(id, { text, assistOrigin: origin });
  };
  const onDraftChange = (text: string) => {
    setDraft(text, text ? assistOrigin : null);
    const now = Date.now();
    if (text && abilities.composer.enabled && now - lastTypingSent.current > TYPING_SEND_EVERY_MS) {
      lastTypingSent.current = now;
      live.send({ type: 'typing', conversation_id: id });
    }
  };

  const deliver = useCallback(
    (item: OutboxItem) => {
      const request =
        item.kind === 'message'
          ? postMessage(id, { content: item.content, client_message_id: item.clientId, assist: item.assist })
          : postRequestInfo(id, item.content);
      request
        .then((res) => {
          upsertMessageInDetail(queryClient, id, res.message);
          setOutbox((o) => o.filter((x) => x.clientId !== item.clientId));
          // The reply can set the case's first response, its status (request-info) and SLA: refresh the case.
          scheduleRefetch();
          if (item.kind === 'request_info') {
            toast.success(t('composer.requestInfoSent'));
            // request-info ignores the `assist` flag: record the assist outcome through the feedback endpoint.
            if (item.assist) feedback.mutate(item.assist);
          }
        })
        .catch((err: unknown) => {
          setOutbox((o) => o.map((x) => (x.clientId === item.clientId ? { ...x, status: 'failed', error: describeError(err, langRef.current) } : x)));
          if (isApiError(err) && err.status === 409) scheduleRefetch();
        });
    },
    [id, queryClient, t, feedback, scheduleRefetch],
  );

  const send = (kind: 'message' | 'request_info') => {
    const content = draft.trim();
    if (!content) return;
    const assist = assistOrigin !== null ? (content === assistOrigin.trim() ? 'accepted' : 'edited') : null;
    const item: OutboxItem = { clientId: newClientId(), content, kind, assist, status: 'sending', createdAt: new Date().toISOString() };
    setOutbox((o) => [...o, item]);
    setDraft('', null);
    setPinKey((k) => k + 1);
    deliver(item);
  };

  const retry = useCallback(
    (clientId: string) => {
      setOutbox((o) => o.map((x) => (x.clientId === clientId ? { ...x, status: 'sending', error: undefined } : x)));
      const item = outbox.find((x) => x.clientId === clientId);
      // Same client_message_id: /messages is idempotent on it (request-info is retried only on demand).
      if (item) deliver({ ...item, status: 'sending' });
    },
    [outbox, deliver],
  );
  const discard = useCallback((clientId: string) => setOutbox((o) => o.filter((x) => x.clientId !== clientId)), []);

  const applyAssistReply = (text: string) => {
    setDraft(text, text);
    if (narrow) setMobileTab('conversation');
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  // ---------------- Earlier messages (the detail holds the last 300) ----------------
  const [earlier, setEarlier] = useState<ChatMessage[]>([]);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const firstSeq = (earlier[0] ?? detail.messages[0])?.seq ?? 0;
  const canLoadEarlier = detail.messages.length >= MESSAGE_CAP && firstSeq > 1;
  const loadEarlier = async () => {
    setLoadingEarlier(true);
    try {
      const found = new Map<string, ChatMessage>();
      let after = 0;
      for (;;) {
        const page = (await fetchStaffConversationEvents(id, after)) as PersistedConversationEvent[];
        for (const ev of page) {
          if (ev.seq >= firstSeq) break;
          if (ev.type === 'message' || ev.type === 'message.completed') found.set(ev.message.id, ev.message);
        }
        const last = page[page.length - 1];
        if (!last || page.length < 500 || last.seq >= firstSeq) break;
        after = last.seq;
      }
      setEarlier((prev) => [...found.values(), ...prev].sort((a, b) => a.seq - b.seq));
    } catch (err) {
      toast.error(describeError(err, lang));
    } finally {
      setLoadingEarlier(false);
    }
  };

  // ---------------- Transcript ----------------
  const messages = useMemo<TranscriptMessage[]>(() => {
    const serverIds = new Set(detail.messages.map((m) => m.client_message_id).filter(Boolean));
    const base: TranscriptMessage[] = [...earlier.filter((m) => m.seq < (detail.messages[0]?.seq ?? Infinity)), ...detail.messages];
    const lastSeq = base[base.length - 1]?.seq ?? 0;
    const local = outbox
      .filter((o) => !serverIds.has(o.clientId))
      .map<TranscriptMessage>((o, i) => ({
        id: `local-${o.clientId}`,
        conversation_id: id,
        seq: lastSeq + i + 1,
        role: 'agent',
        author_name: myFirstName || null,
        content: o.content,
        state: 'RECEIVED',
        client_message_id: o.clientId,
        reply_to_id: null,
        citations: [],
        cards: [],
        suggested_actions: [],
        attachments: [],
        feedback: null,
        created_at: o.createdAt,
        completed_at: null,
        localStatus: o.status,
      }));
    return [...base, ...local];
  }, [detail.messages, earlier, outbox, id, myFirstName]);

  const renderFooter = useCallback(
    (m: TranscriptMessage): ReactNode => {
      if (m.localStatus) {
        const item = outbox.find((o) => `local-${o.clientId}` === m.id);
        if (m.localStatus === 'sending') return <span className={styles.localStatus}>{t('composer.sending')}</span>;
        return (
          <span className={styles.localFailed} role="alert">
            <span>
              {t('composer.failed')} {item?.error ?? ''}
            </span>
            <Button size="sm" variant="secondary" icon="refresh" onClick={() => item && retry(item.clientId)}>
              {t('composer.retry')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => item && discard(item.clientId)}>
              {t('composer.discard')}
            </Button>
          </span>
        );
      }
      if (m.role === 'ai' && m.suggested_actions.length > 0) {
        return (
          <div className={styles.shownChoices}>
            <span className={styles.shownLabel}>{t('transcript.shownChoices')}</span>
            <ul className={styles.shownList}>
              {m.suggested_actions.map((a, i) => (
                <li key={`${a.label}-${i}`} lang={conv.language !== lang ? conv.language : undefined}>
                  {a.label}
                </li>
              ))}
            </ul>
          </div>
        );
      }
      return null;
    },
    [outbox, retry, discard, t, conv.language, lang],
  );

  const typingRow =
    customerTyping || agentTyping ? (
      <div className={styles.typingRow}>
        {customerTyping ? <TypingIndicator label={t('typing.customer', { name: firstName(customerName) })} /> : null}
        {agentTyping ? <TypingIndicator who={{ agentName: agentTyping }} /> : null}
      </div>
    ) : null;

  const waitingSince = useMemo(() => {
    const ev = [...detail.timeline].reverse().find((e) => e.type === 'handoff' && e.status === 'waiting_for_agent');
    return ev?.ts ?? detail.case?.created_at ?? null;
  }, [detail.timeline, detail.case]);

  const toolContext: ToolContext = {
    conversationId: id,
    customerId: conv.customer_id,
    orderId,
    vertical,
    can: detail.can,
    meId,
    customerSentPhoto: detail.messages.some((m) => m.role === 'customer' && m.attachments.some((a) => a.mime_type.startsWith('image/'))),
  };

  const conversationArea = (
    <div className={styles.conversationArea}>
      <ConnectionBanner state={live.state} onRetry={live.retryNow} />
      <Transcript
        key={id}
        messages={messages}
        viewer="staff"
        label={t('ws.transcript', { name: customerName })}
        streaming={streaming}
        progressLabel={progress}
        contentLang={conv.language}
        onCitationOpen={setSource}
        renderMessageFooter={renderFooter}
        after={typingRow}
        empty={<p className={styles.transcriptEmpty}>{t('transcript.empty')}</p>}
        before={
          canLoadEarlier ? (
            <div className={styles.loadEarlier}>
              <Button size="sm" variant="ghost" icon="history" onClick={() => void loadEarlier()} loading={loadingEarlier}>
                {t('transcript.loadEarlier')}
              </Button>
            </div>
          ) : undefined
        }
        pinToBottomKey={pinKey}
        className={styles.transcript}
      />
      <div className={styles.composerArea}>
        {abilities.composer.enabled ? (
          <Composer
            customerName={firstName(customerName) || customerName}
            value={draft}
            onChange={onDraftChange}
            assistOrigin={assistOrigin}
            onSend={send}
            canRequestInfo={abilities.caseActive}
            textareaRef={textareaRef}
          />
        ) : (
          <ComposerBlock
            reason={abilities.composer.reason}
            status={conv.status}
            customerName={firstName(customerName) || customerName}
            ownerName={abilities.ownedByOther ? conv.assigned_agent_name : null}
            waitingSince={waitingSince}
            takeover={abilities.takeover}
            onTakeover={() => takeover.mutate()}
            takingOver={takeover.isPending}
          />
        )}
      </div>
    </div>
  );

  const sidePanels: { id: SideTab; label: ReactNode; panel: ReactNode }[] = [
    {
      id: 'case',
      label: tabLabel('case', t('ws.tab.case')),
      panel: (
        <CasePanel
          detail={detail}
          abilities={abilities}
          agentName={agentName}
          onAction={setDialog}
          onOpenOrder={setOrderDrawer}
          handedBack={handedBack}
          vertical={vertical}
        />
      ),
    },
    {
      id: 'customer',
      label: tabLabel('customer', t('ws.tab.customer')),
      panel: <CustomerPanel customerId={conv.customer_id} conversationId={id} currentOrderId={orderId} onOpenOrder={setOrderDrawer} />,
    },
    {
      id: 'assist',
      label: tabLabel('assist', t('ws.tab.assist')),
      panel: (
        <AssistPanel
          conversationId={id}
          composerBlock={abilities.composer.enabled ? null : abilities.composer.reason}
          onUseReply={applyAssistReply}
          onOpenSource={setSource}
          suggestion={suggestion}
          onSuggestion={setSuggestion}
        />
      ),
    },
    { id: 'actions', label: tabLabel('actions', t('ws.tab.actions')), panel: <ActionsPanel ctx={toolContext} /> },
    { id: 'history', label: tabLabel('history', t('ws.tab.history')), panel: <HistoryPanel timeline={detail.timeline} caseData={detail.case} /> },
  ];

  const c = detail.case;
  return (
    <div className={styles.workspace}>
      {wide && queueOpen ? <QueuePane currentId={id} /> : null}
      <div className={styles.center} ref={centerRef}>
        <WorkspaceHeader
          detail={detail}
          customerName={customerName}
          abilities={abilities}
          meId={meId}
          onAction={setDialog}
          onOpenCustomer={() => showPanel('customer')}
          onOpenOrder={setOrderDrawer}
          queueToggle={wide ? { open: queueOpen, onToggle: toggleQueue } : undefined}
          compact={compactHeader}
          resolveInMenu={tightHeader}
          vertical={vertical}
        />
        {narrow ? (
          <Tabs
            label={t('ws.sections')}
            value={mobileTab}
            onChange={(v) => setMobileTab(v as MobileTab)}
            className={styles.mobileTabs}
            items={[{ id: 'conversation', label: tabLabel('conversation', t('ws.tab.conversation')), panel: conversationArea }, ...sidePanels]}
          />
        ) : (
          conversationArea
        )}
      </div>
      {!narrow ? (
        <aside className={styles.side} aria-label={t('ws.sections')}>
          <Tabs label={t('ws.sections')} value={sideTab} onChange={(v) => setSideTab(v as SideTab)} className={styles.sideTabs} items={sidePanels} />
        </aside>
      ) : null}

      {c && dialog === 'resolve' ? (
        <ResolveDialog open onClose={() => setDialog(null)} caseData={c} conversationId={id} composerDraft={draft} />
      ) : null}
      {c && dialog === 'reject' ? <RejectClaimDialog open onClose={() => setDialog(null)} caseData={c} conversationId={id} /> : null}
      {c && dialog === 'escalate' ? (
        <EscalateDialog
          open
          onClose={() => setDialog(null)}
          caseData={c}
          conversationId={id}
          handsBack={!detail.can.assign && c.assigned_agent_id === meId}
          onEscalated={setHandedBack}
        />
      ) : null}
      {c && dialog === 'assign' ? <AssignDialog open onClose={() => setDialog(null)} caseData={c} conversationId={id} /> : null}
      {dialog === 'return' ? (
        <ReturnToAiDialog open onClose={() => setDialog(null)} caseData={abilities.caseActive ? c : null} conversationId={id} />
      ) : null}
      <OrderDrawer orderId={orderDrawer} onClose={() => setOrderDrawer(null)} />
      <SourceDrawer citation={source} onClose={() => setSource(null)} />
    </div>
  );
}
