import { useMemo, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useKnowledgeVersion } from '../../components/knowledge';
import { commonMessages, useT } from '../../lib/i18n';
import { Badge, Button, Checkbox, cx, EmptyState, ErrorState, LinkButton, PageHeader, Pagination, Skeleton, TextField } from '../../ui';
import { useChunks } from './api';
import { Notice, useCmsT } from './parts';
import styles from './ChunksPage.module.css';
import type { DocumentChunk } from './types';

const PAGE_SIZE = 20;
const CLAMP_CHARS = 420;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Wraps case-insensitive matches of `needle` in <mark>. */
function highlight(text: string, needle: string): ReactNode {
  const q = needle.trim();
  if (q.length < 2) return text;
  const parts = text.split(new RegExp(`(${escapeRegExp(q)})`, 'gi'));
  return parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className={styles.mark}>{part}</mark> : part));
}

function matches(c: DocumentChunk, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [c.text, c.heading ?? '', c.section_path ?? ''].some((s) => s.toLowerCase().includes(needle));
}

function ChunkCard({ chunk, versionId, filter }: { chunk: DocumentChunk; versionId: string; filter: string }) {
  const t = useCmsT();
  const [open, setOpen] = useState(false);
  const long = chunk.text.length > CLAMP_CHARS;
  const pages =
    chunk.page_start === null
      ? null
      : chunk.page_end !== null && chunk.page_end !== chunk.page_start
        ? t('chunks.pageRange', { from: chunk.page_start, to: chunk.page_end })
        : t('chunks.page', { from: chunk.page_start });
  const headingId = `chunk-${chunk.id}`;
  return (
    <li className={cx(styles.chunk, chunk.flagged && styles.flagged)} aria-labelledby={headingId}>
      <div className={styles.chunkHead}>
        <span className={styles.index}>#{chunk.index}</span>
        <h2 id={headingId} className={styles.heading}>
          {chunk.heading ?? <span className={styles.muted}>{t('chunks.noHeading')}</span>}
        </h2>
        {chunk.flagged ? (
          <Badge tone="attention" icon="shield">
            {t('chunks.flagged')}
          </Badge>
        ) : null}
      </div>
      <p className={styles.metaLine}>
        {chunk.section_path && chunk.section_path !== chunk.heading ? <span>{chunk.section_path}</span> : null}
        {pages ? <span>{pages}</span> : null}
        <span>{t('chunks.tokens', { count: chunk.token_count })}</span>
        <span className="visually-hidden">{t('chunks.index', { n: chunk.index })}</span>
      </p>
      {chunk.flagged ? <Notice tone="attention" icon="shield">{t('chunks.flaggedExplain')}</Notice> : null}
      <p className={cx(styles.text, long && !open && styles.clamped)}>{highlight(chunk.text, filter)}</p>
      <div className={styles.chunkActions}>
        {long ? (
          <Button variant="ghost" size="sm" iconEnd={open ? 'chevron-up' : 'chevron-down'} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? t('chunks.showLess') : t('chunks.showMore')}
          </Button>
        ) : null}
        <LinkButton variant="ghost" size="sm" icon="eye" to={`/knowledge/${versionId}#${encodeURIComponent(chunk.id)}`}>
          {t('chunks.openInReader')}
        </LinkButton>
      </div>
    </li>
  );
}

export function ChunksPage() {
  const t = useCmsT();
  const tc = useT(commonMessages);
  const { versionId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const view = useKnowledgeVersion(versionId);
  const chunks = useChunks(versionId);
  const filter = params.get('q') ?? '';
  const flaggedOnly = params.get('flagged') === '1';

  const setParam = (key: string, value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        next.delete('page');
        return next;
      },
      { replace: true },
    );

  const all = useMemo(() => chunks.data?.chunks ?? [], [chunks.data]);
  const flaggedCount = all.filter((c) => c.flagged).length;
  const shown = useMemo(() => all.filter((c) => (!flaggedOnly || c.flagged) && matches(c, filter)), [all, flaggedOnly, filter]);
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Number(params.get('page')) || 1));
  const pageItems = shown.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const title = view.data ? t('chunks.title', { label: view.data.version }) : t('chunks.titleFallback');
  const back = view.data
    ? { to: `/cms/d/${view.data.document_id}`, label: t('chunks.back', { title: view.data.title }) }
    : { to: '/cms', label: t('chunks.backFallback') };

  return (
    <>
      <PageHeader
        back={back}
        title={title}
        description={t('chunks.description')}
        actions={
          <LinkButton to={`/knowledge/${versionId}`} variant="secondary" icon="eye">
            {t('act.reader')}
          </LinkButton>
        }
      />

      <div className={styles.toolbar}>
        <TextField
          label={t('chunks.filter')}
          hideLabel
          type="search"
          startIcon="search"
          placeholder={t('chunks.filter')}
          value={filter}
          onChange={(e) => setParam('q', e.target.value)}
          fieldClassName={styles.filter}
        />
        <Checkbox
          label={t('chunks.flaggedOnly', { count: flaggedCount })}
          checked={flaggedOnly}
          onChange={(e) => setParam('flagged', e.target.checked ? '1' : '')}
          disabled={flaggedCount === 0 && !flaggedOnly}
        />
        <span className={styles.count} aria-live="polite">
          {chunks.data ? t('chunks.count', { shown: shown.length, total: chunks.data.total }) : null}
        </span>
      </div>

      {chunks.isPending ? (
        <div className={styles.list} aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={120} radius="md" />
          ))}
        </div>
      ) : chunks.isError ? (
        <ErrorState error={chunks.error} title={t('chunks.errorTitle')} onRetry={() => void chunks.refetch()} retrying={chunks.isFetching} />
      ) : all.length === 0 ? (
        <EmptyState icon="note" title={t('chunks.empty')} body={t('chunks.emptyBody')} />
      ) : shown.length === 0 ? (
        <EmptyState
          icon="search"
          title={t('chunks.noMatch')}
          body={t('chunks.noMatchBody')}
          action={
            <Button
              variant="secondary"
              onClick={() => setParams(new URLSearchParams(), { replace: true })}
            >
              {t('filter.clear')}
            </Button>
          }
        />
      ) : (
        <ol className={styles.list} aria-label={t('chunks.listLabel')}>
          {pageItems.map((c) => (
            <ChunkCard key={c.id} chunk={c} versionId={versionId} filter={filter} />
          ))}
        </ol>
      )}

      <Pagination
        page={page}
        pageCount={pageCount}
        onPageChange={(p) =>
          setParams(
            (prev) => {
              const next = new URLSearchParams(prev);
              next.set('page', String(p));
              return next;
            },
            { replace: true },
          )
        }
        summary={tc('pagination.range', {
          from: (page - 1) * PAGE_SIZE + 1,
          to: Math.min(page * PAGE_SIZE, shown.length),
          total: shown.length,
        })}
      />
    </>
  );
}
