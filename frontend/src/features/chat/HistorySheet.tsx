import type { Conversation } from '../../lib/api/types';
import { formatDate, formatRelative, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { conversationStatusTone } from '../../lib/status';
import { Badge, Button, Drawer, EmptyState, ErrorState, Skeleton } from '../../ui';
import { useConversationPreviews, useConversations } from './api';
import { firstCustomerLine } from './chatState';
import styles from './HistorySheet.module.css';
import { chatMessages } from './i18n';

export interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  currentId: string | null;
  /** First line of the open conversation (known locally, fresher than a cached snapshot). */
  currentFirstLine: string | null;
  canStartNew: boolean;
  onStartNew: () => void;
  onOpen: (conversationId: string) => void;
}

/**
 * Earlier conversations (20 most recent): what it was about (first line), status and last activity. Open ones
 * continue; resolved ones open to read, and replying reopens them.
 */
export function HistorySheet({ open, onClose, currentId, currentFirstLine, canStartNew, onStartNew, onOpen }: HistorySheetProps) {
  const t = useT(chatMessages);
  const list = useConversations(open);
  const conversations = list.data?.conversations ?? [];
  const previews = useConversationPreviews(
    conversations.map((c) => c.id),
    open,
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('history.title')}
      width="440px"
      footer={
        canStartNew ? (
          <Button variant="primary" icon="chat" onClick={onStartNew} fullWidth>
            {t('history.startNew')}
          </Button>
        ) : undefined
      }
    >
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
      ) : conversations.length === 0 ? (
        <EmptyState icon="history" title={t('history.empty.title')} body={t('history.empty.body')} compact headingLevel={3} />
      ) : (
        <ul className={styles.list} aria-label={t('history.listLabel')}>
          {conversations.map((c, i) => {
            const preview = previews[i];
            const line =
              c.id === currentId && currentFirstLine
                ? currentFirstLine
                : preview?.data
                  ? firstCustomerLine(preview.data.messages)
                  : undefined;
            return (
              <HistoryItem
                key={c.id}
                conversation={c}
                current={c.id === currentId}
                line={line}
                loading={!!preview?.isPending}
                onOpen={() => onOpen(c.id)}
              />
            );
          })}
        </ul>
      )}
    </Drawer>
  );
}

function HistoryItem({
  conversation,
  current,
  line,
  loading,
  onOpen,
}: {
  conversation: Conversation;
  current: boolean;
  line: string | null | undefined;
  loading: boolean;
  onOpen: () => void;
}) {
  const t = useT(chatMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const now = useNow(30_000);
  const ended = conversation.status === 'RESOLVED' || conversation.status === 'CLOSED';
  const title = line ?? (loading ? t('history.previewLoading') : t('history.noMessages'));
  return (
    <li>
      <button type="button" className={[styles.item, current ? styles.itemCurrent : ''].join(' ')} aria-current={current || undefined} onClick={onOpen}>
        <span className={[styles.line, line ? '' : styles.lineMuted].join(' ')}>{title}</span>
        <span className={styles.meta}>
          <Badge tone={conversationStatusTone(conversation.status)}>{labels.conversationStatus(conversation.status)}</Badge>
          <span>{t('history.lastActivity', { time: formatRelative(conversation.last_activity_at, lang, now) })}</span>
          {conversation.current_order_id ? <span className="mono">{conversation.current_order_id}</span> : null}
        </span>
        <span className={styles.sub}>
          {t('history.started', { date: formatDate(conversation.created_at, lang) })}
          {ended ? ` · ${t('history.resolvedHint')}` : null}
        </span>
        {current ? <span className={styles.current}>{t('history.current')}</span> : null}
      </button>
    </li>
  );
}
