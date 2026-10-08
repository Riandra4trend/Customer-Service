import { Link, useNavigate } from 'react-router';
import { CustomerIcon } from '../../app/shell/customerIcons';
import type { OrderListItem, ShopVoucher } from '../../lib/api/types';
import { useAuth } from '../../lib/auth';
import { useCart } from '../../lib/cart';
import { useDocumentTitle } from '../../lib/documentTitle';
import { commonMessages, type CommonMessageKey } from '../../lib/i18n/common';
import { formatDate, formatDateTime, formatRupiah, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { Badge, Button, CopyButton, ErrorState, LinkButton, Skeleton } from '../../ui';
import { ClaimSteps, claimStatusTone, useClaimReason } from '../claims/ClaimCard';
import { sortClaims } from '../claims/claimLogic';
import type { HelpEntryState } from '../help/entry';
import { useClaims, useOrderList, useProfile, useVouchers } from '../orders/api';
import { ItemTile } from '../orders/ItemTile';
import { StatusChip, VerticalChip } from '../orders/OrderBits';
import { isActiveOrder } from '../orders/orderLogic';
import styles from './HomePage.module.css';
import { homeMessages } from './i18n';

/** "Selamat pagi/siang/sore/malam" by the hour in Jakarta (WIB). */
function greetingKey(now: number): 'greeting.morning' | 'greeting.afternoon' | 'greeting.evening' | 'greeting.night' {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).format(now)) % 24;
  if (hour >= 4 && hour < 11) return 'greeting.morning';
  if (hour >= 11 && hour < 15) return 'greeting.afternoon';
  if (hour >= 15 && hour < 18) return 'greeting.evening';
  return 'greeting.night';
}

/**
 * Beranda: greeting with tier and balance, the two service entries (Belanja, Makanan), orders on their way,
 * vouchers, help and the latest complaint. Each block loads on its own and hides quietly when it has nothing.
 */
export function HomePage() {
  const t = useT(homeMessages);
  const tc = useT(commonMessages);
  const { user } = useAuth();
  const profile = useProfile();
  const now = useNow(60_000);
  useDocumentTitle(t('page.title'));
  const firstName = user?.name.trim().split(/\s+/)[0] ?? '';
  const p = profile.data;
  return (
    <div className={styles.page}>
      <section className={styles.hello} aria-labelledby="home-title">
        <div className={styles.helloText}>
          <h1 id="home-title" className={styles.title}>
            {firstName ? t(greetingKey(now), { name: firstName }) : t('greeting.noName')}
          </h1>
          <p className={styles.sub}>{t('greeting.sub')}</p>
        </div>
        {p ? (
          <div className={styles.profileChips}>
            <Link to="/account" className={styles.tier}>
              <CustomerIcon name="star" size={16} />
              {t('profile.tier', { tier: tc(`tier.${p.tier}` as CommonMessageKey) })}
            </Link>
            <Link to="/account" className={styles.balance}>
              <CustomerIcon name="wallet" size={16} />
              {t('profile.balance', { amount: formatRupiah(p.wallet_balance) })}
            </Link>
          </div>
        ) : null}
      </section>

      <VerticalTiles />
      <ActiveOrders />
      <div className={styles.twoCol}>
        <HelpCard />
        <LatestClaim />
      </div>
      <Promos />
    </div>
  );
}

function VerticalTiles() {
  const t = useT(homeMessages);
  const { counts } = useCart();
  return (
    <nav className={styles.tiles} aria-label={t('tiles.label')}>
      <Link to="/shop" className={[styles.tile, styles.tileShop].join(' ')}>
        <span className={styles.tileIcon} aria-hidden="true">
          <CustomerIcon name="store" size={30} />
        </span>
        <span className={styles.tileText}>
          <span className={styles.tileTitle}>{t('tile.shop.title')}</span>
          <span className={styles.tileBody}>{t('tile.shop.body')}</span>
          {counts.market > 0 ? <span className={styles.tileCart}>{t('tile.inCart', { count: counts.market })}</span> : null}
        </span>
        <CustomerIcon name="arrow-right" size={20} className={styles.tileArrow} />
      </Link>
      <Link to="/food" className={[styles.tile, styles.tileFood].join(' ')}>
        <span className={styles.tileIcon} aria-hidden="true">
          <CustomerIcon name="food" size={30} />
        </span>
        <span className={styles.tileText}>
          <span className={styles.tileTitle}>{t('tile.food.title')}</span>
          <span className={styles.tileBody}>{t('tile.food.body')}</span>
          {counts.food > 0 ? <span className={styles.tileCart}>{t('tile.inCart', { count: counts.food })}</span> : null}
        </span>
        <CustomerIcon name="arrow-right" size={20} className={styles.tileArrow} />
      </Link>
    </nav>
  );
}

