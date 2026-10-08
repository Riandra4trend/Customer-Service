import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { formatDateTime, parseApiDate } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  IconButton,
  Money,
  PageHeader,
  Select,
  TextField,
  Timestamp,
  cx,
  expandedRowId,
  type Column,
} from '../../../ui';
import { normalizeOrderId, useAuditLog } from '../api';
import { OpsNav } from '../components/OpsNav';
import { opsMessages } from '../i18n';
import { labelFor } from '../labels';
import type { AuditEntry } from '../types';
import { AuditEntryDetails, useRoleLabel } from './AuditEntryDetails';
import {
  AUDIT_ACTION_PREFIXES,
  AUDIT_ACTOR_TYPES,
  AUDIT_LIMITS,
  AUDIT_RESULTS,
  EMPTY_FILTERS,
  actionLabel,
  draftKey,
  hasRefinements,
  hasServerFilters,
  parseAuditParams,
  pendingDrafts,
  refineEntries,
  resultTone,
  settleDrafts,
  shortId,
  showValues,
  toAuditParams,
  toAuditQuery,
  type AuditFilters,
  type DraftField,
  type Drafts,
} from './auditModel';
import { OrderDrawer } from './OrderDrawer';
import styles from './Audit.module.css';

const DEBOUNCE_MS = 300;
const CLEARED_DRAFTS: Drafts = { action: '', order: '', q: '' };

