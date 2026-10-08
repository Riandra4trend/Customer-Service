import { useState, useSyncExternalStore } from 'react';
import type { ConversationListItem } from '../../lib/api/types';
import { useAuth } from '../../lib/auth';
import { formatDate, formatRelative, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { conversationStatusTone } from '../../lib/status';
import { Badge, Button, Drawer, EmptyState, ErrorState, Skeleton } from '../../ui';
import { readSeen, seenVersion, subscribeSeen } from '../help/seen';
import { useConversations } from './api';
import styles from './HistorySheet.module.css';
import { chatMessages } from './i18n';

export interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  currentId: string | null;
  /** First line of the open conversation (known locally, fresher than the list preview). */
  currentFirstLine: string | null;
  canStartNew: boolean;
  onStartNew: () => void;
  onOpen: (conversationId: string) => void;
}

export type HistoryFilter = 'all' | 'active' | 'waiting' | 'done';

/** Preview text without markdown emphasis, links and [S1] citation markers (the list shows plain text). */
export function plainPreview(text: string): string {
  return text
    .replace(/\[S\d+\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const FILTERS: readonly HistoryFilter[] = ['all', 'active', 'waiting', 'done'];

export function matchesHistoryFilter(c: Pick<ConversationListItem, 'status'>, filter: HistoryFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'active':
      return c.status === 'AI_ACTIVE' || c.status === 'HUMAN_ACTIVE';
    case 'waiting':
      return c.status === 'WAITING_FOR_AGENT';
    case 'done':
      return c.status === 'RESOLVED' || c.status === 'CLOSED';
  }
}

/**
 * Earlier conversations (20 most recent with a customer message; empty ones never show): the last message, status,
 * case outcome and activity, filtered by Aktif / Menunggu CS / Selesai. Open ones continue; resolved ones open to
 * read, and replying reopens them.
 */
export function HistorySheet({ open, onClose, currentId, currentFirstLine, canStartNew, onStartNew, onOpen }: HistorySheetProps) {
  const t = useT(chatMessages);
  const list = useConversations(open);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const conversations = list.data?.conversations ?? [];
  const shown = conversations.filter((c) => matchesHistoryFilter(c, filter));
  const counts = Object.fromEntries(FILTERS.map((f) => [f, conversations.filter((c) => matchesHistoryFilter(c, f)).length])) as Record<HistoryFilter, number>;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('history.title')}
      width="460px"
      footer={
        canStartNew ? (
          <Button variant="primary" icon="chat" onClick={onStartNew} fullWidth>
            {t('history.startNew')}
          </Button>
        ) : undefined
      }
    >
      <div className={styles.filters} role="group" aria-label={t('history.filterLabel')}>
        {FILTERS.map((f) => (
          <button key={f} type="button" className={styles.filter} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {t(`history.filter.${f}`)}
            {list.data ? <span className={styles.filterCount}>{counts[f]}</span> : null}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <div className={styles.list} aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={styles.skeleton}>
              <Skeleton width="70%" height={16} />
              <Skeleton width="45%" height={12} />
            </div>
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} compact headingLevel={3} />
      ) : shown.length === 0 ? (
        <EmptyState
          icon="history"
          title={conversations.length === 0 ? t('history.empty.title') : t('history.emptyFilter.title')}
          body={conversations.length === 0 ? t('history.empty.body') : t('history.emptyFilter.body')}
          compact
          headingLevel={3}
        />
      ) : (
        <ul className={styles.list} aria-label={t('history.listLabel')}>
          {shown.map((c) => (
            <HistoryItem key={c.id} conversation={c} current={c.id === currentId} currentLine={c.id === currentId ? currentFirstLine : null} onOpen={() => onOpen(c.id)} />
          ))}
        </ul>
      )}
    </Drawer>
  );
}

function HistoryItem({
  conversation,
  current,
  currentLine,
  onOpen,
}: {
  conversation: ConversationListItem;
  current: boolean;
  currentLine: string | null;
  onOpen: () => void;
}) {
  const t = useT(chatMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const { user } = useAuth();
  const now = useNow(30_000);
  useSyncExternalStore(subscribeSeen, seenVersion, seenVersion);
  const ended = conversation.status === 'RESOLVED' || conversation.status === 'CLOSED';
  const preview = conversation.preview;
  const who = preview ? (preview.role === 'customer' ? t('history.you') : preview.role === 'agent' ? t('history.agent') : t('history.ai')) : null;
  const line = (preview?.content ? plainPreview(preview.content) : '') || currentLine || t('history.noMessages');
  const seen = user ? readSeen(user.customer_id ?? user.id)[conversation.id] : undefined;
  const unseenReply = preview?.role === 'agent' && !current && (!seen || Date.parse(seen) < Date.parse(preview.at));
  return (
    <li>
      <button type="button" className={[styles.item, current ? styles.itemCurrent : ''].join(' ')} aria-current={current || undefined} onClick={onOpen}>
        <span className={styles.line}>
          {who ? <span className={styles.who}>{who}: </span> : null}
          {line}
        </span>
        <span className={styles.meta}>
          <Badge tone={conversationStatusTone(conversation.status)}>{labels.conversationStatus(conversation.status)}</Badge>
          {unseenReply ? <Badge tone="attention" dot>{t('history.newReply')}</Badge> : null}
          <span>{t('history.lastActivity', { time: formatRelative(conversation.last_activity_at, lang, now) })}</span>
          {conversation.current_order_id ? <span className="mono">{conversation.current_order_id}</span> : null}
        </span>
        {conversation.case ? (
          <span className={styles.case}>
            {t('history.case', { reference: conversation.case.reference })} · {labels.claimStatus(conversation.case.claim_status)}
          </span>
        ) : null}
        <span className={styles.sub}>
          {t('history.started', { date: formatDate(conversation.created_at, lang) })}
          {ended ? ` · ${t('history.resolvedHint')}` : null}
        </span>
        {current ? <span className={styles.current}>{t('history.current')}</span> : null}
      </button>
    </li>
  );
}
