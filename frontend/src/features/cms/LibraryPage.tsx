import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../lib/auth';
import { commonMessages, useLabels, useT } from '../../lib/i18n';
import {
  Badge,
  Button,
  cx,
  DataTable,
  EmptyState,
  ErrorState,
  Icon,
  PageHeader,
  Pagination,
  Select,
  TextField,
  Timestamp,
  toast,
  type Column,
} from '../../ui';
import { useCategories, useDocuments } from './api';
import { MAX_QUERY } from './forms';
import { hasInjectionWarning, isProcessing, libraryAttention, type LibraryAttention } from './lifecycle';
import { AudienceBadge, LifecycleBadge, LiveStateTag, Mono, ProcessingBadge, useCmsT } from './parts';
import { UploadDialog } from './UploadDialog';
import { useMediaQuery } from './useMediaQuery';
import styles from './Library.module.css';
import { DOC_TYPES, LIFECYCLES, type Audience, type DocType, type DocumentListItem, type DocumentListQuery, type DocumentStatus } from './types';

const PAGE_SIZE = 25;
const SERVER_CAP = 500;
/** Below this width the "latest version", "review" and "updated" columns fold into a line under the title. */
const ALL_COLUMNS_QUERY = '(min-width: 1280px)';

type StatusFilter = 'active' | 'archived' | 'all';
type ProcessingFilter = '' | 'active' | 'READY' | 'FAILED';

interface Filters {
  q: string;
  type: DocType | '';
  category: string;
  audience: Audience | '';
  status: StatusFilter;
  lifecycle: string;
  processing: ProcessingFilter;
  tag: string;
  flagged: boolean;
}

function readFilters(params: URLSearchParams): Filters {
  const type = params.get('type') ?? '';
  const audience = params.get('audience') ?? '';
  const status = params.get('status');
  const processing = params.get('processing') ?? '';
  return {
    q: params.get('q') ?? '',
    type: (DOC_TYPES as readonly string[]).includes(type) ? (type as DocType) : '',
    category: params.get('category') ?? '',
    audience: audience === 'PUBLIC' || audience === 'INTERNAL' ? audience : '',
    status: status === 'archived' || status === 'all' ? status : 'active',
    lifecycle: params.get('lifecycle') ?? '',
    processing: (['active', 'READY', 'FAILED'] as const).includes(processing as 'active') ? (processing as ProcessingFilter) : '',
    tag: params.get('tag') ?? '',
    flagged: params.get('flagged') === '1',
  };
}

function serverQuery(f: Filters): DocumentListQuery {
  const status: DocumentStatus | undefined = f.status === 'active' ? 'ACTIVE' : f.status === 'archived' ? 'ARCHIVED' : undefined;
  return {
    q: f.q.trim() || undefined,
    doc_type: f.type || undefined,
    category: f.category || undefined,
    audience: f.audience || undefined,
    status,
  };
}

function clientFilter(docs: readonly DocumentListItem[], f: Filters): DocumentListItem[] {
  return docs.filter((d) => {
    const latest = d.latest_version;
    if (f.lifecycle && latest?.lifecycle_status !== f.lifecycle) return false;
    if (f.processing === 'active' && !(latest && isProcessing(latest.processing_status))) return false;
    if ((f.processing === 'READY' || f.processing === 'FAILED') && latest?.processing_status !== f.processing) return false;
    if (f.tag && !d.tags.includes(f.tag)) return false;
    if (f.flagged && !(hasInjectionWarning(d.published_version) || hasInjectionWarning(latest))) return false;
    return true;
  });
}

type AttentionTone = 'attention' | 'danger' | 'brand';

/** CSS Modules export camelCase names only: tone classes are looked up through a map, never built from a string. */
const TONE_CLASS: Record<AttentionTone, string | undefined> = {
  attention: styles.toneAttention,
  danger: styles.toneDanger,
  brand: styles.toneBrand,
};