/** /ops/audit: server filters (action prefix, actor, order, limit) plus refinements over the loaded rows. */
export function AuditPage() {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const roleLabel = useRoleLabel();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseAuditParams(params), [params]);
  const query = useAuditLog(toAuditQuery(filters));
  const tableId = useId();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [orderId, setOrderId] = useState<string | null>(null);

  // Text inputs show what the person typed (a draft) and reach the URL after 300 ms of quiet. Every URL write goes
  // through `writeFilters`, which builds on the newest filters asked for: the router applies a navigation in a
  // transition, so `filters` can lag behind for a moment, and a write based on it could bring back a filter that
  // was just cleared (typing right after "clear all"). When the URL's text filters change, our own write landing
  // only settles the drafts it carried (newer typing stays); any other change (back/forward) replaces them.
  const [drafts, setDrafts] = useState<Drafts>({});
  const [written, setWritten] = useState<string | null>(null);
  const urlKey = draftKey(filters);
  const [seenKey, setSeenKey] = useState(urlKey);
  if (seenKey !== urlKey) {
    setSeenKey(urlKey);
    setDrafts((d) => (urlKey === written ? settleDrafts(d, filters) : {}));
  }
  const latest = useRef(filters);
  useEffect(() => {
    latest.current = filters;
  }, [filters]);

  const writeFilters = useCallback(
    (next: AuditFilters) => {
      latest.current = next;
      setWritten(draftKey(next));
      setParams(toAuditParams(next), { replace: true });
    },
    [setParams],
  );

  /** A select, chip or link changed a filter: keep what is being typed elsewhere, show text values at once. */
  const commit = (next: Partial<AuditFilters>) => {
    setDrafts((d) => showValues(d, next, filters));
    writeFilters({ ...latest.current, ...pendingDrafts(drafts, filters), ...next });
  };

  useEffect(() => {
    const typed = pendingDrafts(drafts, filters);
    if (Object.keys(typed).length === 0) return undefined;
    const id = window.setTimeout(() => writeFilters({ ...latest.current, ...typed }), DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [drafts, filters, writeFilters]);

  const draftValue = (field: DraftField) => drafts[field] ?? filters[field];

  const entries = useMemo(() => query.data?.entries ?? [], [query.data]);
  const rows = useMemo(() => refineEntries(entries, filters), [entries, filters]);
  const refined = hasRefinements(filters);
  const anyFilter = hasServerFilters(filters) || refined;

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const filterToOrder = (id: string) => {
    commit({ order: normalizeOrderId(id) });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const columns: Column<AuditEntry>[] = [
    {
      id: 'toggle',
      header: <span className="visually-hidden">{t('audit.colDetails')}</span>,
      mobileLabel: '',
      width: '48px',
      cell: (e) => {
        const open = expanded.has(e.id);
        const label = t(open ? 'audit.collapse' : 'audit.expand', { action: actionLabel(t, e.action) });
        return (
          <IconButton
            size="sm"
            icon={open ? 'chevron-up' : 'chevron-down'}
            label={label}
            tooltip={false}
            aria-expanded={open}
            aria-controls={open ? expandedRowId(tableId, e.id) : undefined}
            onClick={() => toggle(e.id)}
          />
        );
      },
    },
    {
      id: 'time',
      header: t('audit.colTime'),
      nowrap: true,
      cell: (e) => {
        const d = parseApiDate(e.at);
        return (
          <span className={styles.timeCell}>
            <time dateTime={d.toISOString()} title={e.at}>
              {formatDateTime(d, lang)}
            </time>
            <Timestamp value={e.at} className={styles.subtle} />
          </span>
        );
      },
    },
    {
      id: 'actor',
      header: t('audit.colActor'),
      cell: (e) => (
        <span className={styles.stackCell}>
          <span className={styles.actorLine}>
            <Badge tone={e.actor_type === 'ai' ? 'brand' : 'neutral'}>{labelFor(t, 'actorType.', e.actor_type)}</Badge>
            {roleLabel(e.actor_role) ? <span>{roleLabel(e.actor_role)}</span> : null}
          </span>
          {e.actor_id ? (
            <span className={cx('mono', styles.subtle)} title={e.actor_id}>
              {shortId(e.actor_id)}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: 'action',
      header: t('audit.colAction'),
      rowHeader: true,
      cell: (e) => (
        <span className={styles.stackCell}>
          <span className={styles.actionLabel}>{actionLabel(t, e.action)}</span>
          <span className={cx('mono', styles.subtle, styles.breakable)}>{e.action}</span>
        </span>
      ),
    },
    {
      id: 'entity',
      header: t('audit.colEntity'),
      cell: (e) =>
        e.entity_type || e.entity_id || e.order_id ? (
          <span className={styles.stackCell}>
            {e.entity_type ? <span>{labelFor(t, 'entity.', e.entity_type)}</span> : null}
            {e.entity_id ? (
              <span className={cx('mono', styles.subtle)} title={e.entity_id}>
                {shortId(e.entity_id)}
              </span>
            ) : null}
            {e.order_id ? <span className="mono">{e.order_id}</span> : null}
          </span>
        ) : (
          <span className={styles.subtle}>{t('audit.noEntity')}</span>
        ),
    },
    {
      id: 'amount',
      header: t('audit.colAmount'),
      align: 'end',
      nowrap: true,
      cell: (e) => (e.amount === null ? null : <Money amount={e.amount} />),
    },
    {
      id: 'result',
      header: t('audit.colResult'),
      cell: (e) => <Badge tone={resultTone(e.result)}>{labelFor(t, 'result.', e.result)}</Badge>,
    },
    {
      id: 'policy',
      header: t('audit.colPolicy'),
      cell: (e) => (e.policy_version ? <span className={styles.policy}>{e.policy_version}</span> : null),
    },
  ];

  // Drafts are emptied in the same update, so typing right after the click starts from empty fields.
  const clearAll = () => {
    setDrafts(showValues({}, CLEARED_DRAFTS, filters));
    writeFilters(EMPTY_FILTERS);
  };

  const initialLoading = query.isPending;
  const busy = query.isFetching && query.isPlaceholderData;

  let emptyState = null;
  if (!initialLoading && rows.length === 0) {
    emptyState =
      entries.length > 0 && refined ? (
        <EmptyState
          compact
          headingLevel={3}
          icon="search"
          title={t('audit.emptyRefinedTitle')}
          body={t('audit.emptyRefinedBody')}
          action={
            <Button variant="secondary" onClick={() => commit({ result: '', q: '' })}>
              {t('audit.clearFilters')}
            </Button>
          }
        />
      ) : (
        <EmptyState
          compact
          headingLevel={3}
          icon="history"
          title={t('audit.emptyTitle')}
          body={t('audit.emptyBody')}
          action={
            anyFilter ? (
              <Button variant="secondary" onClick={clearAll}>
                {t('audit.clearFilters')}
              </Button>
            ) : undefined
          }
        />
      );
  }

  return (
    <>
      <OpsNav />
      <PageHeader title={t('audit.title')} description={t('audit.description')} />

      <section className={styles.filters} aria-labelledby={`${tableId}-filters`}>
        <h2 id={`${tableId}-filters`} className={styles.filtersTitle}>
          {t('audit.filtersTitle')}
        </h2>
        <div className={styles.filterRow}>
          <TextField
            label={t('audit.action')}
            hint={t('audit.actionHint')}
            value={draftValue('action')}
            maxLength={60}
            spellCheck={false}
            autoComplete="off"
            className="mono"
            onChange={(e) => setDrafts((d) => ({ ...d, action: e.target.value.replace(/%/g, '') }))}
            fieldClassName={styles.fieldAction}
          />
          <Select
            label={t('audit.actor')}
            value={filters.actor}
            onChange={(e) => commit({ actor: e.target.value as AuditFilters['actor'] })}
            options={[{ value: '', label: t('audit.actorAll') }, ...AUDIT_ACTOR_TYPES.map((a) => ({ value: a, label: t(`actorType.${a}`) }))]}
          />
          <TextField
            label={t('audit.orderId')}
            hint={t('audit.orderHint')}
            value={draftValue('order')}
            maxLength={40}
            spellCheck={false}
            autoComplete="off"
            className="mono"
            onChange={(e) => setDrafts((d) => ({ ...d, order: e.target.value }))}
          />
          <Select
            label={t('audit.limit')}
            value={String(filters.limit)}
            onChange={(e) => commit({ limit: Number(e.target.value) })}
            options={AUDIT_LIMITS.map((n) => ({ value: String(n), label: t('audit.limitOption', { count: n }) }))}
          />
        </div>
        <div className={styles.chips} role="group" aria-label={t('audit.quickPicks')}>
          <button type="button" className={styles.chip} aria-pressed={filters.action === ''} onClick={() => commit({ action: '' })}>
            {t('audit.chipAll')}
          </button>
          {AUDIT_ACTION_PREFIXES.map((prefix) => (
            <button
              key={prefix}
              type="button"
              className={styles.chip}
              aria-pressed={filters.action === prefix}
              onClick={() => commit({ action: filters.action === prefix ? '' : prefix })}
            >
              <span>{t(`audit.chip.${prefix}`)}</span>
              <span className={styles.chipCode}>{prefix}</span>
            </button>
          ))}
        </div>

        <div className={styles.refine}>
          <h2 className={styles.refineTitle}>{t('audit.refineTitle')}</h2>
          <div className={styles.refineRow}>
            <Select
              label={t('audit.result')}
              value={filters.result}
              onChange={(e) => commit({ result: e.target.value as AuditFilters['result'] })}
              options={[{ value: '', label: t('audit.resultAll') }, ...AUDIT_RESULTS.map((r) => ({ value: r, label: t(`result.${r}`) }))]}
            />
            <TextField
              label={t('audit.search')}
              hint={t('audit.searchHint')}
              type="search"
              startIcon="search"
              value={draftValue('q')}
              maxLength={80}
              onChange={(e) => setDrafts((d) => ({ ...d, q: e.target.value }))}
              fieldClassName={styles.fieldSearch}
            />
            {anyFilter ? (
              <Button variant="ghost" icon="close" onClick={clearAll} className={styles.clearButton}>
                {t('audit.clearFilters')}
              </Button>
            ) : null}
          </div>
        </div>
      </section>

      {query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <div className={cx(styles.results, busy && styles.busy)} aria-busy={busy || initialLoading || undefined}>
          <DataTable
            id={tableId}
            columns={columns}
            rows={rows}
            getRowId={(e) => e.id}
            caption={t('audit.caption')}
            loading={initialLoading}
            loadingRows={8}
            empty={emptyState}
            mobileLayout="stack"
            onRowActivate={(e) => toggle(e.id)}
            renderExpanded={(e) => <AuditEntryDetails entry={e} onViewOrder={setOrderId} onFilterOrder={filterToOrder} />}
            isRowExpanded={(e) => expanded.has(e.id)}
            getRowProps={(e) => ({ 'data-result': e.result, 'data-action': e.action })}
            className={styles.table}
          />
          {query.data ? (
            <div className={styles.footer} aria-live="polite">
              <p>
                {refined
                  ? t('audit.showingRefined', { shown: rows.length, count: entries.length })
                  : t('audit.showing', { count: entries.length })}
              </p>
              {entries.length >= filters.limit ? <p className={styles.subtle}>{t('audit.moreMayExist')}</p> : null}
            </div>
          ) : null}
        </div>
      )}

      <OrderDrawer orderId={orderId} onClose={() => setOrderId(null)} />
    </>
  );
}
