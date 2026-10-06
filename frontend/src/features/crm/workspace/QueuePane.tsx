import { useMemo } from 'react';
import { Link } from 'react-router';
import { useLabels, useT } from '../../../lib/i18n';
import { useNow } from '../../../lib/format';
import { Skeleton, Timestamp, cx } from '../../../ui';
import { useQueueQuery } from '../api';
import { crmMessages } from '../i18n';
import { isCaseReferenceQuery, sortQueue, viewItems, type QueueSort } from '../logic';
import { queueLocation, queueSearchParams } from '../navigation';
import { parseView, serverFilterOf, isQueueView } from '../queue/views';
import { SlaCountdown } from '../shared';
import styles from './Workspace.module.css';

/** The queue view the agent came from, as a compact list next to the conversation (wide screens). */
export function QueuePane({ currentId }: { currentId: string }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const params = queueSearchParams();
  const view = parseView(params.get('view'));
  const q = params.get('q') ?? '';
  const sort: QueueSort = params.get('sort') === 'recent' ? 'recent' : 'urgency';
  const now = useNow(30_000);
  const query = useQueueQuery(serverFilterOf(view), isCaseReferenceQuery(q) ? '' : q);
  const rows = useMemo(() => (query.data ? sortQueue(viewItems(query.data.items, view, q, now), sort) : []), [query.data, view, q, now, sort]);
  const viewName = isQueueView(view) ? labels.queue(view) : t(`filter.${view}`);

  return (
    <nav className={styles.queuePane} aria-label={t('ws.queue.title')}>
      <div className={styles.queuePaneHead}>
        <Link to={queueLocation()} className={styles.queuePaneTitle}>
          {viewName}
        </Link>
        {query.data ? <span className={styles.queuePaneCount}>{rows.length}</span> : null}
      </div>
      <ul className={styles.queuePaneList}>
        {query.isPending
          ? Array.from({ length: 6 }, (_, i) => (
              <li key={i} className={styles.queuePaneSkeleton}>
                <Skeleton lines={2} />
              </li>
            ))
          : rows.map((item) => (
              <li key={item.conversation_id}>
                <Link
                  to={`/crm/c/${item.conversation_id}`}
                  className={cx(styles.queuePaneItem, item.status === 'WAITING_FOR_AGENT' && styles.queuePaneWaiting)}
                  aria-current={item.conversation_id === currentId ? 'page' : undefined}
                >
                  <span className={styles.queuePaneName}>
                    <span>{item.customer.name}</span>
                    <Timestamp value={item.last_activity_at} className={styles.queuePaneTime} />
                  </span>
                  <span className={styles.queuePaneMeta}>
                    <span>{labels.conversationStatus(item.status)}</span>
                    {item.case ? <span className="mono">{item.case.reference}</span> : null}
                  </span>
                  {item.case ? <SlaCountdown sla={item.case} /> : null}
                </Link>
              </li>
            ))}
        {query.data && rows.length === 0 ? <li className={styles.queuePaneEmpty}>{t('ws.queue.empty')}</li> : null}
      </ul>
    </nav>
  );
}
