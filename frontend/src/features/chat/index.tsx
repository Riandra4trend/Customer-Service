import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useCustomerShellLayout } from '../../app/shell/customerShellLayout';
import { useDocumentTitle } from '../../lib/documentTitle';
import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n';
import { readHelpEntryState } from '../help/entry';
import { ChatScreen, type ChatEntry } from './ChatScreen';
import styles from './ChatScreen.module.css';

const ORDER_ID = /^ORD-\d{4,8}$/i;
const CONVERSATION_ID = /^cnv_[A-Za-z0-9]+$/;

let entryCounter = 0;

function makeEntry(order: string | null, conversation: string | null, state: unknown): ChatEntry | null {
  const orderId = order && ORDER_ID.test(order) ? order.toUpperCase() : null;
  const conversationId = conversation && CONVERSATION_ID.test(conversation) ? conversation : null;
  const { topic, ask } = readHelpEntryState(state);
  if (!orderId && !conversationId && !ask) return null;
  entryCounter += 1;
  return { id: `${Date.now()}-${entryCounter}`, orderId, conversationId, topic: orderId ? topic : undefined, ask };
}

/**
 * Customer help chat at /help inside <CustomerShell> (layout "fill": a full-height column, the transcript scrolls
 * itself; on phones the chat bar is the only header). `?order=<id>` opens a NEW conversation about that order,
 * `?conversation=<id>` opens that one; router state `{ topic | ask }` (features/help/entry) sends a first
 * message. The query string is consumed (replaced by /help) so a reload resumes the same conversation.
 */
export function ChatRoute() {
  useCustomerShellLayout('fill', { phoneTopBar: false });
  const t = useT(commonMessages);
  useDocumentTitle(t('nav.chat'));
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const order = params.get('order');
  const conversation = params.get('conversation');
  const routeKey = `${location.key}|${order ?? ''}|${conversation ?? ''}`;
  const [entry, setEntry] = useState<ChatEntry | null>(() => makeEntry(order, conversation, location.state));
  const [seenKey, setSeenKey] = useState(routeKey);
  if (routeKey !== seenKey) {
    // Navigated to /help again with new instructions (render-time sync): start that entry. A plain /help keeps
    // the current conversation.
    setSeenKey(routeKey);
    const next = makeEntry(order, conversation, location.state);
    if (next) setEntry(next);
  }
  const consume = !!(order || conversation || location.state);
  useEffect(() => {
    if (consume) void navigate('/help', { replace: true, state: null });
  }, [consume, navigate]);
  return (
    <div className={styles.frame}>
      <h1 className="visually-hidden">{t('nav.chat')}</h1>
      <ChatScreen key={entry?.id ?? 'resume'} entry={entry} />
    </div>
  );
}
