import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../../lib/auth';
import { useNow } from '../../../lib/format';
import { useLabels, useT } from '../../../lib/i18n';
import type { StaffCrmFrame } from '../../../lib/ws';
import {
  Avatar,
  Badge,
  DataTable,
  EmptyState,
  ErrorState,
  IconButton,
  PageHeader,
  SegmentedControl,
  Select,
  TextField,
  Timestamp,
  cx,
  toast,
  type Column,
} from '../../../ui';
import { useAgents, useQueueOverview, useQueueQuery } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { useCrmQueueLive, useRecentlyChanged } from '../live';
import { firstName, isBreached, isCaseActive, isCaseReferenceQuery, plainPreview, sortQueue, viewItems, type QueueSort } from '../logic';
import { rememberQueueLocation } from '../navigation';
import { ConversationStatusBadge, PriorityBadge, SlaCountdown } from '../shared';
import type { QueueItem, QueueView } from '../types';
import { SectionNav } from './SectionNav';
import styles from './Queue.module.css';
import { ATTENTION_VIEWS, isQueueView, parseView, QUEUE_VIEWS, serverFilterOf, STATUS_VIEWS } from './views';

const SEARCH_DEBOUNCE_MS = 300;

function useViewLabel() {
  const t = useT(crmMessages);
  const labels = useLabels();
  return useCallback((view: QueueView) => (isQueueView(view) ? labels.queue(view) : t(`filter.${view}`)), [t, labels]);
}

