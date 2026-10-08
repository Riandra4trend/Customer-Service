import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { isApiError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useNow } from '../../../lib/format';
import { useLabels, useT } from '../../../lib/i18n';
import type { StaffCrmFrame } from '../../../lib/ws';
import {
  Avatar,
  Badge,
  Button,
  DataTable,
  Drawer,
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
import { firstName, isBreached, isCaseActive, plainPreview, rowVertical, sortQueue } from '../logic';
import { rememberQueueLocation } from '../navigation';
import { ConversationStatusBadge, CsatScore, PriorityBadge, SlaCountdown, VerticalBadge } from '../shared';
import type { QueueItem, QueueResponse, QueueView } from '../types';
import { useMediaQuery } from '../useMediaQuery';
import {
  ATTENTION_VIEWS,
  baseTotal,
  canonicalQueueSearch,
  clearRefinements,
  countRefinements,
  hasRefinements,
  MORE_KEYS,
  parseQueueParams,
  refinementOfParam,
  removeRefinement,
  STATUS_VIEWS,
  toQueueParams,
  toQueueQuery,
  VIEWS,
  type QueueFilters,
  type QueueSort,
} from './filters';
import { ActiveChips, RefineFilters } from './RefineFilters';
import { SectionNav } from './SectionNav';
import styles from './Queue.module.css';

const SEARCH_DEBOUNCE_MS = 300;

type FilterUpdate = QueueFilters | ((current: QueueFilters) => QueueFilters);
const MORE_KEY = 'cs.crm.moreFilters';

/** Count per view from the overview (filter=all over the same period): server counts where they exist. */
function viewCounts(overview: QueueResponse | undefined, meId: string | null): Partial<Record<QueueView, number>> {
  if (!overview) return {};
  return {
    all: overview.total ?? overview.items.length,
    waiting: overview.counts.waiting,
    human_active: overview.counts.human_active,
    ai_active: overview.counts.ai_active,
    resolved: overview.items.filter((i) => i.status === 'RESOLVED' || i.status === 'CLOSED').length,
    escalated: overview.counts.escalated,
    sla_breached: overview.counts.sla_breached,
    mine: meId ? overview.items.filter((i) => i.assigned_agent_id === meId).length : 0,
  };
}

function readMoreOpen(): boolean {
  try {
    return window.sessionStorage.getItem(MORE_KEY) === '1';
  } catch {
    return false;
  }
}

export function QueuePage() {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crmLabels = useCrmLabels();
  const { user, can } = useAuth();
  const meId = user?.id ?? null;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseQueueParams(params), [params]);
  const changed = useRecentlyChanged();
  const now = useNow(30_000);
  const phone = useMediaQuery('(max-width: 639px)');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(readMoreOpen);

  // Legacy or messy links (?view=refund, ?view=high_priority, unknown values) become the canonical URL once.
  const canonical = canonicalQueueSearch(params.toString());
  useEffect(() => {
    if (canonical !== null) setParams(new URLSearchParams(canonical), { replace: true });
  }, [canonical, setParams]);

  // Remember where the queue was, so the workspace's back link and queue pane return to the same list.
  useEffect(() => {
    if (canonical === null) rememberQueueLocation(params.toString());
  }, [params, canonical]);

  // Updates build on the last committed filters, not on this render's: two quick clicks (or a click right
  // after the search debounce) never overwrite each other while the URL change is still on its way.
  const latest = useRef(filters);
  useEffect(() => {
    latest.current = filters;
  }, [filters]);
  const commit = useCallback(
    (update: FilterUpdate, options: { replace?: boolean } = {}) => {
      const next = typeof update === 'function' ? update(latest.current) : update;
      latest.current = next;
      setParams(toQueueParams(next), { replace: options.replace ?? false });
    },
    [setParams],
  );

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

  const overview = useQueueOverview({ days: filters.days });
  const query = useMemo(() => toQueueQuery(filters), [filters]);
  const active = useQueueQuery(query);
  const agents = useAgents();
  const agentList = useMemo(() => agents.data ?? [], [agents.data]);
  const agentNames = useMemo(() => new Map(agentList.map((a) => [a.id, a.name])), [agentList]);

  // A stale link with a value the server rejects (400 invalid_filter): drop that refinement and carry on.
  useEffect(() => {
    const err = active.error;
    if (!isApiError(err) || err.code !== 'invalid_filter' || Array.isArray(err.details)) return;
    const key = refinementOfParam(String(err.details.param ?? ''));
    if (key) commit((current) => removeRefinement(current, key), { replace: true });
  }, [active.error, commit]);

  const rows = useMemo(() => (active.data ? sortQueue(active.data.items, filters.sort) : []), [active.data, filters.sort]);
  const counts = viewCounts(overview.data, meId);
  const facets = active.data?.facets;
  const total = active.data?.total ?? active.data?.items.length ?? null;
  const base = baseTotal(facets);
  const refinementCount = countRefinements(filters);
  const viewLabel = (v: QueueView) => t(`filter.${v}`);

  // Search: typed text is local, the URL (and the request) follows after a short pause.
  const [draft, setDraft] = useState(filters.q);
  const [draftFor, setDraftFor] = useState(filters.q);
  if (draftFor !== filters.q) {
    setDraftFor(filters.q);
    setDraft(filters.q);
  }
  useEffect(() => {
    if (draft.trim() === filters.q) return undefined;
    const timer = window.setTimeout(() => commit((current) => ({ ...current, q: draft.trim().slice(0, 80) }), { replace: true }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, filters.q, commit]);

  const toggleMore = () =>
    setMoreOpen((open) => {
      try {
        window.sessionStorage.setItem(MORE_KEY, open ? '0' : '1');
      } catch {
        // storage unavailable
      }
      return !open;
    });

  const openRow = useCallback((item: QueueItem) => navigate(`/crm/c/${item.conversation_id}`), [navigate]);
  const socketDown = live.state === 'reconnecting' || live.state === 'closed';
  const breachedCount = overview.data?.counts.sla_breached ?? null;
  const waitingCount = overview.data?.counts.waiting ?? null;
  // The overview with more than the visible view open when "More filters" holds active choices.
  const showMore = moreOpen || countRefinements(filters, MORE_KEYS) > 0;

  const columns: Column<QueueItem>[] = [
    {
      id: 'customer',
      header: t('col.customer'),
      mobileLabel: '',
      rowHeader: true,
      className: styles.customerCol,
      cell: (item) => {
        const mine = !!meId && item.assigned_agent_id === meId;
        const preview = plainPreview(item.last_message);
        const vertical = rowVertical(item);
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
                <Timestamp value={item.last_activity_at} className={styles.rowTime} />
              </div>
              <p className={styles.preview}>
                {vertical ? <VerticalBadge vertical={vertical} className={styles.rowVertical} /> : null}
                {item.intent ? <span className={styles.intent}>{crmLabels.intent(item.intent)}</span> : null}
                <span className={styles.previewText}>{preview || t('row.noMessage')}</span>
              </p>
              <div className={styles.mobileMeta}>
                <ConversationStatusBadge status={item.status} />
                {item.case && isCaseActive(item.case) ? <PriorityBadge priority={item.priority} /> : null}
                {item.case ? <span className="mono">{item.case.reference}</span> : null}
                <SlaCountdown sla={item.case} />
                {typeof item.csat_score === 'number' ? <CsatScore score={item.csat_score} /> : null}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      id: 'case',
      header: t('col.case'),
      className: cx(styles.desktopCol, styles.caseCol),
      cell: (item) =>
        item.case ? (
          <div className={styles.caseCell}>
            <span className={cx('mono', styles.caseRef)}>{item.case.reference}</span>
            <span className={styles.muted}>{labels.queue(item.case.queue)}</span>
            {isCaseActive(item.case) ? (
              <PriorityBadge priority={item.priority} />
            ) : (
              <span className={styles.muted}>{t('row.caseStatus', { status: labels.caseStatus(item.case.status).toLowerCase() })}</span>
            )}
          </div>
        ) : (
          <span className={styles.muted}>{t('row.noCase')}</span>
        ),
    },
    {
      id: 'status',
      header: t('col.status'),
      className: cx(styles.desktopCol, styles.statusCol),
      cell: (item) => {
        const owner = item.assigned_agent_id;
        const ownerText = !owner
          ? item.status === 'AI_ACTIVE' || item.status === 'RESOLVED' || item.status === 'CLOSED'
            ? null
            : t('row.unassigned')
          : owner === meId
            ? t('ws.meta.withYou')
            : t('row.with', { name: firstName(agentNames.get(owner)) || t('row.otherStaff') });
        return (
          <div className={styles.statusCell}>
            <ConversationStatusBadge status={item.status} />
            {ownerText ? <span className={styles.muted}>{ownerText}</span> : null}
            {typeof item.csat_score === 'number' ? <CsatScore score={item.csat_score} /> : null}
          </div>
        );
      },
    },
    {
      id: 'sla',
      header: t('col.sla'),
      className: cx(styles.desktopCol, styles.slaCol),
      cell: (item) => <SlaCountdown sla={item.case} />,
    },
  ];

  const clearAll = () => {
    setDraft('');
    commit((current) => ({ ...clearRefinements(current), q: '' }));
  };

  const emptyState = (() => {
    if (hasRefinements(filters) || filters.q) {
      return (
        <EmptyState
          icon="search"
          title={filters.q && !hasRefinements(filters) ? t('empty.search.title', { q: filters.q }) : t('empty.filtered.title')}
          body={filters.q && !hasRefinements(filters) ? t('empty.search.body') : t('empty.filtered.body')}
          action={
            <Button icon="close" onClick={clearAll}>
              {filters.q && hasRefinements(filters) ? t('filter.clearAll') : hasRefinements(filters) ? t('filter.clear') : t('search.clear')}
            </Button>
          }
        />
      );
    }
    const showAll =
      filters.view === 'all' ? undefined : (
        <Link to="/crm" className={styles.textLink}>
          {t('empty.showAll')}
        </Link>
      );
    const bodies: Partial<Record<QueueView, string>> = {
      all: t('empty.all.body', { days: filters.days }),
      waiting: t('empty.waiting.body'),
      mine: t('empty.mine.body'),
      sla_breached: t('empty.sla_breached.body'),
    };
    return <EmptyState icon="inbox" title={t(`empty.${filters.view}.title`, { days: filters.days })} body={bodies[filters.view] ?? t('empty.body')} action={showAll} />;
  })();

  const viewOptions = VIEWS.map((v) => ({
    value: v,
    label: counts[v] !== undefined ? t('filter.withCount', { label: viewLabel(v), count: counts[v] }) : viewLabel(v),
  }));

  const summary =
    total === null
      ? null
      : refinementCount > 0 && base !== null
        ? t('summary.filtered', { shown: total, total: base })
        : t('summary.count', { count: total });

  const refine = (layout: 'bar' | 'sheet') => (
    <RefineFilters
      filters={filters}
      facets={facets ?? overview.data?.facets}
      agents={agentList}
      meId={meId}
      canBeMine={can('crm:takeover')}
      onChange={commit}
      moreOpen={showMore}
      onMoreToggle={toggleMore}
      layout={layout}
    />
  );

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
            ] as const
          ).map(([groupKey, views]) => (
            <div key={groupKey} className={styles.railGroup}>
              <h2 className={styles.railTitle}>{t(groupKey)}</h2>
              <ul className={styles.railList}>
                {views.map((v: QueueView) => {
                  const count = counts[v];
                  const tone = v === 'waiting' && count ? 'attention' : v === 'sla_breached' && count ? 'danger' : 'neutral';
                  const qs = toQueueParams({ ...filters, view: v }).toString();
                  return (
                    <li key={v}>
                      <Link to={qs ? `/crm?${qs}` : '/crm'} className={styles.railLink} aria-current={filters.view === v ? 'page' : undefined}>
                        <span className={styles.railLabel}>{viewLabel(v)}</span>
                        {count !== undefined ? (
                          <span
                            className={cx(
                              styles.railCount,
                              count === 0 && styles.railCountZero,
                              tone === 'attention' && styles.railCountAttention,
                              tone === 'danger' && styles.railCountDanger,
                            )}
                          >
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
              title={t('search.hint')}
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
                      commit((current) => ({ ...current, q: '' }), { replace: true });
                    }}
                  />
                ) : undefined
              }
            />
            <Select
              label={t('filter.label')}
              hideLabel
              options={viewOptions}
              value={filters.view}
              onChange={(e) => {
                const view = e.target.value as QueueView;
                commit((current) => ({ ...current, view }));
              }}
              fieldClassName={styles.viewSelect}
            />
            {phone ? (
              <Button icon="filter" onClick={() => setSheetOpen(true)} className={styles.filterButton} aria-haspopup="dialog">
                {refinementCount ? t('filter.buttonCount', { count: refinementCount }) : t('filter.button')}
              </Button>
            ) : null}
            <SegmentedControl<QueueSort>
              legend={t('sort.label')}
              hideLegend
              value={filters.sort}
              onChange={(v) => commit((current) => ({ ...current, sort: v }), { replace: true })}
              options={[
                { value: 'urgency', label: t('sort.urgency') },
                { value: 'recent', label: t('sort.recent') },
              ]}
              className={styles.sort}
            />
          </div>

          {phone ? null : (
            <section className={styles.refineSection} aria-label={t('filter.section')}>
              {refine('bar')}
            </section>
          )}

          <div className={styles.resultBar}>
            <ActiveChips filters={filters} agents={agentList} meId={meId} onChange={commit} />
            <p className={styles.summary} aria-live="polite" aria-atomic="true">
              {summary}
              {active.data?.total !== undefined && active.data.total > active.data.items.length ? ` ${t('summary.capped', { count: active.data.items.length })}` : null}
              {active.isPlaceholderData ? <span className="visually-hidden"> {t('summary.loading')}</span> : null}
            </p>
          </div>

          <div className={cx(styles.tableWrap, active.isPlaceholderData && styles.tableStale)} aria-busy={active.isPlaceholderData || undefined}>
            {active.isError && !active.data ? (
              <ErrorState error={active.error} title={t('queue.error')} onRetry={() => void active.refetch()} retrying={active.isFetching} />
            ) : (
              <DataTable
                caption={t('table.caption', { view: viewLabel(filters.view) })}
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
            {t('queue.cap', { days: filters.days })} <span className={styles.keys}>{t('queue.keys')}</span>
          </p>
        </div>
      </div>

      {phone ? (
        <Drawer
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={t('filter.sheetTitle')}
          footer={
            <div className={styles.sheetFooter}>
              <Button variant="ghost" onClick={() => commit(clearRefinements)} disabled={refinementCount === 0}>
                {t('filter.clear')}
              </Button>
              <Button variant="primary" onClick={() => setSheetOpen(false)}>
                {total === null ? t('filter.show') : t('filter.showCount', { count: total })}
              </Button>
            </div>
          }
        >
          {refine('sheet')}
        </Drawer>
      ) : null}
    </div>
  );
}
