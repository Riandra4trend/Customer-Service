import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import { linesSubtotal, useCart, type CartLine, type MarketCartGroup } from '../../../lib/cart';
import { formatRupiah } from '../../../lib/format';
import { useLabels } from '../../../lib/i18n';
import { Button, ConfirmDialog, EmptyState, Icon, IconButton, LinkButton, PageHeader, toast } from '../../../ui';
import { ItemTile } from '../../orders/ItemTile';
import { StoreName } from '../../orders/OrderBits';
import { cartSelection } from '../logic';
import { CatalogTile, QuantityStepper, TrashIcon, useCommerceT } from '../parts';
import styles from './cart.module.css';

/**
 * Checkbox with the "some selected" (indeterminate) state and a 44px hit area around a 20px box: a native input
 * stretched transparently over the drawn box (keyboard, screen readers and forms behave as usual).
 */
function TriCheckbox({ checked, indeterminate, onChange, label, id }: { checked: boolean; indeterminate?: boolean; onChange: (checked: boolean) => void; label: string; id?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <span className={styles.checkHit}>
      <input
        ref={ref}
        id={id}
        type="checkbox"
        className={styles.checkInput}
        checked={checked}
        aria-checked={indeterminate ? 'mixed' : checked}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={styles.checkBox} aria-hidden="true">
        <Icon name="check" size={14} className={styles.checkMark} />
        <span className={styles.checkDash} />
      </span>
    </span>
  );
}

/**
 * Keranjang (Shopee-like): the shopping cart grouped by store with select all / store / item, quantity and
 * remove (with undo), a sticky selected total and "Checkout (n)"; the food cart (one restaurant) shown apart
 * with its own checkout.
 */
