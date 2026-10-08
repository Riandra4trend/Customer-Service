import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import { isApiError } from '../../../lib/api';
import type { ProductCard, StoreDetail } from '../../../lib/api/types';
import { linesSubtotal, useCart, type CartLine, type CartStore, type NewCartLine } from '../../../lib/cart';
import { useDocumentTitle } from '../../../lib/documentTitle';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useLang } from '../../../lib/i18n';
import { Button, ConfirmDialog, EmptyState, ErrorState, LinkButton, Skeleton, toast } from '../../../ui';
import { useStoreDetail } from '../api';
import { cartStoreOf, openAllDay } from '../logic';
import { CatalogTile, formatCompact, formatKm, Notice, Price, QuantityStepper, Rating, RestaurantTile, useCommerceT } from '../parts';
import { VoucherStrip } from '../vouchers';
import { OptionSheet, type SheetResult } from './OptionSheet';
import styles from './food.module.css';

interface PendingAdd {
  restaurant: CartStore;
  line: NewCartLine;
  current: CartStore;
}

/**
 * Restaurant menu (GoFood-like): header with cuisine, rating, distance, ETA and hours, sticky section tabs that follow
 * the scroll, menu items (sold-out ones greyed), the option sheet, the one-restaurant cart rule with a "replace
 * cart?" dialog, and a sticky cart bar to checkout. `?item=PRD-…` opens a dish's sheet (search, best sellers).
 */
export function RestaurantPage() {
  const t = useCommerceT();
  const { merchantId } = useParams();
  const [params, setParams] = useSearchParams();
  const detail = useStoreDetail(merchantId);
  const store = detail.data;
  useDocumentTitle(store?.name ?? t('restaurant.title'));

  if (detail.isPending) return <RestaurantSkeleton />;
  if (detail.isError || !store) {
    const notFound = isApiError(detail.error) && detail.error.status === 404;
    return (
      <div className={styles.page}>
        {notFound ? (
          <EmptyState
            headingLevel={1}
            icon="search"
            title={t('restaurant.notFound.title')}
            body={t('restaurant.notFound.body')}
            action={<LinkButton to="/food">{t('restaurant.backToFood')}</LinkButton>}
          />
        ) : (
          <>
            <h1 className="visually-hidden">{t('restaurant.title')}</h1>
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          </>
        )}
      </div>
    );
  }
  if (store.vertical !== 'FOOD') return <Navigate to={`/shop/store/${encodeURIComponent(store.id)}`} replace />;
  return <RestaurantView store={store} itemParam={params.get('item')} clearItemParam={() => {
    const next = new URLSearchParams(params);
    next.delete('item');
    setParams(next, { replace: true });
  }} />;
}

function RestaurantSkeleton() {
  const t = useCommerceT();
  return (
    <div className={styles.page} aria-busy="true">
      <h1 className="visually-hidden">{t('restaurant.title')}</h1>
      <div className={styles.hero}>
        <Skeleton width={96} height={96} radius="md" />
        <div className={styles.heroText}>
          <Skeleton height={24} width="50%" />
          <Skeleton height={14} width="35%" />
          <Skeleton height={14} width="60%" />
        </div>
      </div>
      <Skeleton height={40} radius="lg" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} height={112} radius="md" />
      ))}
    </div>
  );
}