function ActiveOrders() {
  const t = useT(homeMessages);
  const list = useOrderList({ tab: 'all', vertical: 'all', q: '', limit: 30 });
  const orders = list.data?.pages.flatMap((p) => p.orders) ?? [];
  const active = orders.filter(isActiveOrder);
  const arrived = list.data?.pages[0]?.counts.delivered ?? 0;
  return (
    <section className={styles.block} aria-labelledby="home-active">
      <div className={styles.blockHead}>
        <h2 id="home-active" className={styles.blockTitle}>
          {t('active.title')}
          {active.length > 0 ? <span className={styles.count}>{active.length}</span> : null}
        </h2>
        <Link to="/orders" className={styles.blockLink}>
          {t('active.all')}
        </Link>
      </div>
      {list.isPending ? (
        <div className={styles.strip} aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} width={260} height={112} radius="md" />
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} compact headingLevel={3} />
      ) : active.length === 0 ? (
        <p className={styles.muted}>{t('active.empty')}</p>
      ) : (
        <ul className={styles.strip}>
          {active.map((order) => (
            <li key={order.order_id} className={styles.stripItem}>
              <ActiveOrderCard order={order} />
            </li>
          ))}
        </ul>
      )}
      {arrived > 0 ? (
        <p className={styles.arrived}>
          <CustomerIcon name="box-check" size={18} />
          <span>{t('arrived.notice', { count: arrived })}</span>
          <Link to="/orders?tab=delivered">{t('arrived.cta')}</Link>
        </p>
      ) : null}
    </section>
  );
}

