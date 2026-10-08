import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router';
import { useLabels, useT } from '../../../lib/i18n';
import { Skeleton, Timestamp, cx } from '../../../ui';
import { useQueueQuery } from '../api';
import { crmMessages } from '../i18n';
import { rowVertical, sortQueue } from '../logic';
import { queueLocation, queueSearchParams } from '../navigation';
import { countRefinements, parseQueueParams, toQueueQuery } from '../queue/filters';
import { SlaCountdown, VerticalBadge } from '../shared';
import styles from './Workspace.module.css';

/** The queue list the agent came from (same view and filters), as a compact list next to the conversation. */
export function QueuePane({ currentId }: { currentId: string }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const filters = useMemo(() => parseQueueParams(queueSearchParams()), []);
  const query = useQueueQuery(useMemo(() => toQueueQuery(filters), [filters]));
  const rows = useMemo(() => (query.data ? sortQueue(query.data.items, filters.sort) : []), [query.data, filters.sort]);
  const refinements = countRefinements(filters);
  const listRef = useRef<HTMLUListElement>(null);

  // Keep the open conversation in view (the list can be long).
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    const current = listRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    current?.scrollIntoView?.({ block: 'nearest' });
  }, [hasRows, currentId]);

  return (
    <nav className={styles.queuePane} aria-label={t('ws.queue.title')}>
      <div className={styles.queuePaneHead}>
        <Link to={queueLocation()} className={styles.queuePaneTitle}>
          {t(`filter.${filters.view}`)}
          {refinements ? <span className={styles.queuePaneFilters}>{t('ws.queue.filters', { count: refinements })}</span> : null}
        </Link>
        {query.data ? <span className={styles.queuePaneCount}>{query.data.total ?? rows.length}</span> : null}
      </div>
      <ul ref={listRef} className={styles.queuePaneList}>
        {query.isPending
          ? Array.from({ length: 6 }, (_, i) => (
              <li key={i} className={styles.queuePaneSkeleton}>
                <Skeleton lines={2} />
              </li>
            ))
          : rows.map((item) => {
              const vertical = rowVertical(item);
              return (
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
                      {vertical ? <VerticalBadge vertical={vertical} compact /> : null}
                      <span>{labels.conversationStatus(item.status)}</span>
                      {item.case ? <span className="mono">{item.case.reference}</span> : null}
                    </span>
                    {item.case ? <SlaCountdown sla={item.case} /> : null}
                  </Link>
                </li>
              );
            })}
        {query.data && rows.length === 0 ? <li className={styles.queuePaneEmpty}>{t('ws.queue.empty')}</li> : null}
      </ul>
    </nav>
  );
}
