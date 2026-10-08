import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import { isApiError } from '../../../lib/api';
import type { ProductSort, StoreDetail } from '../../../lib/api/types';
import { PRODUCT_SORTS } from '../../../lib/api/types';
import { useDocumentTitle } from '../../../lib/documentTitle';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useLang } from '../../../lib/i18n';
import { EmptyState, ErrorState, LinkButton, LoadMoreButton, Skeleton } from '../../../ui';
import { useProductList, useStoreDetail } from '../api';
import { parseProductSort } from '../logic';
import { ChipRow, formatCompact, ProductGrid, ProductGridItems, ProductGridSkeleton, Rating, SectionHead, SortSelect, StoreAvatar, useCommerceT, useInfiniteSentinel } from '../parts';
import { SearchBox } from '../SearchBox';
import { VoucherStrip } from '../vouchers';
import styles from './shop.module.css';

/**
 * Toko page (Shopee / Tokopedia shop): header with badge, rating, followers, city and description, the store's own
 * vouchers, then its products with shelf chips ("Etalase"), search within the store and sort.
 */
export function StorePage() {
  const t = useCommerceT();
  const { merchantId } = useParams();
  const detail = useStoreDetail(merchantId);
  const store = detail.data;
  useDocumentTitle(store?.name ?? t('store.title'));
  if (detail.isPending) {
    return (
      <div className={styles.page} aria-busy="true">
        <h1 className="visually-hidden">{t('store.title')}</h1>
        <Skeleton height={148} radius="lg" />
        <ProductGridSkeleton count={10} />
      </div>
    );
  }
  if (detail.isError || !store) {
    const notFound = isApiError(detail.error) && detail.error.status === 404;
    return (
      <div className={styles.page}>
        {notFound ? (
          <EmptyState headingLevel={1} icon="search" title={t('store.notFound.title')} body={t('store.notFound.body')} action={<LinkButton to="/shop">{t('store.backToShop')}</LinkButton>} />
        ) : (
          <>
            <h1 className="visually-hidden">{t('store.title')}</h1>
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          </>
        )}
      </div>
    );
  }
  if (store.vertical === 'FOOD') return <Navigate to={`/food/restaurant/${encodeURIComponent(store.id)}`} replace />;
  return <StoreView store={store} />;
}

function StoreView({ store }: { store: StoreDetail }) {
  const t = useCommerceT();
  const { lang } = useLang();
  const labels = useLabels();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const sort = parseProductSort(params.get('sort'));
  const shelf = params.get('shelf') ?? '';
  const list = useProductList({ merchantId: store.id, q, sort, limit: 30 });
  const loaded = list.data?.pages.flatMap((p) => p.products) ?? [];
  const products = shelf ? loaded.filter((p) => p.section === shelf) : loaded;
  const sentinel = useInfiniteSentinel(!!list.hasNextPage && !list.isFetchingNextPage, () => void list.fetchNextPage());
  const shelves = store.sections.filter((s) => s.products.length > 0).map((s) => s.name);

  const update = (patch: Partial<{ q: string; sort: ProductSort; shelf: string }>) => {
    const next = new URLSearchParams(params);
    const set = (key: string, value: string | undefined, empty = '') => (value && value !== empty ? next.set(key, value) : next.delete(key));
    if (patch.q !== undefined) set('q', patch.q.trim());
    if (patch.sort !== undefined) set('sort', patch.sort, 'popular');
    if (patch.shelf !== undefined) set('shelf', patch.shelf);
    setParams(next, { replace: true });
  };

  return (
    <div className={styles.page}>
      <nav aria-label={t('store.back')}>
        <Link to="/shop" className={styles.crumb}>
          <CustomerIcon name="chevron-left" size={16} />
          {t('store.back')}
        </Link>
      </nav>
      <header className={styles.storeHero}>
        <StoreAvatar name={store.name} size="lg" />
        <div className={styles.storeHeroText}>
          <h1 className={styles.storeHeroName}>{store.name}</h1>
          <p className={styles.storeHeroMeta}>
            {store.badge ? <span className={store.badge === 'OFFICIAL' ? styles.badgeOfficial : styles.badgeStar}>{labels.merchantBadge(store.badge)}</span> : null}
            {store.city ? (
              <span className={styles.metaItem}>
                <CustomerIcon name="pin" size={15} />
                {store.city}
              </span>
            ) : null}
          </p>
          <dl className={styles.storeStats}>
            <div>
              <dt>{t('product.ratingSummary')}</dt>
              <dd>
                <Rating rating={store.rating} count={store.rating_count} size="md" />
              </dd>
            </div>
            {typeof store.followers === 'number' ? (
              <div>
                <dt>{t('store.followersLabel')}</dt>
                <dd>{formatCompact(store.followers, lang)}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t('store.productsLabel')}</dt>
              <dd>{store.product_count}</dd>
            </div>
            {typeof store.delivery_fee_estimate === 'number' ? (
              <div>
                <dt>{t('store.shippingLabel')}</dt>
                <dd>{t('store.shippingFrom', { amount: formatRupiah(store.delivery_fee_estimate) })}</dd>
              </div>
            ) : null}
          </dl>
          {store.description ? <p className={styles.storeDesc}>{store.description}</p> : null}
          {store.open_hours ? (
            <p className={styles.storeHours}>
              <CustomerIcon name="clock" size={14} />
              {t('store.hours', { hours: store.open_hours })}
            </p>
          ) : null}
        </div>
      </header>

      {store.vouchers.length > 0 ? (
        <section className={styles.block} aria-labelledby="store-vouchers">
          <SectionHead id="store-vouchers" title={t('store.vouchers')} icon={<CustomerIcon name="tag" size={20} className={styles.headIcon} />} />
          <VoucherStrip vouchers={store.vouchers} label={t('store.vouchers')} storeVoucher />
        </section>
      ) : null}

      <section className={styles.block} aria-labelledby="store-products">
        <SectionHead
          id="store-products"
          title={shelf || t('store.allProducts')}
          action={<SortSelect label={t('sort.label')} value={sort} onChange={(value) => update({ sort: value })} options={PRODUCT_SORTS.map((s) => ({ value: s, label: t(`sort.${s}`) }))} />}
        />
        <SearchBox vertical="MARKET" value={q} onSubmit={(value) => update({ q: value })} suggest={false} label={t('store.search')} placeholder={t('store.searchPlaceholder', { store: store.name })} />
        {shelves.length > 1 ? (
          <ChipRow label={t('store.shelves')} value={shelf} onChange={(value) => update({ shelf: value })} options={[{ value: '', label: t('store.allProducts') }, ...shelves.map((s) => ({ value: s, label: s }))]} />
        ) : null}
        {list.isPending ? (
          <ProductGridSkeleton count={8} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : products.length === 0 ? (
          <EmptyState icon="search" title={t('store.empty')} compact />
        ) : (
          <>
            <ProductGrid busy={list.isFetching && !list.isFetchingNextPage} label={shelf || t('store.allProducts')}>
              <ProductGridItems products={products} showStore={false} />
            </ProductGrid>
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
