import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import type { ProductSort } from '../../../lib/api/types';
import { PRODUCT_SORTS } from '../../../lib/api/types';
import { formatRupiah } from '../../../lib/format';
import { useLang } from '../../../lib/i18n';
import { Button, EmptyState, ErrorState, LoadMoreButton, PageHeader, Skeleton, Spinner } from '../../../ui';
import { useCatalogHome, useProductList, useStoreList } from '../api';
import { parseMinRating, parsePrice, parseProductSort } from '../logic';
import {
  ChipRow,
  HStrip,
  ProductCardSkeleton,
  ProductGrid,
  ProductGridCard,
  ProductGridItems,
  ProductGridSkeleton,
  SectionHead,
  SortSelect,
  StoreRowCard,
  StripItem,
  useCommerceT,
  useInfiniteSentinel,
} from '../parts';
import { SearchBox } from '../SearchBox';
import { VoucherStrip } from '../vouchers';
import { activeFilterCount, FilterDrawer, type ProductFilters } from './FilterDrawer';
import styles from './shop.module.css';

/**
 * Belanja home (Shopee / Tokopedia style): search with suggestions, category chips, voucher strip, best sellers,
 * featured stores and the product grid with sort, filters (price range, rating, in stock) and infinite loading.
 * Everything that changes the list lives in the URL (?q, ?category, ?sort, ?min, ?max, ?rating, ?available).
 */
