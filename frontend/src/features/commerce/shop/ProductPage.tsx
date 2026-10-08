import { useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import { humanizeCode, useLang } from '../../../lib/i18n';
import { isApiError } from '../../../lib/api';
import type { ProductDetail } from '../../../lib/api/types';
import { cartLineKey, useCart } from '../../../lib/cart';
import { useDocumentTitle } from '../../../lib/documentTitle';
import { formatNumber, formatRupiah } from '../../../lib/format';
import { Button, EmptyState, ErrorState, LinkButton, Skeleton, toast } from '../../../ui';
import { StoreName } from '../../orders/OrderBits';
import { useCatalogHome, useProductDetail } from '../api';
import { cartStoreOf, optionsExtra, optionsPayload, toggleOption, validateOptions, variantSummary, type OptionSelection } from '../logic';
import { OptionPicker } from '../OptionPicker';
import {
  CatalogTile,
  formatCompact,
  formatRating,
  Notice,
  HStrip,
  Price,
  ProductGridCard,
  QuantityStepper,
  Rating,
  SectionHead,
  StoreAvatar,
  StripItem,
  useCommerceT,
} from '../parts';
import styles from './product.module.css';

const VIEWS = 4;

/**
 * Product page (Shopee / Tokopedia PDP): tile gallery, name, rating and sold count, price with strike-through and
 * discount, required variant pickers, quantity (stock), "Masukkan Keranjang" + "Beli Sekarang", store card,
 * description, rating summary and more from the store. Phones get a sticky action bar.
 */
export function ProductPage() {
  const t = useCommerceT();
  const { productId } = useParams();
  const detail = useProductDetail(productId);
  const product = detail.data;
  useDocumentTitle(product?.name ?? t('product.title'));
  if (detail.isPending) {
    return (
      <div className={styles.page} aria-busy="true">
        <h1 className="visually-hidden">{t('product.title')}</h1>
        <div className={styles.top}>
          <Skeleton height="auto" radius="lg" className={styles.gallerySkeleton} />
          <div className={styles.info}>
            <Skeleton height={28} width="80%" />
            <Skeleton height={16} width="40%" />
            <Skeleton height={64} radius="md" />
            <Skeleton height={40} width="60%" />
            <Skeleton height={44} />
          </div>
        </div>
      </div>
    );
  }
  if (detail.isError || !product) {
    const notFound = isApiError(detail.error) && detail.error.status === 404;
    return (
      <div className={styles.page}>
        <h1 className="visually-hidden">{t('product.title')}</h1>
        {notFound ? (
          <EmptyState icon="search" title={t('product.notFound.title')} body={t('product.notFound.body')} action={<LinkButton to="/shop">{t('store.backToShop')}</LinkButton>} />
        ) : (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        )}
      </div>
    );
  }
  if (product.vertical === 'FOOD') {
    return <Navigate to={`/food/restaurant/${encodeURIComponent(product.merchant_id)}?item=${encodeURIComponent(product.id)}`} replace />;
  }
  return <ProductView key={product.id} product={product} />;
}

function ProductView({ product }: { product: ProductDetail }) {
  const t = useCommerceT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const cart = useCart();
  const home = useCatalogHome('MARKET');
  const [view, setView] = useState(0);
  const [selection, setSelection] = useState<OptionSelection>({});
  const [quantity, setQuantity] = useState(1);
  const [showIssues, setShowIssues] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const groups = product.options;
  const issues = validateOptions(groups, selection);
  const unit = product.price + optionsExtra(groups, selection);
  const max = Math.max(0, product.max_quantity);
  const orderable = product.available && max > 0;
  const category = home.data?.categories.find((c) => c.slug === product.category);
  const categoryLabel = category ? (lang === 'en' ? category.label_en : category.label) : humanizeCode(product.category);

  const add = (): string | null => {
    if (!orderable) return null;
    if (issues.length > 0) {
      setShowIssues(true);
      const first = issues[0]?.group;
      const el = first ? pickerRef.current?.querySelector<HTMLElement>(`[data-option-group="${CSS.escape(first)}"]`) : null;
      el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      el?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
      toast.warning(t('product.fixOptions'), { id: 'pdp-options' });
      return null;
    }
    const options = optionsPayload(groups, selection);
    cart.addMarket(cartStoreOf(product.store), {
      productId: product.id,
      name: product.name,
      unitPrice: unit,
      quantity,
      options,
      variant: variantSummary(groups, selection),
      category: product.category,
      maxQuantity: max || null,
    });
    return cartLineKey(product.id, options);
  };

  const addToCart = () => {
    if (add()) {
      toast.success(t('product.added'), { id: 'pdp-added', description: product.name, action: { label: t('product.viewCart'), onClick: () => void navigate('/cart') } });
    }
  };
  const buyNow = () => {
    const key = add();
    if (!key) return;
    // Shopee-like: the checkout orders exactly this line and quantity; the rest of the cart stays for later.
    cart.setQuantity('MARKET', key, quantity);
    cart.selectOnly(key);
    void navigate('/checkout');
  };

  const actions = (
    <>
      <Button variant="secondary" size="lg" icon={<CustomerIcon name="cart" size={18} />} onClick={addToCart} disabled={!orderable}>
        {t('product.addToCart')}
      </Button>
      <Button variant="primary" size="lg" onClick={buyNow} disabled={!orderable}>
        {t('product.buyNow')}
      </Button>
    </>
  );

  return (
    <div className={styles.page}>
      <nav aria-label={t('product.breadcrumb')} className={styles.crumbs}>
        <ol>
          <li>
            <Link to="/shop">{t('shop.title')}</Link>
          </li>
          <li>
            <Link to={`/shop?category=${encodeURIComponent(product.category)}`}>{categoryLabel}</Link>
          </li>
          <li>
            <span aria-current="page">{product.name}</span>
          </li>
        </ol>
      </nav>

      <div className={styles.top}>
        <div className={styles.gallery}>
          <div className={styles.galleryMain}>
            <CatalogTile category={product.category} name={product.name} vertical="MARKET" toneOffset={view} />
            {product.discount_percent ? <span className={styles.galleryBadge}>-{product.discount_percent}%</span> : null}
          </div>
          <div className={styles.thumbs} role="group" aria-label={t('product.gallery')}>
            {Array.from({ length: VIEWS }, (_, i) => (
              <button key={i} type="button" className={styles.thumb} aria-pressed={view === i} aria-label={t('product.galleryPick', { n: i + 1, total: VIEWS })} onClick={() => setView(i)}>
                <CatalogTile category={product.category} name={product.name} vertical="MARKET" toneOffset={i} />
              </button>
            ))}
          </div>
        </div>

        <div className={styles.info}>
          {product.tags.length > 0 ? (
            <p className={styles.tags}>
              {product.tags.map((tag) => (
                <span key={tag} className={styles.tag}>
                  {['terlaris', 'promo', 'baru', 'original'].includes(tag) ? t(`tag.${tag}` as 'tag.promo') : tag}
                </span>
              ))}
            </p>
          ) : null}
          <h1 className={styles.name}>{product.name}</h1>
          <p className={styles.stats}>
            <Rating rating={product.rating} size="md" showCount={false} />
            <span className={styles.statSep} aria-hidden="true" />
            <span>{t('store.reviews', { count: formatCompact(product.rating_count, lang) })}</span>
            <span className={styles.statSep} aria-hidden="true" />
            <span>{t('product.sold', { count: formatCompact(product.sold_count, lang) })}</span>
          </p>
          <div className={styles.pricePanel}>
            <Price price={unit} original={product.original_price ? product.original_price + (unit - product.price) : null} discount={product.discount_percent} size="lg" />
          </div>
          <p className={styles.ship}>
            <CustomerIcon name="truck" size={18} />
            <span>
              {product.store.city ? t('product.shipping', { city: product.store.city }) : null}
              {typeof product.store.delivery_fee_estimate === 'number' ? ` · ${t('product.shippingFrom', { amount: formatRupiah(product.store.delivery_fee_estimate) })}` : null}
            </span>
          </p>
          {groups.length > 0 ? (
            <div ref={pickerRef}>
              <OptionPicker groups={groups} selection={selection} onToggle={(g, v) => setSelection((s) => toggleOption(groups, s, g, v))} issues={showIssues ? issues : []} look="chips" disabled={!orderable} />
            </div>
          ) : null}
          <div className={styles.qtyRow}>
            <span className={styles.qtyLabel}>{t('qty.label')}</span>
            <QuantityStepper value={quantity} onChange={(q) => setQuantity(Math.max(1, Math.min(max || 1, q)))} max={max || 1} itemName={product.name} disabled={!orderable} />
            {product.stock !== null ? <span className={styles.stock}>{orderable ? t('product.stock', { count: formatNumber(product.stock, lang) }) : t('product.soldOut')}</span> : null}
          </div>
          {!orderable ? <Notice tone="warning" title={t('product.soldOut')}>{t('product.unavailable')}</Notice> : null}
          <div className={styles.actions}>{actions}</div>
        </div>
      </div>

      <section className={styles.storeCard} aria-labelledby="pdp-store">
        <h2 id="pdp-store" className="visually-hidden">
          {t('product.store')}
        </h2>
        <StoreAvatar name={product.store.name} size="lg" />
        <div className={styles.storeText}>
          <StoreName name={product.store.name} badge={product.store.badge} vertical="MARKET" />
          <p className={styles.storeMeta}>
            {product.store.city ? (
              <span>
                <CustomerIcon name="pin" size={14} />
                {product.store.city}
              </span>
            ) : null}
            <Rating rating={product.store.rating} count={product.store.rating_count} />
            <span>{t('store.products', { count: product.store.product_count })}</span>
            {typeof product.store.followers === 'number' ? <span>{t('store.followers', { count: formatCompact(product.store.followers, lang) })}</span> : null}
          </p>
        </div>
        <LinkButton to={`/shop/store/${encodeURIComponent(product.store.id)}`} variant="secondary" icon={<CustomerIcon name="store" size={18} />}>
          {t('product.visitStore')}
        </LinkButton>
      </section>

      <div className={styles.details}>
        <section className={styles.panel} aria-labelledby="pdp-desc">
          <h2 id="pdp-desc" className={styles.panelTitle}>
            {t('product.description')}
          </h2>
          <p className={styles.desc}>{product.description || t('product.noDescription')}</p>
        </section>
        <section className={styles.panel} aria-labelledby="pdp-rating">
          <h2 id="pdp-rating" className={styles.panelTitle}>
            {t('product.ratingSummary')}
          </h2>
          {product.rating_count > 0 ? (
            <div className={styles.ratingBox}>
              <p className={styles.ratingBig}>
                <span className={styles.ratingNumber}>{formatRating(product.rating, lang)}</span>
                <span className={styles.ratingOf}>{t('product.outOf5')}</span>
              </p>
              <span className={styles.stars} aria-hidden="true">
                {[1, 2, 3, 4, 5].map((i) => (
                  <CustomerIcon key={i} name="star" size={20} className={i <= Math.round(product.rating) ? styles.starOn : styles.starOff} />
                ))}
              </span>
              <p className={styles.ratingNote}>
                <strong>{t('product.reviewsCount', { count: product.rating_count })}</strong>
              </p>
            </div>
          ) : (
            <p className={styles.desc}>{t('product.noReviews')}</p>
          )}
        </section>
      </div>

      {product.more_from_store.length > 0 ? (
        <section className={styles.more} aria-labelledby="pdp-more">
          <SectionHead
            id="pdp-more"
            title={t('product.more')}
            action={
              <Link to={`/shop/store/${encodeURIComponent(product.store.id)}`} className={styles.moreLink}>
                {t('section.seeAll')}
              </Link>
            }
          />
          <HStrip label={t('product.more')}>
            {product.more_from_store.map((p) => (
              <StripItem key={p.id}>
                <ProductGridCard product={p} showStore={false} />
              </StripItem>
            ))}
          </HStrip>
        </section>
      ) : null}

      <div className={styles.bar}>
        <Button variant="secondary" icon={<CustomerIcon name="cart" size={18} />} onClick={addToCart} disabled={!orderable} aria-label={t('product.addToCart')}>
          {t('product.addToCartShort')}
        </Button>
        <Button variant="primary" onClick={buyNow} disabled={!orderable}>
          {t('product.buyNow')}
        </Button>
      </div>
    </div>
  );
}
