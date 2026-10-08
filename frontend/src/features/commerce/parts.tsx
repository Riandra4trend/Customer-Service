/**
 * Small building blocks shared by the commerce pages: tiles, rating, price, product / store / restaurant cards,
 * the quantity stepper, chip rows, horizontal strips and the infinite-scroll sentinel.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CustomerIcon } from '../../app/shell/customerIcons';
import type { MerchantBadge, ProductCard, StoreCard, Vertical } from '../../lib/api/types';
import { formatNumber, formatRupiah } from '../../lib/format';
import { useLang, useLabels, useT, type Lang } from '../../lib/i18n';
import { avatarTone, IconButton, initialsOf, Skeleton } from '../../ui';
import { itemTile } from '../orders/tileLook';
import { commerceMessages } from './i18n';
import { cuisineSlug, discountPercent, opensAt } from './logic';
import styles from './parts.module.css';

export function useCommerceT() {
  return useT(commerceMessages);
}

// ------------------------------------------------------------------------------------------ formatting

/** "8,9 rb" / "8.9K". */
export function formatCompact(n: number, lang: Lang): string {
  return formatNumber(n, lang, { notation: 'compact', maximumFractionDigits: 1 });
}

/** "4,8" / "4.8". */
export function formatRating(rating: number, lang: Lang): string {
  return formatNumber(rating, lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function formatKm(km: number, lang: Lang): string {
  return formatNumber(km, lang, { maximumFractionDigits: 1 });
}

// ------------------------------------------------------------------------------------------ tiles

const TONES = [styles.tone1, styles.tone2, styles.tone3, styles.tone4, styles.tone5];

export interface CatalogTileProps {
  category: string | null | undefined;
  name?: string;
  vertical?: Vertical | null;
  /** Shifts the tint (gallery views of the same product). */
  toneOffset?: number;
  className?: string;
}

/** Square product / dish visual that fills its box: the category emoji of ItemTile on a warm tint. Decorative. */
export function CatalogTile({ category, name, vertical, toneOffset = 0, className }: CatalogTileProps) {
  const look = itemTile(category, name, vertical);
  const tone = TONES[(look.tone - 1 + toneOffset) % 5];
  return (
    <span className={[styles.tile, tone, className ?? ''].join(' ')} aria-hidden="true">
      <span className={styles.tileEmoji}>{look.emoji}</span>
    </span>
  );
}

/** Restaurant visual: its first cuisine (or a keyword of its name). */
export function RestaurantTile({ store, className }: { store: Pick<StoreCard, 'cuisine' | 'name'>; className?: string }) {
  return <CatalogTile category={cuisineSlug(store)} name={store.name} vertical="FOOD" className={className} />;
}

/** Store avatar: initials on a deterministic tint (no logos). Decorative. */
export function StoreAvatar({ name, size = 'md', className }: { name: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const initials = initialsOf(name);
  const tone = TONES[avatarTone(name) - 1] ?? styles.tone1;
  return (
    <span className={[styles.storeAvatar, { sm: styles.avatarSm, md: styles.avatarMd, lg: styles.avatarLg }[size], tone, className ?? ''].join(' ')} aria-hidden="true">
      {initials}
    </span>
  );
}

// ------------------------------------------------------------------------------------------ rating / price

export function Rating({ rating, count, size = 'sm', showCount = true }: { rating: number; count?: number | null; size?: 'sm' | 'md'; showCount?: boolean }) {
  const t = useCommerceT();
  const { lang } = useLang();
  if (!rating) return null;
  const value = formatRating(rating, lang);
  const label = typeof count === 'number' ? t('rating.withCount', { rating: value, count: formatNumber(count, lang) }) : t('rating.label', { rating: value });
  return (
    <span className={[styles.rating, size === 'md' ? styles.ratingMd : ''].join(' ')}>
      <CustomerIcon name="star" size={size === 'md' ? 16 : 14} className={styles.star} />
      <span aria-hidden="true">{value}</span>
      {showCount && typeof count === 'number' ? <span className={styles.ratingCount} aria-hidden="true">({formatCompact(count, lang)})</span> : null}
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

export function Price({
  price,
  original,
  discount,
  size = 'md',
  className,
  showDiscount = true,
}: {
  price: number;
  original?: number | null;
  discount?: number | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Grid cards show the discount on the tile instead. */
  showDiscount?: boolean;
}) {
  const t = useCommerceT();
  const percent = showDiscount ? discountPercent(price, original, discount) : null;
  return (
    <span className={[styles.priceBlock, { sm: styles.priceSm, md: styles.priceMd, lg: styles.priceLg }[size], className ?? ''].join(' ')}>
      <span className={styles.price}>{formatRupiah(price)}</span>
      {original && original > price ? (
        <span className={styles.priceOld}>
          <span className="visually-hidden">{t('price.original', { price: '' })}</span>
          <s>{formatRupiah(original)}</s>
        </span>
      ) : null}
      {percent ? (
        <span className={styles.discount}>
          <span aria-hidden="true">-{percent}%</span>
          <span className="visually-hidden">{t('price.discount', { percent })}</span>
        </span>
      ) : null}
    </span>
  );
}

/** Short store badge for dense cards (Official / Star / Favorit). */
export function MiniBadge({ badge }: { badge: MerchantBadge | null | undefined }) {
  const t = useCommerceT();
  const labels = useLabels();
  if (!badge) return null;
  return (
    <span className={[styles.miniBadge, badge === 'OFFICIAL' ? styles.miniOfficial : styles.miniStar].join(' ')} title={labels.merchantBadge(badge)}>
      <span aria-hidden="true">{t(`badge.short.${badge}`)}</span>
      <span className="visually-hidden">{labels.merchantBadge(badge)}</span>
    </span>
  );
}

// ------------------------------------------------------------------------------------------ cards

export function productPath(product: Pick<ProductCard, 'id' | 'vertical' | 'merchant_id'>): string {
  return product.vertical === 'FOOD'
    ? `/food/restaurant/${encodeURIComponent(product.merchant_id)}?item=${encodeURIComponent(product.id)}`
    : `/shop/product/${encodeURIComponent(product.id)}`;
}

export function storePath(store: Pick<StoreCard, 'id' | 'vertical'>): string {
  return store.vertical === 'FOOD' ? `/food/restaurant/${encodeURIComponent(store.id)}` : `/shop/store/${encodeURIComponent(store.id)}`;
}

/** Shopee-style grid card: tile, name (2 lines), price + strike-through + discount, rating, sold, store badge + city. */
export function ProductGridCard({ product, headingLevel = 3, showStore = true }: { product: ProductCard; headingLevel?: 2 | 3 | 4; showStore?: boolean }) {
  const t = useCommerceT();
  const { lang } = useLang();
  const Heading = `h${headingLevel}` as 'h3';
  const percent = discountPercent(product.price, product.original_price, product.discount_percent);
  const tag = product.tags.find((x) => x === 'terlaris' || x === 'baru' || x === 'original');
  return (
    <article className={[styles.card, product.available ? '' : styles.cardOff].join(' ')}>
      <div className={styles.cardMedia}>
        <CatalogTile category={product.category} name={product.name} vertical={product.vertical} />
        {percent ? (
          <span className={styles.cardDiscount}>
            <span aria-hidden="true">-{percent}%</span>
            <span className="visually-hidden">{t('price.discount', { percent })}</span>
          </span>
        ) : null}
        {!product.available ? <span className={styles.cardSoldOut}>{t('product.soldOut')}</span> : null}
      </div>
      <div className={styles.cardBody}>
        <Heading className={styles.cardName}>
          <Link to={productPath(product)} className={styles.stretch}>
            {tag ? <span className={styles.cardTag}>{t(`tag.${tag}` as 'tag.terlaris')}</span> : null}
            {product.name}
          </Link>
        </Heading>
        <Price price={product.price} original={product.original_price} discount={product.discount_percent} size="sm" className={styles.cardPrice} showDiscount={false} />
        <span className={styles.cardMeta}>
          <Rating rating={product.rating} showCount={false} />
          {product.sold_count > 0 ? <span className={styles.cardSold}>{t('product.sold', { count: formatCompact(product.sold_count, lang) })}</span> : null}
        </span>
        {showStore ? (
          <span className={styles.cardStore}>
            <MiniBadge badge={product.store_badge} />
            <span className={styles.cardCity}>{product.vertical === 'FOOD' ? product.store_name : (product.store_city ?? product.store_name)}</span>
          </span>
        ) : null}
      </div>
    </article>
  );
}

export function ProductCardSkeleton() {
  return (
    <div className={styles.card} aria-hidden="true">
      <Skeleton height="auto" className={styles.skeletonMedia} radius="md" />
      <div className={styles.cardBody}>
        <Skeleton height={14} />
        <Skeleton height={14} width="70%" />
        <Skeleton height={18} width="55%" />
        <Skeleton height={12} width="40%" />
      </div>
    </div>
  );
}

/** Grid of product cards (2 columns on phones, up to 6 on wide screens). */
export function ProductGrid({ children, busy, label }: { children: ReactNode; busy?: boolean; label?: string }) {
  return (
    <ul className={styles.grid} aria-busy={busy || undefined} aria-label={label}>
      {children}
    </ul>
  );
}

export function ProductGridItems({ products, headingLevel, showStore }: { products: readonly ProductCard[]; headingLevel?: 2 | 3 | 4; showStore?: boolean }) {
  return (
    <>
      {products.map((p) => (
        <li key={p.id} className={styles.gridItem}>
          <ProductGridCard product={p} headingLevel={headingLevel} showStore={showStore} />
        </li>
      ))}
    </>
  );
}

export function ProductGridSkeleton({ count = 10 }: { count?: number }) {
  return (
    <ul className={styles.grid} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className={styles.gridItem}>
          <ProductCardSkeleton />
        </li>
      ))}
    </ul>
  );
}

/** Store card for rows: avatar, name + badge, city, rating, products / followers. */
export function StoreRowCard({ store }: { store: StoreCard }) {
  const t = useCommerceT();
  const { lang } = useLang();
  return (
    <article className={styles.storeCard}>
      <StoreAvatar name={store.name} />
      <div className={styles.storeText}>
        <h3 className={styles.storeName}>
          <Link to={storePath(store)} className={styles.stretch}>
            {store.name}
          </Link>
        </h3>
        <span className={styles.storeMeta}>
          <MiniBadge badge={store.badge} />
          {store.city ? (
            <span className={styles.inline}>
              <CustomerIcon name="pin" size={13} />
              {store.city}
            </span>
          ) : null}
        </span>
        <span className={styles.storeMeta}>
          <Rating rating={store.rating} count={store.rating_count} />
          <span>{t('store.products', { count: store.product_count })}</span>
        </span>
        {typeof store.followers === 'number' ? <span className={styles.muted}>{t('store.followers', { count: formatCompact(store.followers, lang) })}</span> : null}
      </div>
    </article>
  );
}

/** GoFood-style restaurant card: tile, name + badge, cuisine, rating, distance, ETA, delivery fee, open state. */
export function RestaurantCard({ store, headingLevel = 3 }: { store: StoreCard; headingLevel?: 2 | 3 }) {
  const t = useCommerceT();
  const { lang } = useLang();
  const labels = useLabels();
  const Heading = `h${headingLevel}` as 'h3';
  const closed = store.is_open === false;
  const opens = opensAt(store.open_hours);
  return (
    <article className={[styles.restaurant, closed ? styles.restaurantClosed : ''].join(' ')}>
      <div className={styles.restaurantMedia}>
        <RestaurantTile store={store} />
        {closed ? <span className={styles.closedTag}>{t('food.closed')}</span> : null}
      </div>
      <div className={styles.restaurantText}>
        <Heading className={styles.restaurantName}>
          <Link to={storePath(store)} className={styles.stretch}>
            {store.name}
          </Link>
        </Heading>
        {store.badge ? <span className={styles.favorite}>{labels.merchantBadge(store.badge)}</span> : null}
        {store.cuisine ? <span className={styles.muted}>{store.cuisine}</span> : null}
        <span className={styles.restaurantMeta}>
          <Rating rating={store.rating} count={store.rating_count} />
          {typeof store.distance_km === 'number' ? <span>{t('food.distance', { km: formatKm(store.distance_km, lang) })}</span> : null}
          {typeof store.eta_minutes_estimate === 'number' ? (
            <span className={styles.inline}>
              <CustomerIcon name="clock" size={13} />
              {t('food.eta', { minutes: store.eta_minutes_estimate })}
            </span>
          ) : null}
        </span>
        <span className={styles.restaurantMeta}>
          {typeof store.delivery_fee_estimate === 'number' ? (
            <span className={styles.inline}>
              <CustomerIcon name="scooter" size={14} />
              {t('food.fee', { amount: formatRupiah(store.delivery_fee_estimate) })}
            </span>
          ) : null}
          {closed ? <span className={styles.closedText}>{opens ? `${t('food.closed')} · ${t('food.opensAt', { time: opens })}` : t('food.closed')}</span> : null}
        </span>
      </div>
    </article>
  );
}

export function RestaurantCardSkeleton() {
  return (
    <div className={styles.restaurant} aria-hidden="true">
      <Skeleton width={88} height={88} radius="md" />
      <div className={styles.restaurantText}>
        <Skeleton height={16} width="60%" />
        <Skeleton height={12} width="40%" />
        <Skeleton height={12} width="75%" />
        <Skeleton height={12} width="50%" />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ controls

export function TrashIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={{ flexShrink: 0 }}>
      <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v6M14 11v6" />
    </svg>
  );
}

export interface QuantityStepperProps {
  value: number;
  onChange: (value: number) => void;
  max?: number | null;
  /** Item name for the button labels ("Tambah jumlah Mouse Wireless"). */
  itemName?: string;
  /** Minus at 1 asks to remove the line (onChange(0)); otherwise it stops at 1. */
  allowZero?: boolean;
  size?: 'sm' | 'md';
  disabled?: boolean;
}

/** − [n] + with a typed value, clamped to 1..max (stock / 99). */
export function QuantityStepper({ value, onChange, max, itemName, allowZero, size = 'md', disabled }: QuantityStepperProps) {
  const t = useCommerceT();
  const upper = Math.max(1, Math.min(99, max ?? 99));
  const [draft, setDraft] = useState(String(value));
  const [synced, setSynced] = useState(value);
  if (synced !== value) {
    setSynced(value);
    setDraft(String(value));
  }
  const suffix = itemName ? ` ${itemName}` : '';
  const commit = () => {
    const n = Number(draft.replace(/[^\d]/g, ''));
    if (!Number.isFinite(n) || n < 1) {
      setDraft(String(value));
      return;
    }
    const next = Math.min(upper, Math.floor(n));
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  const removing = allowZero && value <= 1;
  return (
    <div className={[styles.stepper, size === 'sm' ? styles.stepperSm : ''].join(' ')} role="group" aria-label={`${t('qty.label')}${suffix}`}>
      <button
        type="button"
        className={styles.stepBtn}
        onClick={() => onChange(value - 1)}
        disabled={disabled || (!allowZero && value <= 1)}
        aria-label={removing ? `${t('qty.remove')}${suffix}` : `${t('qty.decrease')}${suffix}`}
      >
        {removing ? <TrashIcon size={size === 'sm' ? 16 : 18} /> : <CustomerIcon name="minus" size={size === 'sm' ? 16 : 18} />}
      </button>
      <input
        className={styles.stepInput}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={draft}
        disabled={disabled}
        aria-label={`${t('qty.label')}${suffix}`}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 2))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      <button
        type="button"
        className={styles.stepBtn}
        onClick={() => onChange(value + 1)}
        disabled={disabled || value >= upper}
        aria-label={`${t('qty.increase')}${suffix}`}
      >
        <CustomerIcon name="plus" size={size === 'sm' ? 16 : 18} />
      </button>
    </div>
  );
}

export interface ChipOption {
  value: string;
  label: ReactNode;
  count?: number;
}

/** One scrollable row of toggle chips (category / cuisine / shelf). */
export function ChipRow({ label, options, value, onChange }: { label: string; options: readonly ChipOption[]; value: string; onChange: (value: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the chosen chip in view by scrolling the row only (scrollIntoView would also move the page).
  useEffect(() => {
    const row = ref.current;
    const chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row || !chip) return;
    const left = chip.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft || left + chip.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollTo?.({ left: Math.max(0, left - 16) });
  }, [value]);
  return (
    <div className={styles.chips} role="group" aria-label={label} ref={ref}>
      {options.map((o) => (
        <button key={o.value || 'all'} type="button" className={styles.chip} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Section title row with an optional link / control on the right. */
export function SectionHead({ id, title, icon, action, level = 2 }: { id: string; title: ReactNode; icon?: ReactNode; action?: ReactNode; level?: 2 | 3 }) {
  const Heading = `h${level}` as 'h2';
  return (
    <div className={styles.sectionHead}>
      <Heading id={id} className={styles.sectionTitle}>
        {icon}
        {title}
      </Heading>
      {action ? <div className={styles.sectionAction}>{action}</div> : null}
    </div>
  );
}

/** Horizontal strip (cards side by side) with scroll buttons for mouse users. */
export function HStrip({ children, label, itemWidth = 'md' }: { children: ReactNode; label: string; itemWidth?: 'sm' | 'md' | 'lg' }) {
  const t = useCommerceT();
  const ref = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [update]);
  const scroll = (dir: 1 | -1) => {
    const el = ref.current;
    el?.scrollBy?.({ left: dir * Math.max(240, el.clientWidth * 0.8), behavior: 'smooth' });
  };
  return (
    <div className={styles.stripWrap}>
      <ul ref={ref} className={[styles.strip, { sm: styles.stripSm, md: styles.stripMd, lg: styles.stripLg }[itemWidth]].join(' ')} aria-label={label} onScroll={update}>
        {children}
      </ul>
      {!edges.start ? (
        <IconButton className={[styles.stripBtn, styles.stripPrev].join(' ')} icon="chevron-left" label={t('scroll.prev')} onClick={() => scroll(-1)} tooltip={false} tabIndex={-1} />
      ) : null}
      {!edges.end ? (
        <IconButton className={[styles.stripBtn, styles.stripNext].join(' ')} icon="chevron-right" label={t('scroll.next')} onClick={() => scroll(1)} tooltip={false} tabIndex={-1} />
      ) : null}
    </div>
  );
}

export function StripItem({ children }: { children: ReactNode }) {
  return <li className={styles.stripItem}>{children}</li>;
}

/**
 * Infinite scroll: calls `onLoad` when the returned element comes near the viewport (400px ahead). The visible
 * "Muat lebih banyak" button stays as the keyboard / fallback path.
 */
export function useInfiniteSentinel(enabled: boolean, onLoad: () => void) {
  const onLoadRef = useRef(onLoad);
  useEffect(() => {
    onLoadRef.current = onLoad;
  });
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!node || !enabled || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onLoadRef.current();
    }, { rootMargin: '400px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, enabled]);
  return setNode;
}

/** Muted inline notice (info / warning) with an icon. */
export function Notice({ tone = 'info', title, children, action }: { tone?: 'info' | 'warning' | 'danger'; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={[styles.notice, { info: styles.noticeInfo, warning: styles.noticeWarning, danger: styles.noticeDanger }[tone]].join(' ')} role={tone === 'danger' ? 'alert' : undefined}>
      <CustomerIcon name={tone === 'info' ? 'info' : 'warning'} size={18} className={styles.noticeIcon} />
      <div className={styles.noticeText}>
        {title ? <p className={styles.noticeTitle}>{title}</p> : null}
        {children ? <div>{children}</div> : null}
        {action ? <div className={styles.noticeAction}>{action}</div> : null}
      </div>
    </div>
  );
}

/** Compact "Urutkan [select]" for list toolbars (native select: best on phones). */
export function SortSelect<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: readonly { value: V; label: string }[]; onChange: (value: V) => void }) {
  const id = useId();
  return (
    <span className={styles.sort}>
      <label htmlFor={id} className={styles.sortLabel}>
        {label}
      </label>
      <span className={styles.sortControl}>
        <select id={id} className={styles.sortSelect} value={value} onChange={(e) => onChange(e.target.value as V)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <CustomerIcon name="chevron-down" size={16} className={styles.sortIcon} />
      </span>
    </span>
  );
}
