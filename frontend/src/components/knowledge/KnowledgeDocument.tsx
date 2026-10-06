import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { apiFetch, isApiError } from '../../lib/api/client';
import type { KnowledgeVersionView } from '../../lib/api/types';
import { formatDate, parseApiDate, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { lifecycleTone } from '../../lib/status';
import { Badge, EmptyState, ErrorState, Icon, Skeleton } from '../../ui';
import { SafeMarkdown } from '../markdown/SafeMarkdown';
import styles from './KnowledgeDocument.module.css';
import { knowledgeMessages } from './i18n';

export const knowledgeKeys = {
  all: ['knowledge'] as const,
  version: (versionId: string) => ['knowledge', 'version', versionId] as const,
};

/** GET /api/knowledge/versions/{id}: any signed-in user (customers only see public, live versions). */
export function useKnowledgeVersion(versionId: string | null | undefined) {
  return useQuery({
    queryKey: knowledgeKeys.version(versionId ?? ''),
    queryFn: ({ signal }) => apiFetch<KnowledgeVersionView>(`/api/knowledge/versions/${encodeURIComponent(versionId ?? '')}`, { signal }),
    enabled: !!versionId,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

export interface KnowledgeDocumentProps {
  versionId: string;
  /** chunk_id to highlight and scroll to (from the citation / URL hash). */
  highlightChunkId?: string | null;
  /** Heading level of the document title (1 on the standalone page, 2 inside a drawer). */
  headingLevel?: 1 | 2;
  /** Hide the title (e.g. when a Drawer already shows it). */
  hideTitle?: boolean;
}

/** Renders a knowledge document version: facts, lifecycle notices and sections with the cited one highlighted. */
export function KnowledgeDocument({ versionId, highlightChunkId, headingLevel = 1, hideTitle }: KnowledgeDocumentProps) {
  const t = useT(knowledgeMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const query = useKnowledgeVersion(versionId);
  const now = useNow(60_000);
  const highlightRef = useRef<HTMLLIElement | null>(null);
  const doc = query.data;
  const citedExists = !!highlightChunkId && !!doc?.sections.some((s) => s.chunk_id === highlightChunkId);

  useEffect(() => {
    if (!doc || !citedExists) return;
    const el = highlightRef.current;
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  }, [doc, citedExists]);

  if (query.isPending) {
    return (
      <div className={styles.skeleton} aria-busy="true">
        <Skeleton height={32} width="60%" />
        <Skeleton height={18} width="40%" />
        <Skeleton lines={4} />
        <Skeleton lines={5} />
      </div>
    );
  }

  if (query.isError) {
    if (isApiError(query.error) && query.error.status === 404) {
      return <EmptyState icon="document" title={t('notFound.title')} body={t('notFound.body')} headingLevel={headingLevel === 1 ? 2 : 3} />;
    }
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  }

  if (!doc) return null;
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const SectionHeading = headingLevel === 1 ? 'h2' : 'h3';
  let notice: { tone: 'attention' | 'neutral'; text: string } | null = null;
  if (doc.lifecycle_status === 'SUPERSEDED') {
    const until = doc.effective_until ? parseApiDate(doc.effective_until).getTime() : null;
    notice =
      until && until > now
        ? { tone: 'attention', text: t('banner.supersededSoon', { date: formatDate(doc.effective_until ?? '', lang, 'long') }) }
        : { tone: 'attention', text: t('banner.supersededPast') };
  } else if (doc.lifecycle_status === 'DRAFT' || doc.lifecycle_status === 'APPROVED') {
    notice = { tone: 'neutral', text: t('banner.draft') };
  } else if (doc.lifecycle_status === 'IN_REVIEW') {
    notice = { tone: 'neutral', text: t('banner.inReview') };
  } else if (doc.lifecycle_status === 'ARCHIVED') {
    notice = { tone: 'neutral', text: t('banner.archived') };
  } else if (doc.lifecycle_status === 'REJECTED') {
    notice = { tone: 'neutral', text: t('banner.rejected') };
  }

  return (
    <article className={styles.doc}>
      <header className={styles.header}>
        {hideTitle ? null : <Heading className={styles.title}>{doc.title}</Heading>}
        <div className={styles.badges}>
          <Badge tone="neutral" icon="document">
            {labels.docType(doc.doc_type)}
          </Badge>
          <Badge tone="neutral">{t('doc.version', { version: doc.version })}</Badge>
          <Badge tone={lifecycleTone(doc.lifecycle_status)}>{labels.lifecycle(doc.lifecycle_status)}</Badge>
        </div>
        <dl className={styles.facts}>
          <div>
            <dt>{t('doc.effectiveFrom')}</dt>
            <dd>{doc.effective_from ? formatDate(doc.effective_from, lang, 'long') : '-'}</dd>
          </div>
          <div>
            <dt>{t('doc.effectiveUntil')}</dt>
            <dd>{doc.effective_until ? formatDate(doc.effective_until, lang, 'long') : t('doc.effectiveOpen')}</dd>
          </div>
          {doc.source_url ? (
            <div>
              <dt>{t('doc.source')}</dt>
              <dd>
                <a href={doc.source_url} target="_blank" rel="noopener noreferrer">
                  {doc.source_url.replace(/^https?:\/\//, '')}
                </a>
              </dd>
            </div>
          ) : null}
        </dl>
        {notice ? (
          <p className={[styles.notice, notice.tone === 'attention' ? styles.noticeAttention : styles.noticeNeutral].join(' ')}>
            <Icon name={notice.tone === 'attention' ? 'history' : 'info'} size={18} />
            <span>{notice.text}</span>
          </p>
        ) : null}
        {highlightChunkId && !citedExists && doc.sections.length > 0 ? (
          <p className={[styles.notice, styles.noticeNeutral].join(' ')}>
            <Icon name="info" size={18} />
            <span>{t('doc.citedMissing')}</span>
          </p>
        ) : null}
      </header>

      {doc.sections.length === 0 ? (
        <EmptyState icon="document" title={t('doc.empty')} compact headingLevel={headingLevel === 1 ? 2 : 3} />
      ) : (
        <section aria-label={t('doc.sections')}>
          <ol className={styles.sections}>
            {doc.sections.map((s) => {
              const cited = s.chunk_id === highlightChunkId;
              return (
                <li
                  key={s.chunk_id}
                  id={s.chunk_id}
                  ref={cited ? highlightRef : undefined}
                  tabIndex={cited ? -1 : undefined}
                  className={[styles.section, cited ? styles.cited : ''].join(' ')}
                  aria-label={cited ? t('doc.cited') : undefined}
                >
                  {s.heading || s.page !== null || cited ? (
                    <div className={styles.sectionHead}>
                      {s.heading ? <SectionHeading className={styles.sectionTitle}>{s.heading}</SectionHeading> : <span />}
                      <span className={styles.sectionMeta}>
                        {cited ? (
                          <span className={styles.citedLabel}>{t('doc.cited')}</span>
                        ) : null}
                        {s.page !== null ? <span>{t('doc.page', { page: String(s.page) })}</span> : null}
                      </span>
                    </div>
                  ) : null}
                  {s.section_path && s.section_path !== s.heading ? <p className={styles.path}>{s.section_path}</p> : null}
                  <SafeMarkdown>{s.text}</SafeMarkdown>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </article>
  );
}