export function QueuePage() {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crmLabels = useCrmLabels();
  const viewLabel = useViewLabel();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = parseView(params.get('view'));
  const q = params.get('q') ?? '';
  const sort: QueueSort = params.get('sort') === 'recent' ? 'recent' : 'urgency';
  const now = useNow(30_000);
  const changed = useRecentlyChanged();

  // Remember where the queue was, so the workspace's back link and queue pane return to the same view.
  useEffect(() => rememberQueueLocation(params.toString()), [params]);

  const onFrame = useCallback(
    (frame: StaffCrmFrame) => {
      if (frame.type !== 'conversation.escalated' || !frame.created || !frame.conversation_id) return;
      const id = frame.conversation_id;
      toast.info(
        frame.case_reference
          ? t('queue.newCase', { ref: frame.case_reference, queue: labels.queue(frame.queue) })
          : t('queue.newCaseNoRef', { queue: labels.queue(frame.queue) }),
        { id: `crm-new-case-${frame.case_id}`, action: { label: t('queue.openNewCase'), onClick: () => navigate(`/crm/c/${id}`) } },
      );
    },
    [t, labels, navigate],
  );
  const live = useCrmQueueLive(onFrame);

  const overview = useQueueOverview();
  const caseRefSearch = isCaseReferenceQuery(q);
  const active = useQueueQuery(serverFilterOf(view), caseRefSearch ? '' : q);
  const agents = useAgents();
  const agentNames = useMemo(() => new Map((agents.data ?? []).map((a) => [a.id, a.name])), [agents.data]);

  const rows = useMemo(
    () => (active.data ? sortQueue(viewItems(active.data.items, view, q, now), sort) : []),
    [active.data, view, q, now, sort],
  );
  const breachedCount = useMemo(() => (overview.data ? overview.data.items.filter((i) => isBreached(i, now)).length : null), [overview.data, now]);
  const waitingCount = overview.data?.counts.waiting ?? null;

  const counts: Partial<Record<QueueView, number>> = overview.data
    ? {
        all: overview.data.items.length,
        waiting: overview.data.counts.waiting,
        human_active: overview.data.counts.human_active,
        ai_active: overview.data.counts.ai_active,
        escalated: overview.data.counts.escalated,
        sla_breached: breachedCount ?? undefined,
      }
    : {};

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key === 'q' });
  };

  // Search: typed text is local, the URL (and the request) follows after a short pause.
  const [draft, setDraft] = useState(q);
  const [draftFor, setDraftFor] = useState(q);
  if (draftFor !== q) {
    setDraftFor(q);
    setDraft(q);
  }
  useEffect(() => {
    if (draft === q) return undefined;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(params);
      if (draft.trim()) next.set('q', draft.trim());
      else next.delete('q');
      setParams(next, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, q, params, setParams]);

  const openRow = useCallback((item: QueueItem) => navigate(`/crm/c/${item.conversation_id}`), [navigate]);
  const socketDown = live.state === 'reconnecting' || live.state === 'closed';

  const columns: Column<QueueItem>[] = [
    {
      id: 'customer',
      header: t('col.customer'),
      mobileLabel: '',
      rowHeader: true,
      cell: (item) => {
        const mine = !!user && item.assigned_agent_id === user.id;
        const preview = plainPreview(item.last_message);
        return (
          <div className={styles.who}>
            <Avatar name={item.customer.name} size="sm" />
            <div className={styles.whoText}>
              <div className={styles.nameLine}>
                <Link to={`/crm/c/${item.conversation_id}`} tabIndex={-1} className={styles.name}>
                  {item.customer.name}
                </Link>
                {mine ? <Badge tone="brand">{t('row.mine')}</Badge> : null}
                {changed.has(item.conversation_id) ? <span className={styles.changedDot} title={t('row.changed')} aria-hidden="true" /> : null}
              </div>
              <p className={styles.preview}>
                {item.intent ? <span className={styles.intent}>{crmLabels.intent(item.intent)}</span> : null}
                <span className={styles.previewText}>{preview || t('row.noMessage')}</span>
              </p>
              <div className={styles.mobileMeta}>
                <ConversationStatusBadge status={item.status} />
                {item.case && isCaseActive(item.case) ? <PriorityBadge priority={item.priority} /> : null}
                {item.case ? <span className="mono">{item.case.reference}</span> : null}
                <SlaCountdown sla={item.case} />
                <Timestamp value={item.last_activity_at} className={styles.muted} />
              </div>
            </div>
          </div>
        );
      },
    },
    {
      id: 'case',
      header: t('col.case'),
      className: styles.desktopCol,
      width: '150px',
      cell: (item) =>
        item.case ? (
          <div className={styles.caseCell}>
            <span className={cx('mono', styles.caseRef)}>{item.case.reference}</span>
            <span className={styles.muted}>{labels.queue(item.case.queue)}</span>
            {isCaseActive(item.case) ? <PriorityBadge priority={item.priority} /> : <span className={styles.muted}>{t('row.caseStatus', { status: labels.caseStatus(item.case.status).toLowerCase() })}</span>}
          </div>
        ) : (
          <span className={styles.muted}>{t('row.noCase')}</span>
        ),
    },
    {
      id: 'status',
      header: t('col.status'),
      className: styles.desktopCol,
      width: '170px',
      cell: (item) => {
        const owner = item.assigned_agent_id;
        const ownerText = !owner
          ? item.status === 'AI_ACTIVE' || item.status === 'RESOLVED' || item.status === 'CLOSED'
            ? null
            : t('row.unassigned')
          : owner === user?.id
            ? t('ws.meta.withYou')
            : t('row.with', { name: firstName(agentNames.get(owner)) || t('row.otherStaff') });
        return (
          <div className={styles.statusCell}>
            <ConversationStatusBadge status={item.status} />
            {ownerText ? <span className={styles.muted}>{ownerText}</span> : null}
          </div>
        );
      },
    },
    {
      id: 'sla',
      header: t('col.sla'),
      className: styles.desktopCol,
      width: '140px',
      cell: (item) => <SlaCountdown sla={item.case} />,
    },
    {
      id: 'activity',
      header: t('col.activity'),
      className: styles.desktopCol,
      width: '110px',
      cell: (item) => <Timestamp value={item.last_activity_at} className={styles.muted} />,
    },
  ];

  const emptyState = (() => {
    if (q) {
      return <EmptyState icon="search" title={t('empty.search.title', { q })} body={t('empty.search.body')} />;
    }
    const showAll =
      view === 'all' ? undefined : (
        <Link to="/crm" className={styles.textLink}>
          {t('empty.showAll')}
        </Link>
      );
    if (isQueueView(view)) {
      return <EmptyState icon="inbox" title={t('empty.queue.title', { queue: labels.queue(view) })} body={t('empty.body')} action={showAll} />;
    }
    const bodies: Partial<Record<QueueView, string>> = {
      all: t('empty.all.body'),
      waiting: t('empty.waiting.body'),
      mine: t('empty.mine.body'),
      sla_breached: t('empty.sla_breached.body'),
    };
    return <EmptyState icon="inbox" title={t(`empty.${view}.title`)} body={bodies[view] ?? t('empty.body')} action={showAll} />;
  })();

  const filterOptions = [...STATUS_VIEWS, ...ATTENTION_VIEWS, ...QUEUE_VIEWS].map((v) => ({
    value: v,
    label: counts[v] !== undefined ? t('filter.withCount', { label: viewLabel(v), count: counts[v] }) : viewLabel(v),
  }));

  return (
    <div className={styles.page}>
      <PageHeader
        title={t('queue.title')}
        meta={
          <div className={styles.attention}>
            {waitingCount !== null ? (
              waitingCount > 0 ? (
                <Link to="/crm?view=waiting" className={styles.waitingPill}>
                  <span className={styles.pulse} aria-hidden="true" />
                  {t('queue.waiting', { count: waitingCount })}
                </Link>
              ) : (
                <span className={styles.calm}>{t('queue.waiting', { count: 0 })}</span>
              )
            ) : null}
            {breachedCount !== null ? (
              breachedCount > 0 ? (
                <Link to="/crm?view=sla_breached" className={styles.breachedLink}>
                  {t('queue.breached', { count: breachedCount })}
                </Link>
              ) : (
                <span className={styles.calm}>{t('queue.calm')}</span>
              )
            ) : null}
            {overview.dataUpdatedAt ? (
              <span className={styles.updated}>
                {socketDown ? t('queue.paused') : t('queue.updated')}
                {socketDown ? null : <Timestamp value={overview.dataUpdatedAt} />}
              </span>
            ) : null}
          </div>
        }
      />
      <SectionNav />
      <div className={styles.layout}>
        <nav className={styles.rail} aria-label={t('filter.nav')}>
          {(
            [
              ['filter.group.status', STATUS_VIEWS],
              ['filter.group.attention', ATTENTION_VIEWS],
              ['filter.group.queues', QUEUE_VIEWS],
            ] as const
          ).map(([groupKey, views]) => (
            <div key={groupKey} className={styles.railGroup}>
              <h2 className={styles.railTitle}>{t(groupKey)}</h2>
              <ul className={styles.railList}>
                {views.map((v) => {
                  const count = counts[v];
                  const tone = v === 'waiting' && count ? 'attention' : v === 'sla_breached' && count ? 'danger' : 'neutral';
                  const next = new URLSearchParams(params);
                  if (v === 'all') next.delete('view');
                  else next.set('view', v);
                  const qs = next.toString();
                  return (
                    <li key={v}>
                      <Link
                        to={qs ? `/crm?${qs}` : '/crm'}
                        className={styles.railLink}
                        aria-current={view === v ? 'page' : undefined}
                      >
                        <span className={styles.railLabel}>{viewLabel(v)}</span>
                        {count !== undefined ? (
                          <span className={cx(styles.railCount, tone === 'attention' && styles.railCountAttention, tone === 'danger' && styles.railCountDanger)}>
                            {count}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className={styles.main}>
          <div className={styles.toolbar}>
            <TextField
              label={t('search.label')}
              hideLabel
              type="search"
              startIcon="search"
              placeholder={t('search.placeholder')}
              maxLength={80}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              fieldClassName={styles.search}
              endSlot={
                draft ? (
                  <IconButton
                    size="sm"
                    icon="close"
                    label={t('search.clear')}
                    tooltip={false}
                    onClick={() => {
                      setDraft('');
                      setParam('q', null);
                    }}
                  />
                ) : undefined
              }
            />
            <Select
              label={t('filter.label')}
              hideLabel
              options={filterOptions}
              value={view}
              onChange={(e) => setParam('view', e.target.value === 'all' ? null : e.target.value)}
              fieldClassName={styles.viewSelect}
            />
            <SegmentedControl
              legend={t('sort.label')}
              hideLegend
              value={sort}
              onChange={(v) => setParam('sort', v === 'urgency' ? null : v)}
              options={[
                { value: 'urgency', label: t('sort.urgency') },
                { value: 'recent', label: t('sort.recent') },
              ]}
              className={styles.sort}
            />
          </div>
          {caseRefSearch ? <p className={styles.hint}>{t('search.caseHint')}</p> : null}

          <div className={styles.tableWrap}>
            {active.isError && !active.data ? (
              <ErrorState error={active.error} title={t('queue.error')} onRetry={() => void active.refetch()} retrying={active.isFetching} />
            ) : (
              <DataTable
                caption={t('table.caption', { view: viewLabel(view) })}
                columns={columns}
                rows={rows}
                getRowId={(r) => r.conversation_id}
                loading={active.isPending}
                loadingRows={8}
                empty={emptyState}
                mobileLayout="stack"
                onRowActivate={openRow}
                className={styles.table}
                getRowProps={(item) => ({
                  className: cx(
                    item.status === 'WAITING_FOR_AGENT' && styles.rowWaiting,
                    isBreached(item, now) && styles.rowBreached,
                    changed.has(item.conversation_id) && styles.rowChanged,
                  ),
                })}
              />
            )}
          </div>
          <p className={styles.footnote}>
            {t('queue.cap')} <span className={styles.keys}>{t('queue.keys')}</span>
          </p>
        </div>
      </div>
    </div>
  );
}