function ActiveOrderCard({ order }: { order: OrderListItem }) {
  const t = useT(homeMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const first = order.items[0];
  let hint: string | null = null;
  if (order.status === 'AWAITING_PAYMENT' && order.payment_due_at) hint = t('active.payBefore', { time: formatDateTime(order.payment_due_at, lang) });
  else if (order.vertical === 'FOOD' && typeof order.eta_minutes_remaining === 'number')
    hint = order.eta_minutes_remaining > 0 ? t('active.etaFood', { minutes: order.eta_minutes_remaining }) : t('active.etaDue');
  else if (order.vertical === 'MARKET' && order.eta_at) hint = t('active.etaMarket', { date: formatDate(order.eta_at, lang) });
  return (
    <Link
      to={`/orders/${encodeURIComponent(order.order_id)}`}
      className={styles.activeCard}
      aria-label={t('active.open', { id: order.order_id, store: order.store.name, status: labels.orderStatus(order.status, order.vertical) })}
    >
      <span className={styles.activeTop}>
        <VerticalChip vertical={order.vertical} />
        <span className={styles.activeId}>{order.order_id}</span>
      </span>
      <span className={styles.activeMain}>
        {first ? <ItemTile category={first.category} name={first.name} vertical={order.vertical} size="sm" /> : null}
        <span className={styles.activeText}>
          <span className={styles.activeStore}>{order.store.name}</span>
          <StatusChip status={order.status} vertical={order.vertical} />
        </span>
      </span>
      {hint ? <span className={order.status === 'AWAITING_PAYMENT' ? styles.activeHintAttention : styles.activeHint}>{hint}</span> : null}
    </Link>
  );
}

function HelpCard() {
  const t = useT(homeMessages);
  const navigate = useNavigate();
  const ask = (text: string) => void navigate('/help', { state: { ask: text } satisfies HelpEntryState });
  return (
    <section className={[styles.block, styles.helpCard].join(' ')} aria-labelledby="home-help">
      <div className={styles.helpHead}>
        <span className={styles.helpIcon} aria-hidden="true">
          <CustomerIcon name="headset" size={24} />
        </span>
        <div>
          <h2 id="home-help" className={styles.blockTitle}>
            {t('help.title')}
          </h2>
          <p className={styles.muted}>{t('help.body')}</p>
        </div>
      </div>
      <div className={styles.helpStarters}>
        <Button variant="secondary" size="sm" icon="send" onClick={() => ask(t('help.starter1'))}>
          {t('help.starter1')}
        </Button>
        <Button variant="secondary" size="sm" icon="send" onClick={() => ask(t('help.starter2'))}>
          {t('help.starter2')}
        </Button>
      </div>
      <LinkButton to="/help" variant="primary" icon={<CustomerIcon name="help" size={18} />}>
        {t('help.cta')}
      </LinkButton>
    </section>
  );
}

function LatestClaim() {
  const t = useT(homeMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const claims = useClaims();
  const reasonOf = useClaimReason();
  const latest = sortClaims(claims.data?.claims ?? [])[0];
  return (
    <section className={styles.block} aria-labelledby="home-claims">
      <div className={styles.blockHead}>
        <h2 id="home-claims" className={styles.blockTitle}>
          {t('claims.title')}
        </h2>
        <Link to="/claims" className={styles.blockLink}>
          {t('claims.all')}
        </Link>
      </div>
      {claims.isPending ? (
        <Skeleton height={96} radius="md" />
      ) : !latest ? (
        <p className={styles.muted}>{t('claims.empty')}</p>
      ) : (
        <Link to={`/claims?order=${encodeURIComponent(latest.order_id)}`} className={styles.claimCard}>
          <span className={styles.claimTop}>
            <span className={styles.claimReason}>{reasonOf(latest)}</span>
            <Badge tone={claimStatusTone(latest.status)}>{labels.claimStatus(latest.status)}</Badge>
          </span>
          <span className={styles.muted}>
            <span className="mono">{latest.order_id}</span>
            {latest.store_name ? ` · ${latest.store_name}` : ''}
            {typeof latest.amount === 'number' ? ` · ${formatRupiah(latest.amount)}` : ''}
            {` · ${formatDate(latest.created_at, lang)}`}
          </span>
          <ClaimSteps claim={latest} />
        </Link>
      )}
    </section>
  );
}

const UNUSABLE_KEYS = new Set(['QUOTA', 'USAGE_LIMIT', 'NEW_USER_ONLY', 'EXPIRED', 'NOT_STARTED', 'VERTICAL']);

function Promos() {
  const t = useT(homeMessages);
  const vouchers = useVouchers('all');
  // Endpoint missing (older server) or nothing to show: no block at all.
  if (vouchers.isPending || vouchers.isError || !vouchers.data || vouchers.data.vouchers.length === 0) return null;
  return (
    <section className={styles.block} aria-labelledby="home-promos">
      <div className={styles.blockHead}>
        <h2 id="home-promos" className={styles.blockTitle}>
          <CustomerIcon name="tag" size={20} className={styles.blockIcon} />
          {t('promos.title')}
        </h2>
      </div>
      <ul className={styles.strip}>
        {vouchers.data.vouchers.map((v) => (
          <li key={v.code} className={styles.stripItem}>
            <VoucherTicket voucher={v} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function VoucherTicket({ voucher }: { voucher: ShopVoucher }) {
  const t = useT(homeMessages);
  const usable = voucher.usable !== false;
  const reason = voucher.failed_condition && UNUSABLE_KEYS.has(voucher.failed_condition) ? voucher.failed_condition : 'other';
  return (
    <div className={[styles.voucher, usable ? '' : styles.voucherOff].join(' ')}>
      <span className={styles.voucherTop}>
        {voucher.vertical ? <VerticalChip vertical={voucher.vertical} /> : <span className={styles.voucherBoth}>{t('promos.both')}</span>}
        {!usable ? <Badge tone="neutral">{t(`promos.unusable.${reason}` as 'promos.unusable.other')}</Badge> : null}
      </span>
      <span className={styles.voucherTitle}>{voucher.title}</span>
      {voucher.conditions_hint ? <span className={styles.voucherHint}>{voucher.conditions_hint}</span> : null}
      <span className={styles.voucherCode}>
        <span className="mono">{voucher.code}</span>
        <CopyButton value={voucher.code} label={t('promos.copy', { code: voucher.code })} />
      </span>
    </div>
  );
}