function RestaurantView({ store, itemParam, clearItemParam }: { store: StoreDetail; itemParam: string | null; clearItemParam: () => void }) {
  const t = useCommerceT();
  const { lang } = useLang();
  const labels = useLabels();
  const cart = useCart();
  const [sheet, setSheet] = useState<string | null>(itemParam);
  const [lastParam, setLastParam] = useState(itemParam);
  const [pending, setPending] = useState<PendingAdd | null>(null);
  if (itemParam !== lastParam) {
    // A new ?item= while this menu is open (search suggestion): open that dish.
    setLastParam(itemParam);
    if (itemParam) setSheet(itemParam);
  }
  const restaurant = cartStoreOf(store);
  const sections = store.sections.filter((s) => s.products.length > 0);
  const closed = store.is_open === false;
  const ourLines = cart.state.food.restaurant?.id === store.id ? cart.state.food.lines : [];

  const add = (line: NewCartLine, name: string) => {
    const result = cart.addFood(restaurant, line);
    if (!result.ok) {
      setPending({ restaurant, line, current: result.current });
      return;
    }
    toast.success(t('food.added', { name }), { id: 'food-added' });
  };

  const quickAdd = (p: ProductCard) => {
    if (p.has_options) {
      setSheet(p.id);
      return;
    }
    add({ productId: p.id, name: p.name, unitPrice: p.price, quantity: 1, category: p.category }, p.name);
  };

  const onSheetSubmit = (r: SheetResult) => {
    setSheet(null);
    if (itemParam) clearItemParam();
    add(
      {
        productId: r.product.id,
        name: r.product.name,
        unitPrice: r.unitPrice,
        quantity: r.quantity,
        options: r.options,
        variant: r.variant,
        notes: r.notes,
        category: r.product.category,
        maxQuantity: r.product.max_quantity || null,
      },
      r.product.name,
    );
  };

  return (
    <div className={styles.page}>
      <nav className={styles.crumbs} aria-label={t('restaurant.back')}>
        <Link to="/food" className={styles.crumb}>
          <CustomerIcon name="chevron-left" size={16} />
          {t('restaurant.back')}
        </Link>
      </nav>
      <header className={styles.hero}>
        <span className={styles.heroTile}>
          <RestaurantTile store={store} />
        </span>
        <div className={styles.heroText}>
          <h1 className={styles.heroName}>{store.name}</h1>
          <p className={styles.heroSub}>
            {store.badge ? <span className={styles.favorite}>{labels.merchantBadge(store.badge)}</span> : null}
            {[store.cuisine, store.city].filter(Boolean).join(' · ')}
          </p>
          <p className={styles.heroMeta}>
            <Rating rating={store.rating} count={store.rating_count} size="md" />
            {typeof store.distance_km === 'number' ? (
              <span className={styles.metaItem}>
                <CustomerIcon name="pin" size={15} />
                {t('food.distance', { km: formatKm(store.distance_km, lang) })}
              </span>
            ) : null}
            {typeof store.eta_minutes_estimate === 'number' ? (
              <span className={styles.metaItem}>
                <CustomerIcon name="clock" size={15} />
                {t('food.eta', { minutes: store.eta_minutes_estimate })}
              </span>
            ) : null}
            {typeof store.delivery_fee_estimate === 'number' ? (
              <span className={styles.metaItem}>
                <CustomerIcon name="scooter" size={15} />
                {t('food.fee', { amount: formatRupiah(store.delivery_fee_estimate) })}
              </span>
            ) : null}
          </p>
          <p className={styles.heroHours}>
            <span className={closed ? styles.closedPill : styles.openPill}>{closed ? t('food.closed') : t('food.open')}</span>
            {store.open_hours ? (openAllDay(store.open_hours) ? t('restaurant.hours24') : t('restaurant.hours', { hours: store.open_hours })) : null}
            {store.prep_minutes ? <span className={styles.muted}>{t('restaurant.prep', { minutes: store.prep_minutes })}</span> : null}
          </p>
          {store.description ? <p className={styles.heroDesc}>{store.description}</p> : null}
        </div>
      </header>

      {closed ? <Notice tone="warning" title={t('restaurant.closedTitle')}>{t('restaurant.closedBody', { hours: store.open_hours ?? '' })}</Notice> : null}
      {store.vouchers.length > 0 ? <VoucherStrip vouchers={store.vouchers} label={t('restaurant.vouchers')} storeVoucher /> : null}

      <MenuSections
        sections={sections}
        lines={ourLines}
        onOpen={(p) => setSheet(p.id)}
        onQuickAdd={quickAdd}
        onSetQuantity={(line, q) => cart.setQuantity('FOOD', line.key, q)}
        compact={(n) => formatCompact(n, lang)}
      />

      <FoodCartBar merchantId={store.id} />

      <OptionSheet
        productId={sheet}
        onClose={() => {
          setSheet(null);
          if (itemParam) clearItemParam();
        }}
        onSubmit={onSheetSubmit}
      />
      <ConfirmDialog
        open={!!pending}
        onClose={() => setPending(null)}
        title={t('replace.title')}
        description={pending ? t('replace.body', { current: pending.current.name, next: pending.restaurant.name }) : undefined}
        confirmLabel={t('replace.confirm')}
        onConfirm={() => {
          if (!pending) return;
          cart.addFood(pending.restaurant, pending.line, { replace: true });
          toast.success(t('food.added', { name: pending.line.name }), { id: 'food-added' });
          setPending(null);
        }}
      />
    </div>
  );
}

