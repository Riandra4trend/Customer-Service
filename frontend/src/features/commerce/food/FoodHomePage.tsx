import { useSearchParams } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import type { StoreSort } from '../../../lib/api/types';
import { STORE_SORTS } from '../../../lib/api/types';
import { useLang } from '../../../lib/i18n';
import { EmptyState, ErrorState, LoadMoreButton, PageHeader, Skeleton } from '../../../ui';
import { useProfile } from '../../orders/api';
import { useCatalogHome, useStoreList } from '../api';
import { parseStoreSort } from '../logic';
import { ChipRow, HStrip, ProductCardSkeleton, ProductGridCard, RestaurantCard, RestaurantCardSkeleton, SectionHead, SortSelect, StripItem, useCommerceT, useInfiniteSentinel } from '../parts';
import { SearchBox } from '../SearchBox';
import { VoucherStrip } from '../vouchers';
import styles from './food.module.css';

/**
 * Makanan home (GoFood / GrabFood style): delivery address, search (restaurants and dishes), cuisine chips, food
 * promos, best-selling dishes, and the restaurant list (rating, distance, ETA, delivery fee, open / closed) with
 * sort and infinite loading. Filters live in the URL (?q=, ?cuisine=, ?sort=).
 */
export function FoodHomePage() {
  const t = useCommerceT();
  const { lang } = useLang();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const cuisine = params.get('cuisine') ?? '';
  const sort = parseStoreSort(params.get('sort'));
  const home = useCatalogHome('FOOD');
  const profile = useProfile();
  const list = useStoreList({ vertical: 'FOOD', q, category: cuisine, sort });
  const stores = list.data?.pages.flatMap((p) => p.stores) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  const browsing = !q && !cuisine;
  const sentinel = useInfiniteSentinel(!!list.hasNextPage && !list.isFetchingNextPage, () => void list.fetchNextPage());

  const update = (patch: { q?: string; cuisine?: string; sort?: StoreSort }) => {
    const next = new URLSearchParams(params);
    const set = (key: string, value: string | undefined, empty = '') => (value && value !== empty ? next.set(key, value) : next.delete(key));
    if (patch.q !== undefined) set('q', patch.q.trim());
    if (patch.cuisine !== undefined) set('cuisine', patch.cuisine);
    if (patch.sort !== undefined) set('sort', patch.sort, 'popular');
    setParams(next, { replace: false });
  };

  const cuisines = home.data?.categories ?? [];
  return (
    <div className={styles.page}>
      <PageHeader title={t('food.title')} description={t('food.description')} />
      <div className={styles.deliver}>
        <CustomerIcon name="pin" size={18} />
        <span className={styles.deliverLabel}>{t('food.deliverTo')}</span>
        {profile.isPending ? <Skeleton width={220} height={14} /> : <span className={styles.deliverAddress}>{profile.data?.default_address ?? ''}</span>}
      </div>
      <SearchBox vertical="FOOD" value={q} onSubmit={(value) => update({ q: value })} />
      {cuisines.length > 0 ? (
        <ChipRow
          label={t('food.cuisines')}
          value={cuisine}
          onChange={(value) => update({ cuisine: value })}
          options={[{ value: '', label: t('chips.all') }, ...cuisines.map((c) => ({ value: c.slug, label: lang === 'en' ? c.label_en : c.label }))]}
        />
      ) : home.isPending ? (
        <Skeleton height={36} radius="lg" />
      ) : null}

      {browsing && home.data && home.data.promos.length > 0 ? (
        <section className={styles.block} aria-labelledby="food-promos">
          <SectionHead id="food-promos" title={t('food.promos')} icon={<CustomerIcon name="tag" size={20} className={styles.headIcon} />} />
          <VoucherStrip vouchers={home.data.promos} label={t('food.promos')} />
        </section>
      ) : null}

      {browsing ? (
        <section className={styles.block} aria-labelledby="food-featured">
          <SectionHead id="food-featured" title={t('food.featured')} />
          {home.isPending ? (
            <HStrip label={t('food.featured')}>
              {[0, 1, 2, 3, 4].map((i) => (
                <StripItem key={i}>
                  <ProductCardSkeleton />
                </StripItem>
              ))}
            </HStrip>
          ) : home.data && home.data.featured.length > 0 ? (
            <HStrip label={t('food.featured')}>
              {home.data.featured.map((p) => (
                <StripItem key={p.id}>
                  <ProductGridCard product={p} />
                </StripItem>
              ))}
            </HStrip>
          ) : null}
        </section>
      ) : null}

      <section className={styles.block} aria-labelledby="food-restaurants">
        <SectionHead
          id="food-restaurants"
          title={
            <>
              {t('food.restaurants')}
              {list.data ? <span className={styles.count}>{t('food.count', { count: total })}</span> : null}
            </>
          }
          action={
            <SortSelect
              label={t('sort.label')}
              value={sort}
              onChange={(value) => update({ sort: value })}
              options={STORE_SORTS.map((s) => ({ value: s, label: t(`storeSort.${s}`) }))}
            />
          }
        />
        {list.isPending ? (
          <ul className={styles.restaurants} aria-busy="true">
            {[0, 1, 2, 3].map((i) => (
              <li key={i}>
                <RestaurantCardSkeleton />
              </li>
            ))}
          </ul>
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : stores.length === 0 ? (
          <EmptyState icon="search" title={t('food.empty.title')} body={t('food.empty.body')} />
        ) : (
          <>
            <ul className={styles.restaurants} aria-busy={list.isFetching || undefined}>
              {stores.map((store) => (
                <li key={store.id}>
                  <RestaurantCard store={store} />
                </li>
              ))}
            </ul>
            <div ref={sentinel} />
            <LoadMoreButton hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              {t('list.loadMore')}
            </LoadMoreButton>
          </>
        )}
      </section>
    </div>
  );
}