/** The focal line: what needs a person right now, in words, each item one click away. */
function AttentionSummary({ attention, onFilter }: { attention: LibraryAttention; onFilter: (patch: Record<string, string>) => void }) {
  const t = useCmsT();
  const { can } = useAuth();
  const canApprove = can('knowledge:approve');
  const canPublish = can('knowledge:publish');
  const items: { key: string; tone: AttentionTone; icon: 'clock' | 'warning' | 'refresh' | 'shield' | 'check'; text: string; action: ReactNode }[] = [];

  if (attention.inReview > 0) {
    items.push({
      key: 'review',
      tone: 'attention',
      icon: 'clock',
      text: canApprove ? t('attention.reviewApprover', { count: attention.inReview }) : t('attention.reviewOther', { count: attention.inReview }),
      action: (
        <Link to="/cms/review" className={styles.attentionLink}>
          {t('attention.openReview')}
        </Link>
      ),
    });
  }
  if (attention.readyToPublish.length > 0) {
    items.push({
      key: 'publish',
      tone: canPublish ? 'attention' : 'brand',
      icon: 'check',
      text: canPublish
        ? t('attention.publishReady', { count: attention.readyToPublish.length })
        : t('attention.publishWaiting', { count: attention.readyToPublish.length }),
      action: (
        <button type="button" className={styles.attentionLink} onClick={() => onFilter({ lifecycle: 'APPROVED' })}>
          {t('attention.show')}
        </button>
      ),
    });
  }
  if (attention.flagged.length > 0) {
    items.push({
      key: 'flagged',
      tone: 'attention',
      icon: 'shield',
      text: t('attention.flagged', { count: attention.flagged.length }),
      action: (
        <button type="button" className={styles.attentionLink} onClick={() => onFilter({ flagged: '1' })}>
          {t('attention.show')}
        </button>
      ),
    });
  }
  if (attention.failed.length > 0) {
    items.push({
      key: 'failed',
      tone: 'danger',
      icon: 'warning',
      text: t('attention.failed', { count: attention.failed.length }),
      action: (
        <button type="button" className={styles.attentionLink} onClick={() => onFilter({ processing: 'FAILED' })}>
          {t('attention.show')}
        </button>
      ),
    });
  }
  if (attention.processing.length > 0) {
    items.push({
      key: 'processing',
      tone: 'brand',
      icon: 'refresh',
      text: t('attention.processing', { count: attention.processing.length }),
      action: (
        <button type="button" className={styles.attentionLink} onClick={() => onFilter({ processing: 'active' })}>
          {t('attention.show')}
        </button>
      ),
    });
  }

  return (
    <section className={styles.attention} aria-labelledby="cms-attention-heading">
      <h2 id="cms-attention-heading" className="visually-hidden">
        {t('attention.heading')}
      </h2>
      {items.length === 0 ? (
        <p className={styles.attentionClear}>
          <span className={styles.attentionClearIcon}>
            <Icon name="check" size={18} />
          </span>
          {t('attention.clear', { live: attention.live, total: attention.total })}
        </p>
      ) : (
        <ul className={styles.attentionList}>
          {items.map((item) => (
            <li key={item.key} className={cx(styles.attentionItem, TONE_CLASS[item.tone])}>
              <span className={styles.attentionIcon}>
                <Icon name={item.icon} size={18} />
              </span>
              <span className={styles.attentionText}>{item.text}</span>
              {item.action}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function LibraryPage() {
  const t = useCmsT();
  const tc = useT(commonMessages);
  const labels = useLabels();
  const navigate = useNavigate();
  const { can } = useAuth();
  const allColumns = useMediaQuery(ALL_COLUMNS_QUERY);
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readFilters(params), [params]);
  const [qInput, setQInput] = useState(filters.q);
  const [lastQ, setLastQ] = useState(filters.q);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [showMore, setShowMore] = useState(() => {
    const f = readFilters(params);
    return !!(f.lifecycle || f.processing || f.tag || f.status !== 'active');
  });

  // External changes to ?q (back button, "clear filters") flow into the input (render-time sync).
  if (filters.q !== lastQ) {
    setLastQ(filters.q);
    setQInput(filters.q);
  }

  const setFilter = (patch: Record<string, string>) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    );
  };

  // Debounced search (the list is server-filtered by q).
  useEffect(() => {
    if (qInput.trim() === filters.q.trim()) return undefined;
    const timer = window.setTimeout(() => {
      setLastQ(qInput.trim());
      setFilter({ q: qInput.trim() });
    }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput]);

  const query = serverQuery(filters);
  const docs = useDocuments(query);
  const categories = useCategories();
  const all = useMemo(() => docs.data?.documents ?? [], [docs.data]);
  const rows = useMemo(() => clientFilter(all, filters), [all, filters]);
  const attentionSource = useDocuments({ status: 'ACTIVE' });
  const attention = useMemo(() => libraryAttention(attentionSource.data?.documents ?? []), [attentionSource.data]);
  const tagOptions = useMemo(() => [...new Set(all.flatMap((d) => d.tags))].sort(), [all]);

  const filterKey = params.toString();
  const [pageState, setPageState] = useState({ key: filterKey, page: 1 });
  const page = pageState.key === filterKey ? pageState.page : 1;
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const secondaryActive = [filters.lifecycle, filters.processing, filters.tag, filters.flagged ? '1' : '', filters.status !== 'active' ? filters.status : ''].filter(Boolean).length;
  const anyFilter = !!(filters.q || filters.type || filters.category || filters.audience) || secondaryActive > 0;

  const clearFilters = () => {
    setQInput('');
    setParams(new URLSearchParams(), { replace: true });
  };

  const columns: Column<DocumentListItem>[] = [
    {
      id: 'title',
      header: t('col.document'),
      // Phones: the title is the card's heading (no label column).
      mobileLabel: '',
      rowHeader: true,
      sortValue: (d) => d.title,
      cell: (d) => (
        <div className={styles.titleCell}>
          <Link to={`/cms/d/${d.id}`} className={styles.titleLink}>
            {d.title}
          </Link>
          <span className={styles.titleMeta}>
            {d.status === 'ARCHIVED' ? <Badge tone="neutral">{t('docStatus.ARCHIVED')}</Badge> : null}
            <span>{t('cell.versionCount', { count: d.version_count })}</span>
            {d.requires_approval ? <span>{t('cell.needsApproval')}</span> : null}
            {d.tags.slice(0, 3).map((tag) => (
              <span key={tag} className={styles.tagChip}>
                {tag}
              </span>
            ))}
            {d.tags.length > 3 ? <span>+{d.tags.length - 3}</span> : null}
          </span>
          {allColumns ? null : (
            // Narrow screens: what the folded "latest", "review" and "updated" columns would say.
            <span className={styles.compactMeta}>
              {d.latest_version && d.latest_version.id !== d.published_version?.id ? (
                <span className={styles.versionCell}>
                  {t('col.latest')} <Mono>v{d.latest_version.version_label}</Mono>
                  <LifecycleBadge lifecycle={d.latest_version.lifecycle_status} />
                </span>
              ) : null}
              {d.pending_review > 0 ? (
                <Badge tone="attention" icon="clock">
                  {t('cell.pending', { count: d.pending_review })}
                </Badge>
              ) : null}
              <span>
                {t('col.updated')} <Timestamp value={d.updated_at} />
              </span>
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'type',
      header: t('col.type'),
      sortValue: (d) => labels.docType(d.doc_type),
      cell: (d) => (
        <div className={styles.twoLine}>
          <span>{labels.docType(d.doc_type)}</span>
          <span className={styles.muted}>{d.category?.name ?? t('cell.noCategory')}</span>
        </div>
      ),
    },
    {
      id: 'audience',
      header: t('col.audience'),
      cell: (d) => <AudienceBadge audience={d.audience} />,
    },
    {
      id: 'live',
      header: t('col.live'),
      cell: (d) =>
        d.published_version ? (
          <div className={styles.versionCell}>
            <Mono>v{d.published_version.version_label}</Mono>
            <LiveStateTag version={d.published_version} />
          </div>
        ) : (
          <span className={styles.muted}>{t('cell.noLive')}</span>
        ),
    },
    {
      id: 'latest',
      header: t('col.latest'),
      cell: (d) =>
        d.latest_version ? (
          <div className={styles.versionCell}>
            <Mono>v{d.latest_version.version_label}</Mono>
            <LifecycleBadge lifecycle={d.latest_version.lifecycle_status} />
            <ProcessingBadge version={d.latest_version} />
            {hasInjectionWarning(d.latest_version) ? (
              <Badge tone="attention" icon="shield">
                {t('cell.flagged')}
              </Badge>
            ) : null}
          </div>
        ) : (
          <span className={styles.muted}>{t('cell.noVersions')}</span>
        ),
    },
    {
      id: 'review',
      header: t('col.review'),
      sortValue: (d) => d.pending_review,
      cell: (d) =>
        d.pending_review > 0 ? (
          <Badge tone="attention" icon="clock">
            {t('cell.pending', { count: d.pending_review })}
          </Badge>
        ) : (
          <span className={styles.muted} aria-hidden="true">
            -
          </span>
        ),
    },
    {
      id: 'updated',
      header: t('col.updated'),
      sortValue: (d) => d.updated_at,
      nowrap: true,
      cell: (d) => <Timestamp value={d.updated_at} />,
    },
  ];

  const shownColumns = allColumns ? columns : columns.filter((c) => c.id !== 'latest' && c.id !== 'review' && c.id !== 'updated');
  const canUpload = can('knowledge:upload');
  const statusOptions = [
    { value: 'active', label: t('filter.statusActive') },
    { value: 'archived', label: t('filter.statusArchived') },
    { value: 'all', label: t('filter.statusAll') },
  ];

  return (
    <>
      <PageHeader
        title={t('library.title')}
        description={t('library.description')}
        actions={
          canUpload ? (
            <Button variant="primary" icon="upload" onClick={() => setUploadOpen(true)}>
              {t('library.upload')}
            </Button>
          ) : null
        }
      />

      {attentionSource.data ? <AttentionSummary attention={attention} onFilter={setFilter} /> : null}

      <section className={styles.filters} aria-label={t('filter.label')}>
        <div className={styles.filterRow}>
          <TextField
            label={t('filter.search')}
            hideLabel
            type="search"
            startIcon="search"
            placeholder={t('filter.search')}
            value={qInput}
            maxLength={MAX_QUERY}
            onChange={(e) => setQInput(e.target.value)}
            fieldClassName={styles.searchField}
          />
          <Select
            label={t('filter.type')}
            hideLabel
            options={DOC_TYPES.map((d) => ({ value: d, label: labels.docType(d) }))}
            placeholder={t('filter.allTypes')}
            value={filters.type}
            onChange={(e) => setFilter({ type: e.target.value })}
            fieldClassName={styles.filterSelect}
          />
          <Select
            label={t('filter.category')}
            hideLabel
            options={(categories.data?.categories ?? []).map((c) => ({ value: c.slug, label: c.name }))}
            placeholder={t('filter.allCategories')}
            value={filters.category}
            onChange={(e) => setFilter({ category: e.target.value })}
            fieldClassName={styles.filterSelect}
          />
          <Select
            label={t('filter.audience')}
            hideLabel
            options={[
              { value: 'PUBLIC', label: t('audience.PUBLIC') },
              { value: 'INTERNAL', label: t('audience.INTERNAL') },
            ]}
            placeholder={t('filter.allAudiences')}
            value={filters.audience}
            onChange={(e) => setFilter({ audience: e.target.value })}
            fieldClassName={styles.filterSelect}
          />
          <Button
            variant="ghost"
            icon="filter"
            aria-expanded={showMore}
            aria-controls={showMore ? 'cms-more-filters' : undefined}
            onClick={() => setShowMore((v) => !v)}
          >
            {showMore ? t('filter.fewer') : t('filter.more')}
            {!showMore && secondaryActive > 0 ? <span className={styles.filterCount}>{secondaryActive}</span> : null}
          </Button>
        </div>
        {showMore ? (
          <div className={styles.filterRow} id="cms-more-filters">
            <Select
              label={t('filter.status')}
              options={statusOptions}
              value={filters.status}
              onChange={(e) => setFilter({ status: e.target.value === 'active' ? '' : e.target.value })}
              fieldClassName={styles.filterSelect}
            />
            <Select
              label={t('filter.lifecycle')}
              options={LIFECYCLES.map((l) => ({ value: l, label: labels.lifecycle(l) }))}
              placeholder={t('filter.allLifecycles')}
              value={filters.lifecycle}
              onChange={(e) => setFilter({ lifecycle: e.target.value })}
              fieldClassName={styles.filterSelect}
            />
            <Select
              label={t('filter.processing')}
              options={[
                { value: 'active', label: t('filter.processingActive') },
                { value: 'READY', label: t('filter.processingReady') },
                { value: 'FAILED', label: t('filter.processingFailed') },
              ]}
              placeholder={t('filter.processingAll')}
              value={filters.processing}
              onChange={(e) => setFilter({ processing: e.target.value })}
              fieldClassName={styles.filterSelect}
            />
            <Select
              label={t('filter.tag')}
              options={tagOptions.map((tag) => ({ value: tag, label: tag }))}
              placeholder={t('filter.allTags')}
              value={filters.tag}
              onChange={(e) => setFilter({ tag: e.target.value })}
              fieldClassName={styles.filterSelect}
            />
          </div>
        ) : null}
        <div className={styles.filterSummary}>
          <span aria-live="polite">
            {docs.data ? t('filter.count', { shown: rows.length, total: all.length }) : null}
            {filters.flagged ? ` · ${t('cell.flagged')}` : ''}
          </span>
          {anyFilter ? (
            <Button variant="ghost" size="sm" icon="close" onClick={clearFilters}>
              {t('filter.clear')}
            </Button>
          ) : null}
        </div>
      </section>

      {all.length >= SERVER_CAP ? <p className={styles.cap}>{t('filter.cap')}</p> : null}

      {docs.isError ? (
        <ErrorState error={docs.error} title={t('library.errorTitle')} onRetry={() => void docs.refetch()} retrying={docs.isFetching} />
      ) : (
        <div className={styles.tableWrap}>
          <DataTable
            columns={shownColumns}
            rows={pageRows}
            getRowId={(d) => d.id}
            caption={t('table.caption')}
            loading={docs.isPending}
            loadingRows={6}
            mobileLayout="stack"
            onRowActivate={(d) => void navigate(`/cms/d/${d.id}`)}
            getRowProps={(d) => ({ className: d.status === 'ARCHIVED' ? styles.archivedRow : undefined })}
            empty={
              anyFilter ? (
                <EmptyState
                  icon="search"
                  title={t('empty.noMatchTitle')}
                  body={t('empty.noMatchBody')}
                  action={
                    <Button variant="secondary" onClick={clearFilters}>
                      {t('filter.clear')}
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon="document"
                  title={t('empty.noneTitle')}
                  body={canUpload ? t('empty.noneBody') : t('empty.noneBodyReadOnly')}
                  action={
                    canUpload ? (
                      <Button variant="primary" icon="upload" onClick={() => setUploadOpen(true)}>
                        {t('library.upload')}
                      </Button>
                    ) : null
                  }
                />
              )
            }
          />
        </div>
      )}
      <Pagination
        page={page}
        pageCount={pageCount}
        onPageChange={(p) => setPageState({ key: filterKey, page: p })}
        summary={tc('pagination.range', {
          from: (page - 1) * PAGE_SIZE + 1,
          to: Math.min(page * PAGE_SIZE, rows.length),
          total: rows.length,
        })}
      />

      <UploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        target={{ kind: 'document' }}
        onUploaded={({ documentId, versionId, title }) => {
          setUploadOpen(false);
          toast.success(t('upload.success', { title }));
          void navigate(`/cms/d/${documentId}?v=${versionId}`);
        }}
      />
    </>
  );
}
