import type { ReactNode } from 'react';
import { commonMessages } from '../lib/i18n/common';
import { useT } from '../lib/i18n/I18nProvider';
import { Button } from './Button';
import styles from './DataTable.module.css';

export interface PaginationProps {
  /** 1-based */
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** Optional "1 to 20 of 134" line instead of "Page 1 of 7". */
  summary?: ReactNode;
}

/** Previous / next pager with a page summary (the backend lists use offset/limit or fixed caps). */
export function Pagination({ page, pageCount, onPageChange, summary }: PaginationProps) {
  const t = useT(commonMessages);
  if (pageCount <= 1) return null;
  return (
    <nav className={styles.pagination} aria-label={t('pagination.label')}>
      <span className={styles.pageInfo} aria-live="polite">
        {summary ?? t('pagination.page', { page, total: pageCount })}
      </span>
      <span className={styles.pageButtons}>
        <Button size="sm" icon="chevron-left" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          {t('action.previous')}
        </Button>
        <Button size="sm" iconEnd="chevron-right" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
          {t('action.next')}
        </Button>
      </span>
    </nav>
  );
}

export interface LoadMoreButtonProps {
  onClick: () => void;
  loading?: boolean;
  hasMore: boolean;
  children?: ReactNode;
}

/** "Load more" for cursor/offset lists (TanStack useInfiniteQuery). Renders nothing when done. */
export function LoadMoreButton({ onClick, loading, hasMore, children }: LoadMoreButtonProps) {
  const t = useT(commonMessages);
  if (!hasMore) return null;
  return (
    <div className={styles.loadMore}>
      <Button variant="secondary" onClick={onClick} loading={loading}>
        {children ?? t('action.loadMore')}
      </Button>
    </div>
  );
}
