import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { OrderTab, VerticalFilter } from '../../lib/api/types';
import { ORDER_TABS } from '../../lib/api/types';
import { useLabels, useT } from '../../lib/i18n';
import { EmptyState, ErrorState, IconButton, LinkButton, LoadMoreButton, PageHeader, SegmentedControl, Skeleton, Spinner, TextField } from '../../ui';
import { useOrderList } from './api';
import { ordersMessages } from './i18n';
import { OrderCard } from './OrderCard';
import { parseTab, parseVerticalFilter, tabLabelKey, VERTICAL_FILTERS } from './orderLogic';
import styles from './OrdersPage.module.css';

const SEARCH_DEBOUNCE_MS = 300;

/**
 * "Pesanan Saya": vertical switch (Semua / Belanja / Makanan), status tabs with counts, search, cursor paging.
 * Filters live in the URL (?v=FOOD&tab=shipped&q=geprek) so Back and shared links keep them. Polls every 20 s.
 */
export function OrdersPage() {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const [params, setParams] = useSearchParams();
  const tab = parseTab(params.get('tab'));
  const vertical = parseVerticalFilter(params.get('v'));
  const q = params.get('q') ?? '';
  const [draft, setDraft] = useState(q);
  const [lastQ, setLastQ] = useState(q);
  if (q !== lastQ) {
    // The URL changed from outside (Back, a link): follow it (render-time sync).
    setLastQ(q);
    setDraft(q);
  }

  const update = (patch: { tab?: OrderTab; vertical?: VerticalFilter; q?: string }) => {
    const next = new URLSearchParams(params);
    const set = (key: string, value: string, empty: string) => (value && value !== empty ? next.set(key, value) : next.delete(key));
    if (patch.tab !== undefined) set('tab', patch.tab, 'all');
    if (patch.vertical !== undefined) set('v', patch.vertical, 'all');
    if (patch.q !== undefined) set('q', patch.q.trim(), '');
    setParams(next, { replace: patch.q !== undefined });
  };

  // Debounced search: the list follows the input after a short pause.
  const updateRef = useRef(update);
  useEffect(() => {
    updateRef.current = update;
  });
  useEffect(() => {
    if (draft.trim() === q.trim()) return undefined;
    const timer = setTimeout(() => updateRef.current({ q: draft }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, q]);

  const list = useOrderList({ tab, vertical, q });
  const pages = list.data?.pages ?? [];
  const orders = pages.flatMap((p) => p.orders);
  const counts = pages[0]?.counts;

  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = tabsRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [tab]);

  return (
    <div className={styles.page}>
      <PageHeader title={t('list.title')} description={t('list.description')} />
      <div className={styles.filters}>
        <SegmentedControl
          legend={t('vertical.legend')}
          hideLegend
          value={vertical}
          onChange={(v) => update({ vertical: v })}
          options={VERTICAL_FILTERS.map((v) => ({ value: v, label: v === 'all' ? t('vertical.all') : labels.vertical(v) }))}
          className={styles.vertical}
        />
        <TextField
          label={t('search.label')}
          hideLabel
          type="search"
          startIcon="search"
          placeholder={t('search.placeholder')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={80}
          fieldClassName={styles.search}
          endSlot={draft ? <IconButton size="sm" icon="close" label={t('search.clear')} onClick={() => setDraft('')} tooltip={false} /> : undefined}
        />
      </div>
      <div className={styles.tabs} role="group" aria-label={t('tabs.label')} ref={tabsRef}>
        {ORDER_TABS.map((id) => {
          const label = t(tabLabelKey(id, vertical));
          const count = counts?.[id];
          return (
            <button
              key={id}
              type="button"
              className={styles.tab}
              aria-pressed={tab === id}
              aria-label={typeof count === 'number' ? t('tab.count', { label, count }) : label}
              onClick={() => update({ tab: id })}
            >
              <span>{label}</span>
              {typeof count === 'number' && id !== 'all' ? (
                <span className={[styles.tabCount, count > 0 && (id === 'unpaid' || id === 'delivered') ? styles.tabCountHot : ''].join(' ')} aria-hidden="true">
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
        {list.isFetching && !list.isPending ? (
          <span className={styles.updating} role="status">
            <Spinner size={14} />
            <span className="visually-hidden">{t('list.updating')}</span>
          </span>
        ) : null}
      </div>

      {list.isPending ? (
        <div className={styles.list} aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className={styles.skeleton}>
              <Skeleton width="45%" height={16} />
              <div className={styles.skeletonRow}>
                <Skeleton width={56} height={56} radius="md" />
                <div className={styles.skeletonText}>
                  <Skeleton width="70%" height={14} />
                  <Skeleton width="35%" height={12} />
                </div>
              </div>
              <Skeleton width="30%" height={14} />
            </div>
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
      ) : orders.length === 0 ? (
        <EmptyOrders tab={tab} vertical={vertical} q={q} onShowAll={() => setParams(new URLSearchParams(), { replace: false })} />
      ) : (
        <>
          <ul className={styles.list} aria-label={t('list.label')}>
            {orders.map((order) => (
              <li key={order.order_id}>
                <OrderCard order={order} showVertical={vertical === 'all'} />
              </li>
            ))}
          </ul>
          {list.hasNextPage ? (
            <div className={styles.more}>
              <LoadMoreButton onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage} hasMore>
                {t('list.loadMore')}
              </LoadMoreButton>
            </div>
          ) : pages.length > 1 ? (
            <p className={styles.end}>{t('list.end')}</p>
          ) : null}
        </>
      )}
    </div>
  );
}

function EmptyOrders({ tab, vertical, q, onShowAll }: { tab: OrderTab; vertical: VerticalFilter; q: string; onShowAll: () => void }) {
  const t = useT(ordersMessages);
  if (q) {
    return (
      <EmptyState
        icon="search"
        title={t('empty.search.title')}
        body={t('empty.search.body', { q })}
        action={
          <button type="button" className={styles.linkButton} onClick={onShowAll}>
            {t('empty.showAll')}
          </button>
        }
      />
    );
  }
  if (tab !== 'all' || vertical !== 'all') {
    return (
      <EmptyState
        icon="bag"
        title={t('empty.tab.title')}
        body={t('empty.tab.body')}
        action={
          <button type="button" className={styles.linkButton} onClick={onShowAll}>
            {t('empty.showAll')}
          </button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon="bag"
      title={t('empty.all.title')}
      body={t('empty.all.body')}
      action={
        <div className={styles.emptyActions}>
          <LinkButton to="/shop" variant="primary">
            {t('empty.shop')}
          </LinkButton>
          <LinkButton to="/food" variant="secondary">
            {t('empty.food')}
          </LinkButton>
        </div>
      }
    />
  );
}