function MenuSections({
  sections,
  lines,
  onOpen,
  onQuickAdd,
  onSetQuantity,
  compact,
}: {
  sections: StoreDetail['sections'];
  lines: readonly CartLine[];
  onOpen: (p: ProductCard) => void;
  onQuickAdd: (p: ProductCard) => void;
  onSetQuantity: (line: CartLine, quantity: number) => void;
  compact: (n: number) => string;
}) {
  const t = useCommerceT();
  const [active, setActive] = useState(0);
  const tabsRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);

  // Scrollspy: the last section whose top passed the bottom of the sticky tab bar is active; at the very end of
  // the page the last section wins (short final sections never reach the top).
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bar = tabsRef.current?.parentElement?.getBoundingClientRect();
      const line = (bar ? bar.bottom : 0) + 24;
      const els = sectionRefs.current.slice(0, sections.length);
      let current = 0;
      els.forEach((el, i) => {
        if (el && el.getBoundingClientRect().top <= line) current = i;
      });
      const doc = document.documentElement;
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= doc.scrollHeight - 8) current = Math.max(0, els.length - 1);
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [sections.length]);

  // Keep the active tab visible in the (horizontally scrolling) tab bar.
  useEffect(() => {
    const bar = tabsRef.current;
    const tab = bar?.querySelector<HTMLElement>(`[data-tab="${active}"]`);
    if (!bar || !tab) return;
    const left = tab.offsetLeft - bar.clientWidth / 2 + tab.clientWidth / 2;
    bar.scrollTo?.({ left: Math.max(0, left), behavior: 'smooth' });
  }, [active]);

  const jump = (index: number) => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    sectionRefs.current[index]?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  };

  return (
    <>
      <nav className={styles.tabsBar} aria-label={t('restaurant.sections')}>
        <div className={styles.tabs} ref={tabsRef}>
          {sections.map((s, i) => (
            <button key={s.name} type="button" data-tab={i} className={styles.tab} aria-current={active === i ? 'true' : undefined} onClick={() => jump(i)}>
              {s.name}
              <span className={styles.tabCount}>{s.products.length}</span>
            </button>
          ))}
        </div>
      </nav>
      {sections.map((section, i) => (
        <section
          key={section.name}
          ref={(el) => {
            sectionRefs.current[i] = el;
          }}
          data-index={i}
          className={styles.menuSection}
          aria-labelledby={`menu-${i}`}
        >
          <h2 id={`menu-${i}`} className={styles.menuTitle}>
            {section.name}
          </h2>
          <ul className={styles.menu}>
            {section.products.map((p) => (
              <MenuItem key={p.id} product={p} lines={lines.filter((l) => l.productId === p.id)} onOpen={onOpen} onQuickAdd={onQuickAdd} onSetQuantity={onSetQuantity} compact={compact} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function MenuItem({
  product,
  lines,
  onOpen,
  onQuickAdd,
  onSetQuantity,
  compact,
}: {
  product: ProductCard;
  lines: readonly CartLine[];
  onOpen: (p: ProductCard) => void;
  onQuickAdd: (p: ProductCard) => void;
  onSetQuantity: (line: CartLine, quantity: number) => void;
  compact: (n: number) => string;
}) {
  const t = useCommerceT();
  const inCart = lines.reduce((n, l) => n + l.quantity, 0);
  const simple = !product.has_options && lines.length === 1 && !lines[0]?.notes ? lines[0] : undefined;
  const off = !product.available;
  return (
    <li className={[styles.menuItem, off ? styles.menuItemOff : ''].join(' ')}>
      <div className={styles.menuText}>
        <h3 className={styles.menuName}>
          {off ? (
            product.name
          ) : (
            <button type="button" className={styles.menuOpen} onClick={() => onOpen(product)}>
              {product.name}
            </button>
          )}
        </h3>
        <span className={styles.menuMeta}>
          {product.tags.includes('terlaris') ? <span className={styles.bestTag}>{t('tag.terlaris')}</span> : null}
          {product.sold_count > 0 ? <span>{t('product.sold', { count: compact(product.sold_count) })}</span> : null}
          <Rating rating={product.rating} showCount={false} />
        </span>
        {product.has_options && !off ? <span className={styles.customize}>{t('restaurant.customize')}</span> : null}
        <Price price={product.price} original={product.original_price} discount={product.discount_percent} size="sm" />
      </div>
      <div className={styles.menuSide}>
        <span className={styles.menuTile}>
          <CatalogTile category={product.category} name={product.name} vertical="FOOD" />
          {off ? <span className={styles.soldOut}>{t('restaurant.soldOut')}</span> : null}
        </span>
        {off ? null : simple ? (
          <span className={styles.menuAction}>
            <QuantityStepper size="sm" value={simple.quantity} onChange={(q) => onSetQuantity(simple, q)} itemName={product.name} allowZero />
          </span>
        ) : (
          <span className={styles.menuAction}>
            <Button size="sm" variant="secondary" icon={<CustomerIcon name="plus" size={16} />} onClick={() => onQuickAdd(product)} aria-label={t('restaurant.addNamed', { name: product.name })}>
              {t('restaurant.add')}
            </Button>
          </span>
        )}
        {inCart > 0 && !simple ? <span className={styles.inCart}>{t('restaurant.inCart', { count: inCart })}</span> : null}
      </div>
    </li>
  );
}

/** Sticky bar (GoFood): items + total of the food cart, tap to check out. */
export function FoodCartBar({ merchantId }: { merchantId: string }) {
  const t = useCommerceT();
  const { state } = useCart();
  const food = state.food;
  if (food.lines.length === 0 || !food.restaurant) return null;
  const count = food.lines.reduce((n, l) => n + l.quantity, 0);
  const total = linesSubtotal(food.lines);
  const same = food.restaurant.id === merchantId;
  const summary = `${t('cartbar.items', { count })} · ${formatRupiah(total)}`;
  return (
    <div className={styles.cartBarWrap}>
      <Link to="/food/checkout" className={styles.cartBar} aria-label={`${t('cartbar.label')}: ${summary}, ${food.restaurant.name}. ${t('cartbar.checkout')}`}>
        <span className={styles.cartBarIcon} aria-hidden="true">
          <CustomerIcon name="cart" size={22} />
          <span className={styles.cartBarCount}>{count}</span>
        </span>
        <span className={styles.cartBarText} aria-hidden="true">
          <strong>{summary}</strong>
          <span>{same ? food.restaurant.name : t('cartbar.other', { restaurant: food.restaurant.name })}</span>
        </span>
        <span className={styles.cartBarCta} aria-hidden="true">
          {t('cartbar.checkout')}
          <CustomerIcon name="arrow-right" size={18} />
        </span>
      </Link>
    </div>
  );
}