export function CartPage() {
  const t = useCommerceT();
  const navigate = useNavigate();
  const cart = useCart();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const sel = cartSelection(cart.state.market);
  const food = cart.state.food;
  const hasMarket = cart.state.market.length > 0;
  const hasFood = food.lines.length > 0 && !!food.restaurant;

  const removeLine = (group: MarketCartGroup, line: CartLine) => {
    cart.remove('MARKET', line.key);
    toast.info(t('cart.removed', { name: line.name }), {
      id: `cart-removed-${line.key}`,
      action: {
        label: t('cart.undo'),
        onClick: () =>
          cart.addMarket(group.store, {
            productId: line.productId,
            name: line.name,
            unitPrice: line.unitPrice,
            quantity: line.quantity,
            options: line.options,
            variant: line.variant,
            category: line.category,
            maxQuantity: line.maxQuantity,
            selected: line.selected,
          }),
      },
    });
  };

  if (!hasMarket && !hasFood) {
    return (
      <div className={styles.page}>
        <PageHeader title={t('cart.title')} />
        <EmptyState
          icon="bag"
          title={t('cart.empty.title')}
          body={t('cart.empty.body')}
          action={
            <>
              <LinkButton to="/shop" variant="primary" icon={<CustomerIcon name="store" size={18} />}>
                {t('cart.empty.shop')}
              </LinkButton>
              <LinkButton to="/food" variant="secondary" icon={<CustomerIcon name="food" size={18} />}>
                {t('cart.empty.food')}
              </LinkButton>
            </>
          }
        />
      </div>
    );
  }

  const checkout = () => void navigate('/checkout');
  return (
    <div className={styles.page}>
      <PageHeader title={t('cart.title')} description={t('cart.description')} />
      <div className={styles.layout}>
        <div className={styles.main}>
          <section className={styles.market} aria-labelledby="cart-market">
            <div className={styles.marketHead}>
              <h2 id="cart-market" className={styles.blockTitle}>
                <CustomerIcon name="store" size={20} />
                {t('cart.marketTitle')}
                {hasMarket ? <span className={styles.count}>{t('cart.marketCount', { count: sel.totalLines })}</span> : null}
              </h2>
              {hasMarket ? (
                <span className={styles.selectAll}>
                  <TriCheckbox id="cart-all-top" checked={sel.allSelected} indeterminate={sel.someSelected} onChange={(v) => cart.setSelected(v)} label={t('cart.selectAll')} />
                  <label htmlFor="cart-all-top">{t('cart.selectAll')}</label>
                </span>
              ) : null}
            </div>
            {!hasMarket ? (
              <div className={styles.marketEmpty}>
                <p>{t('cart.marketEmpty')}</p>
                <LinkButton to="/shop" size="sm" variant="secondary">
                  {t('cart.empty.shop')}
                </LinkButton>
              </div>
            ) : (
              <ul className={styles.groups}>
                {sel.groups.map((g) => (
                  <li key={g.store.id} className={styles.group}>
                    <div className={styles.groupHead}>
                      <TriCheckbox
                        checked={g.allSelected}
                        indeterminate={g.someSelected}
                        onChange={(v) => cart.setSelected(v, { merchantId: g.store.id })}
                        label={t('cart.selectStore', { store: g.store.name })}
                      />
                      <Link to={`/shop/store/${encodeURIComponent(g.store.id)}`} className={styles.storeLink} aria-label={t('cart.storeLink', { store: g.store.name })}>
                        <StoreName name={g.store.name} badge={g.store.badge ?? null} vertical="MARKET" />
                        <CustomerIcon name="chevron-right" size={16} />
                      </Link>
                      {g.store.city ? <span className={styles.city}>{g.store.city}</span> : null}
                    </div>
                    <ul className={styles.lines}>
                      {g.lines.map((line) => (
                        <li key={line.key} className={styles.line}>
                          <TriCheckbox checked={line.selected} onChange={(v) => cart.setSelected(v, { key: line.key })} label={t('cart.selectItem', { name: line.name })} />
                          <Link to={`/shop/product/${encodeURIComponent(line.productId)}`} className={styles.lineTile} tabIndex={-1} aria-hidden="true">
                            <ItemTile category={line.category} name={line.name} vertical="MARKET" size="lg" />
                          </Link>
                          <div className={styles.lineBody}>
                            <Link to={`/shop/product/${encodeURIComponent(line.productId)}`} className={styles.lineName}>
                              {line.name}
                            </Link>
                            {line.variant ? <span className={styles.variant}>{t('cart.variant', { variant: line.variant })}</span> : null}
                            <span className={styles.linePrice}>{formatRupiah(line.unitPrice)}</span>
                            <div className={styles.lineControls}>
                              <QuantityStepper size="sm" value={line.quantity} max={line.maxQuantity} onChange={(q) => (q <= 0 ? removeLine(g, line) : cart.setQuantity('MARKET', line.key, q))} itemName={line.name} />
                              <IconButton size="sm" icon={<TrashIcon size={18} />} label={t('cart.remove', { name: line.name })} onClick={() => removeLine(g, line)} />
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {hasFood && food.restaurant ? <FoodCartCard /> : null}
        </div>
        {hasMarket ? (
          <aside className={styles.aside}>
            <section className={styles.summary} aria-labelledby="cart-summary">
              <h2 id="cart-summary" className="visually-hidden">
                {t('checkout.summary')}
              </h2>
              <div className={styles.summaryRow}>
                <span>{t('cart.total')}</span>
                <span className={styles.total}>{formatRupiah(sel.selectedSubtotal)}</span>
              </div>
              <p className={styles.hint}>{t('cart.totalHint')}</p>
              <Button variant="primary" size="lg" fullWidth disabled={sel.selectedLines === 0} onClick={checkout}>
                {t('cart.checkout', { count: sel.selectedLines })}
              </Button>
              {sel.selectedLines === 0 ? <p className={styles.hint}>{t('cart.pickFirst')}</p> : null}
              {sel.selectedLines > 0 ? (
                <Button variant="ghost" size="sm" icon={<TrashIcon size={16} />} onClick={() => setConfirmRemove(true)}>
                  {t('cart.removeSelected')} ({sel.selectedLines})
                </Button>
              ) : null}
            </section>
          </aside>
        ) : null}
      </div>
      {hasMarket ? (
        <div className={styles.bar}>
          <span className={styles.barSelect}>
            <TriCheckbox id="cart-all-bar" checked={sel.allSelected} indeterminate={sel.someSelected} onChange={(v) => cart.setSelected(v)} label={t('cart.selectAll')} />
            <label htmlFor="cart-all-bar">{t('cart.selectAll')}</label>
          </span>
          <span className={styles.barTotal}>
            <span className={styles.barLabel}>{t('cart.total')}</span>
            <span className={styles.total}>{formatRupiah(sel.selectedSubtotal)}</span>
          </span>
          <Button variant="primary" disabled={sel.selectedLines === 0} onClick={checkout}>
            {t('cart.checkout', { count: sel.selectedLines })}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        tone="danger"
        title={t('cart.removeTitle', { count: sel.selectedLines })}
        description={t('cart.removeBody')}
        confirmLabel={t('cart.removeSelected')}
        onConfirm={() => cart.clear('MARKET', { selectedOnly: true })}
      />
    </div>
  );
}

function FoodCartCard() {
  const t = useCommerceT();
  const labels = useLabels();
  const { state } = useCart();
  const food = state.food;
  if (!food.restaurant) return null;
  const count = food.lines.reduce((n, l) => n + l.quantity, 0);
  const total = linesSubtotal(food.lines);
  const menu = `/food/restaurant/${encodeURIComponent(food.restaurant.id)}`;
  return (
    <section className={styles.food} aria-labelledby="cart-food">
      <div className={styles.marketHead}>
        <h2 id="cart-food" className={styles.blockTitle}>
          <CustomerIcon name="food" size={20} />
          {t('cart.foodTitle')}
        </h2>
        <span className={styles.count}>{t('cart.foodSummary', { count, amount: formatRupiah(total) })}</span>
      </div>
      <div className={styles.foodHead}>
        <span className={styles.foodTile}>
          <CatalogTile category={food.lines[0]?.category} name={food.lines[0]?.name ?? food.restaurant.name} vertical="FOOD" />
        </span>
        <span className={styles.foodText}>
          <span className={styles.foodName}>{food.restaurant.name}</span>
          {food.restaurant.badge ? <span className={styles.foodBadge}>{labels.merchantBadge(food.restaurant.badge)}</span> : null}
        </span>
      </div>
      <ul className={styles.foodLines}>
        {food.lines.map((l) => (
          <li key={l.key}>
            <span className={styles.foodQty}>{l.quantity}×</span>
            <span className={styles.foodLineName}>
              {l.name}
              {l.variant ? <span className={styles.variant}> · {l.variant}</span> : null}
            </span>
            <span className={styles.linePrice}>{formatRupiah(l.unitPrice * l.quantity)}</span>
          </li>
        ))}
      </ul>
      <p className={styles.hint}>{t('cart.foodNote')}</p>
      <div className={styles.foodActions}>
        <LinkButton to={menu} variant="secondary" size="sm">
          {t('cart.foodMenu')}
        </LinkButton>
        <LinkButton to="/food/checkout" variant="primary" size="sm" iconEnd={<CustomerIcon name="arrow-right" size={16} />}>
          {t('cart.foodCheckout')}
        </LinkButton>
      </div>
    </section>
  );
}