export function ShopHomePage() {
  const t = useCommerceT();
  const { lang } = useLang();
  const [params, setParams] = useSearchParams();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const q = params.get('q') ?? '';
  const category = params.get('category') ?? '';
  const sort = parseProductSort(params.get('sort'));
  const filters: ProductFilters = {
    min: parsePrice(params.get('min')),
    max: parsePrice(params.get('max')),
    rating: parseMinRating(params.get('rating')),
    available: params.get('available') === '1',
  };
  const filterCount = activeFilterCount(filters);
  const browsing = !q && !category && filterCount === 0;

  const home = useCatalogHome('MARKET');
  const list = useProductList({
    vertical: 'MARKET',
    q,
    category,
    sort,
    minPrice: filters.min,
    maxPrice: filters.max,
    available: filters.available,
    // The rating filter is client-side (the API has none): fetch bigger pages so it fills the grid faster.
    limit: filters.rating ? 40 : 20,
  });
  const matchingStores = useStoreList({ vertical: 'MARKET', q, limit: 8 }, { enabled: !!q });
  const loaded = list.data?.pages.flatMap((p) => p.products) ?? [];
  const products = filters.rating ? loaded.filter((p) => p.rating >= (filters.rating ?? 0)) : loaded;
  const total = list.data?.pages[0]?.total ?? 0;
  const sentinel = useInfiniteSentinel(!!list.hasNextPage && !list.isFetchingNextPage && !list.isPlaceholderData, () => void list.fetchNextPage());

  const update = (patch: Partial<{ q: string; category: string; sort: ProductSort; filters: ProductFilters }>) => {
    const next = new URLSearchParams(params);
    const set = (key: string, value: string | null | undefined, empty = '') => (value && value !== empty ? next.set(key, value) : next.delete(key));
    if (patch.q !== undefined) set('q', patch.q.trim());
    if (patch.category !== undefined) set('category', patch.category);
    if (patch.sort !== undefined) set('sort', patch.sort, 'popular');
    if (patch.filters) {
      set('min', patch.filters.min === null ? null : String(patch.filters.min));
      set('max', patch.filters.max === null ? null : String(patch.filters.max));
      set('rating', patch.filters.rating ? String(patch.filters.rating) : null);
      set('available', patch.filters.available ? '1' : null);
    }
    setParams(next);
  };
  const clearAll = () => setParams(new URLSearchParams());

  const categories = home.data?.categories ?? [];
  const categoryLabel = categories.find((c) => c.slug === category);
  const catName = categoryLabel ? (lang === 'en' ? categoryLabel.label_en : categoryLabel.label) : category;

  // Removable chips for what narrows the list.
  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (q) chips.push({ key: 'q', label: t('filter.chip.q', { q }), clear: () => update({ q: '' }) });
  if (category) chips.push({ key: 'category', label: t('filter.chip.category', { label: catName }), clear: () => update({ category: '' }) });
  if (filters.min !== null || filters.max !== null) {
    const label =
      filters.min !== null && filters.max !== null
        ? t('filter.chip.range', { min: formatRupiah(filters.min), max: formatRupiah(filters.max) })
        : filters.min !== null
          ? t('filter.chip.min', { amount: formatRupiah(filters.min) })
          : t('filter.chip.max', { amount: formatRupiah(filters.max ?? 0) });
    chips.push({ key: 'price', label, clear: () => update({ filters: { ...filters, min: null, max: null } }) });
  }
  if (filters.rating) chips.push({ key: 'rating', label: t('filter.chip.rating', { value: String(filters.rating).replace('.', lang === 'id' ? ',' : '.') }), clear: () => update({ filters: { ...filters, rating: null } }) });
  if (filters.available) chips.push({ key: 'available', label: t('filter.chip.available'), clear: () => update({ filters: { ...filters, available: false } }) });

  const title = browsing ? t('shop.products') : q ? t('shop.resultsFor', { q }) : category && filterCount === 0 ? catName : t('shop.results');

  return (
    <div className={styles.page}>
      <PageHeader title={t('shop.title')} description={t('shop.description')} />
      <SearchBox vertical="MARKET" value={q} onSubmit={(value) => update({ q: value })} />
      {categories.length > 0 ? (
        <ChipRow
          label={t('shop.categories')}
          value={category}
          onChange={(value) => update({ category: value })}
          options={[{ value: '', label: t('chips.all') }, ...categories.map((c) => ({ value: c.slug, label: lang === 'en' ? c.label_en : c.label }))]}
        />
      ) : home.isPending ? (
        <Skeleton height={36} radius="lg" />
      ) : null}

      {browsing && home.data && home.data.promos.length > 0 ? (
        <section className={styles.block} aria-labelledby="shop-promos">
          <SectionHead id="shop-promos" title={t('shop.promos')} icon={<CustomerIcon name="tag" size={20} className={styles.headIcon} />} />
          <VoucherStrip vouchers={home.data.promos} label={t('shop.promos')} />
        </section>
      ) : null}

      {browsing ? (
        <section className={styles.block} aria-labelledby="shop-best">
          <SectionHead id="shop-best" title={t('shop.bestsellers')} />
          <HStrip label={t('shop.bestsellers')}>
            {home.isPending
              ? [0, 1, 2, 3, 4, 5].map((i) => (
                  <StripItem key={i}>
                    <ProductCardSkeleton />
                  </StripItem>
                ))
              : (home.data?.featured ?? []).map((p) => (
                  <StripItem key={p.id}>
                    <ProductGridCard product={p} />
                  </StripItem>
                ))}
          </HStrip>
        </section>
      ) : null}

      {browsing && home.data && home.data.stores.length > 0 ? (
        <section className={styles.block} aria-labelledby="shop-stores">
          <SectionHead id="shop-stores" title={t('shop.stores')} />
          <HStrip label={t('shop.stores')} itemWidth="lg">
            {home.data.stores.map((s) => (
              <StripItem key={s.id}>
                <StoreRowCard store={s} />
              </StripItem>
            ))}
          </HStrip>
        </section>
      ) : null}

      {q && matchingStores.data && (matchingStores.data.pages[0]?.stores.length ?? 0) > 0 ? (
        <section className={styles.block} aria-labelledby="shop-stores-found">
          <SectionHead id="shop-stores-found" title={t('shop.storesFound')} />
          <HStrip label={t('shop.storesFound')} itemWidth="lg">
            {(matchingStores.data.pages[0]?.stores ?? []).map((s) => (
              <StripItem key={s.id}>
                <StoreRowCard store={s} />
              </StripItem>
            ))}
          </HStrip>
        </section>
      ) : null}

      <section className={styles.block} aria-labelledby="shop-products">
        <SectionHead
          id="shop-products"
          title={
            <>
              {title}
              {list.data ? (
                <span className={styles.count}>{filters.rating ? t('shop.countLoaded', { count: products.length }) : t('shop.count', { count: total })}</span>
              ) : null}
              {list.isFetching && !list.isFetchingNextPage && !list.isPending ? (
                <span className={styles.updating} role="status">
                  <Spinner size={14} />
                  <span className="visually-hidden">{t('list.updating')}</span>
                </span>
              ) : null}
            </>
          }
        />
        <div className={styles.toolbar}>
          <SortSelect label={t('sort.label')} value={sort} onChange={(value) => update({ sort: value })} options={PRODUCT_SORTS.map((s) => ({ value: s, label: t(`sort.${s}`) }))} />
          <Button size="sm" variant={filterCount > 0 ? 'primary' : 'secondary'} icon="filter" onClick={() => setFiltersOpen(true)} className={styles.filterButton}>
            {filterCount > 0 ? t('filter.openCount', { count: filterCount }) : t('filter.open')}
          </Button>
        </div>
        {chips.length > 0 ? (
          <div className={styles.activeChips} role="group" aria-label={t('filter.active')}>
            {chips.map((c) => (
              <button key={c.key} type="button" className={styles.activeChip} onClick={c.clear} aria-label={t('filter.remove', { name: c.label })}>
                {c.label}
                <CustomerIcon name="close" size={14} />
              </button>
            ))}
            {chips.length > 1 ? (
              <Button size="sm" variant="ghost" onClick={clearAll}>
                {t('shop.empty.reset')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {filters.rating ? <p className={styles.note}>{t('filter.ratingNote')}</p> : null}

        {list.isPending ? (
          <ProductGridSkeleton count={10} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : products.length === 0 && !list.hasNextPage ? (
          <EmptyState
            icon="search"
            title={t('shop.empty.title')}
            body={t('shop.empty.body')}
            action={
              browsing ? undefined : (
                <Button variant="secondary" onClick={clearAll}>
                  {t('shop.empty.reset')}
                </Button>
              )
            }
          />
        ) : (
          <>
            <ProductGrid busy={list.isFetching && !list.isFetchingNextPage} label={title}>
              <ProductGridItems products={products} />
            </ProductGrid>
            {list.isFetchingNextPage ? <ProductGridSkeleton count={5} /> : null}
            <div ref={sentinel} />
            <LoadMoreButton hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              {t('list.loadMore')}
            </LoadMoreButton>
            {!list.hasNextPage && products.length > 10 ? <p className={styles.end}>{t('list.end')}</p> : null}
          </>
        )}
      </section>

      <FilterDrawer
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        value={filters}
        onApply={(f) => {
          setFiltersOpen(false);
          update({ filters: f });
        }}
      />
    </div>
  );
}
