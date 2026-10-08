import { CustomerIcon } from '../../app/shell/customerIcons';
import type { MerchantBadge, OrderStatus, Vertical } from '../../lib/api/types';
import { useLabels } from '../../lib/i18n';
import { orderStatusTone } from '../../lib/status';
import { Badge } from '../../ui';
import styles from './OrderBits.module.css';

/** Order status in the vertical's wording ("Sedang dikirim" / "Pesanan sedang diantar"). */
export function StatusChip({ status, vertical, size }: { status: OrderStatus; vertical: Vertical; size?: 'sm' | 'md' }) {
  const labels = useLabels();
  const icon = status === 'SHIPPED' ? 'truck' : status === 'DELIVERED' || status === 'COMPLETED' ? 'check' : undefined;
  return (
    <Badge tone={orderStatusTone(status)} icon={icon} size={size}>
      {labels.orderStatus(status, vertical)}
    </Badge>
  );
}

/** Belanja / Makanan chip (shown where both verticals are mixed). */
export function VerticalChip({ vertical }: { vertical: Vertical }) {
  const labels = useLabels();
  return (
    <span className={[styles.vertical, vertical === 'FOOD' ? styles.verticalFood : styles.verticalMarket].join(' ')}>
      <CustomerIcon name={vertical === 'FOOD' ? 'food' : 'store'} size={14} />
      {labels.vertical(vertical)}
    </span>
  );
}

/** Store / restaurant name with its badge (Official Store, Star Seller, Resto Favorit). */
export function StoreName({
  name,
  badge,
  vertical,
  as: Tag = 'span',
  className,
}: {
  name: string;
  badge: MerchantBadge | null | undefined;
  vertical: Vertical;
  as?: 'span' | 'h2' | 'h3';
  className?: string;
}) {
  const labels = useLabels();
  return (
    <Tag className={[styles.store, className ?? ''].join(' ')}>
      <CustomerIcon name={vertical === 'FOOD' ? 'utensils' : 'store'} size={18} className={styles.storeIcon} />
      <span className={styles.storeName}>{name}</span>
      {badge ? <span className={[styles.storeBadge, badge === 'OFFICIAL' ? styles.badgeOfficial : styles.badgeStar].join(' ')}>{labels.merchantBadge(badge)}</span> : null}
    </Tag>
  );
}
