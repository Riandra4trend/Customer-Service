import { useSearchParams } from 'react-router';
import type { VerticalFilter } from '../../lib/api/types';
import { useLabels, useT } from '../../lib/i18n';
import { Button, EmptyState, ErrorState, LinkButton, PageHeader, SegmentedControl, Skeleton } from '../../ui';
import { useClaims } from '../orders/api';
import { parseVerticalFilter, VERTICAL_FILTERS } from '../orders/orderLogic';
import { ClaimCard } from './ClaimCard';
import { matchesStatusFilter, sortClaims, type ClaimStatusFilter } from './claimLogic';
import styles from './ClaimsPage.module.css';
import { claimsMessages } from './i18n';

const STATUS_FILTERS: readonly ClaimStatusFilter[] = ['all', 'open', 'refunded', 'rejected', 'closed'];

function parseStatus(value: string | null): ClaimStatusFilter {
  return (STATUS_FILTERS as readonly string[]).includes(value ?? '') ? (value as ClaimStatusFilter) : 'all';
}

/**
 * "Komplain Saya" (Tokopedia "Komplain" / Shopee "Pengembalian"): every claim with its progress, amount, method,
 * items and case reference. Filters in the URL: ?v=FOOD&status=open&order=ORD-10002. Polls every 20 s.
 */
export function ClaimsPage() {
  const t = useT(claimsMessages);
  const labels = useLabels();
  const [params, setParams] = useSearchParams();
  const vertical = parseVerticalFilter(params.get('v'));
  const status = parseStatus(params.get('status'));
  const orderId = params.get('order')?.toUpperCase() ?? null;
  const claims = useClaims({ poll: true });

  const set = (key: string, value: string | null, empty = 'all') => {
    const next = new URLSearchParams(params);
    if (value && value !== empty) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const all = claims.data?.claims ?? [];
  const shown = sortClaims(
    all.filter(
      (c) =>
        (vertical === 'all' || (c.vertical ?? 'MARKET') === vertical) &&
        matchesStatusFilter(c, status) &&
        (!orderId || c.order_id.toUpperCase() === orderId),
    ),
  );

  return (
    <div className={styles.page}>
      <PageHeader title={t('page.title')} description={t('page.description')} />
      <div className={styles.filters}>
        <SegmentedControl<VerticalFilter>
          legend={t('filter.vertical')}
          hideLegend
          value={vertical}
          onChange={(v) => set('v', v)}
          options={VERTICAL_FILTERS.map((v) => ({ value: v, label: v === 'all' ? t('filter.all') : labels.vertical(v) }))}
        />
        <div className={styles.chips} role="group" aria-label={t('filter.status')}>
          {STATUS_FILTERS.map((s) => (
            <button key={s} type="button" className={styles.chip} aria-pressed={status === s} onClick={() => set('status', s)}>
              {t(`filter.${s}`)}
            </button>
          ))}
        </div>
      </div>
      {orderId ? (
        <p className={styles.orderFilter}>
          <span>{t('filter.order', { id: orderId })}</span>
          <Button variant="ghost" size="sm" icon="close" onClick={() => set('order', null)}>
            {t('filter.clearOrder')}
          </Button>
        </p>
      ) : null}

      {claims.isPending ? (
        <div className={styles.list} aria-busy="true">
          {[0, 1].map((i) => (
            <div key={i} className={styles.skeleton}>
              <Skeleton width="40%" height={16} />
              <Skeleton height={32} />
              <Skeleton width="60%" height={14} />
            </div>
          ))}
        </div>
      ) : claims.isError ? (
        <ErrorState error={claims.error} onRetry={() => void claims.refetch()} retrying={claims.isFetching} />
      ) : shown.length === 0 ? (
        all.length === 0 ? (
          <EmptyState icon="receipt" title={t('empty.title')} body={t('empty.body')} action={<LinkButton to="/orders">{t('empty.toOrders')}</LinkButton>} />
        ) : (
          <EmptyState icon="filter" title={t('empty.filtered.title')} body={t('empty.filtered.body')} />
        )
      ) : (
        <ul className={styles.list} aria-label={t('list.label')}>
          {shown.map((claim) => (
            <li key={claim.claim_id}>
              <ClaimCard claim={claim} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
