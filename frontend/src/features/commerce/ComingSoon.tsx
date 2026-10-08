import { CustomerIcon, type CustomerIconName } from '../../app/shell/customerIcons';
import { useDocumentTitle } from '../../lib/documentTitle';
import { useCart } from '../../lib/cart';
import { useT } from '../../lib/i18n';
import { Badge, LinkButton } from '../../ui';
import styles from './ComingSoon.module.css';
import { commerceMessages } from './i18n';

export type ComingSoonKind = 'shop' | 'store' | 'product' | 'cart' | 'checkout' | 'food' | 'restaurant' | 'foodCheckout';

const ICON: Record<ComingSoonKind, CustomerIconName> = {
  shop: 'store',
  store: 'store',
  product: 'tag',
  cart: 'cart',
  checkout: 'wallet',
  food: 'food',
  restaurant: 'utensils',
  foodCheckout: 'wallet',
};

/**
 * Placeholder for a commerce page that is not built yet: says what the page will do and offers what already
 * works (orders, help). Replace the route component in ./index.tsx, not the route paths in app/router.tsx.
 */
export function ComingSoon({ kind, id }: { kind: ComingSoonKind; id?: string }) {
  const t = useT(commerceMessages);
  const { counts } = useCart();
  const title = t(`soon.${kind}.title`);
  useDocumentTitle(title);
  const food = kind === 'food' || kind === 'restaurant' || kind === 'foodCheckout';
  return (
    <section className={styles.page} aria-labelledby="coming-soon-title">
      <div className={[styles.hero, food ? styles.heroFood : ''].join(' ')}>
        <span className={styles.icon} aria-hidden="true">
          <CustomerIcon name={ICON[kind]} size={36} />
        </span>
        <Badge tone="brand">{t('soon.badge')}</Badge>
        <h1 id="coming-soon-title" className={styles.title}>
          {title}
        </h1>
        <p className={styles.body}>{t(`soon.${kind}.body`, { id: id ?? '' })}</p>
        {(kind === 'cart' || kind === 'checkout' || kind === 'foodCheckout') && counts.total > 0 ? (
          <p className={styles.cart}>{t('soon.cartContents', { count: counts.total, market: counts.market, food: counts.food })}</p>
        ) : null}
      </div>
      <div className={styles.meanwhile}>
        <h2 className={styles.meanwhileTitle}>{t('soon.meanwhile')}</h2>
        <div className={styles.actions}>
          <LinkButton to="/orders" variant="primary" icon={<CustomerIcon name="package" size={18} />}>
            {t('soon.orders')}
          </LinkButton>
          <LinkButton to="/help" variant="secondary" icon={<CustomerIcon name="help" size={18} />}>
            {t('soon.help')}
          </LinkButton>
          <LinkButton to="/" variant="ghost" icon={<CustomerIcon name="home" size={18} />}>
            {t('soon.home')}
          </LinkButton>
        </div>
      </div>
    </section>
  );
}
