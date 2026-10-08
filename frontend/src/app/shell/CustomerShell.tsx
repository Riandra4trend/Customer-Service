import type { ReactNode } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { useOrdersNavBadge } from '../../features/orders/navBadge';
import { useHelpNavBadge } from '../../features/help/navBadge';
import { useAuth } from '../../lib/auth/AuthProvider';
import { useCart } from '../../lib/cart';
import { commonMessages, type CommonMessageKey } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { Avatar, IconButton, SkipLink } from '../../ui';
import { CustomerIcon, type CustomerIconName } from './customerIcons';
import { CustomerShellLayoutProvider, type ResolvedCustomerLayout } from './customerShellLayout';
import { SettingsMenu } from './SettingsMenu';
import styles from './CustomerShell.module.css';

export interface CustomerShellProps {
  children?: ReactNode;
  /**
   * Fixed layout for shells rendered with `children` (e.g. the knowledge viewer): `scroll`/`page` = padded page with
   * document scroll (default), `fill` = full-height flex column. Routed pages pick theirs with
   * `useCustomerShellLayout` (./customerShellLayout) instead.
   */
  layout?: 'fill' | 'scroll' | 'page';
}

type NavId = 'home' | 'shop' | 'food' | 'cart' | 'orders' | 'claims' | 'help' | 'account';

interface NavItem {
  id: NavId;
  to: string;
  icon: CustomerIconName;
  /** Only the exact path is "current" (Beranda at "/"). */
  end?: boolean;
  /** Shown in the phone bottom navigation (5 items; the cart sits in the phone top bar). */
  phone?: boolean;
}

/**
 * Customer navigation (SPEC v2 section 10). Route modules: Beranda features/home, Belanja / Makanan / Keranjang /
 * checkout features/commerce, Pesanan + complaint wizard features/orders, Komplain features/claims, Bantuan
 * features/chat (at /help), Akun features/account.
 */
export const CUSTOMER_NAV: readonly NavItem[] = [
  { id: 'home', to: '/', icon: 'home', end: true, phone: true },
  { id: 'shop', to: '/shop', icon: 'store', phone: true },
  { id: 'food', to: '/food', icon: 'food', phone: true },
  { id: 'cart', to: '/cart', icon: 'cart' },
  { id: 'orders', to: '/orders', icon: 'package', phone: true },
  { id: 'claims', to: '/claims', icon: 'flag' },
  { id: 'help', to: '/help', icon: 'help', phone: true },
  { id: 'account', to: '/account', icon: 'person' },
];

interface BadgeInfo {
  count: number;
  /** Screen-reader text appended to the link name. */
  label: string;
  tone: 'brand' | 'attention';
}

/** Live counts for the nav: cart lines, active orders, unseen agent replies. */
function useBadges(): Partial<Record<NavId, BadgeInfo>> {
  const t = useT(commonMessages);
  const { counts } = useCart();
  const activeOrders = useOrdersNavBadge();
  const help = useHelpNavBadge();
  const out: Partial<Record<NavId, BadgeInfo>> = {};
  if (counts.total > 0) out.cart = { count: counts.total, label: t('nav.badge.cart', { count: counts.total }), tone: 'brand' };
  if (activeOrders > 0) out.orders = { count: activeOrders, label: t('nav.badge.orders', { count: activeOrders }), tone: 'brand' };
  if (help.replies > 0) out.help = { count: help.replies, label: t('nav.badge.help', { count: help.replies }), tone: 'attention' };
  else if (help.waiting) out.help = { count: 0, label: t('nav.badge.helpWaiting'), tone: 'attention' };
  return out;
}

function BadgeMark({ badge, compact }: { badge: BadgeInfo; compact?: boolean }) {
  const toneClass = badge.tone === 'attention' ? styles.badgeAttention : styles.badgeBrand;
  if (badge.count === 0) {
    // A dot: "something is going on" (e.g. waiting for an agent).
    return <span className={[styles.dotBadge, toneClass, compact ? styles.badgeCompact : ''].join(' ')} aria-hidden="true" />;
  }
  return (
    <span className={[styles.badge, toneClass, compact ? styles.badgeCompact : ''].join(' ')} aria-hidden="true">
      {badge.count > 99 ? '99+' : badge.count}
    </span>
  );
}

function NavLinks({ variant, badges }: { variant: 'sidebar' | 'bottom'; badges: Partial<Record<NavId, BadgeInfo>> }) {
  const t = useT(commonMessages);
  const items = variant === 'bottom' ? CUSTOMER_NAV.filter((n) => n.phone) : CUSTOMER_NAV;
  return (
    <ul className={variant === 'bottom' ? styles.bottomList : styles.navList}>
      {items.map((item) => {
        const label = t(`nav.${item.id}` as CommonMessageKey);
        const badge = badges[item.id];
        return (
          <li key={item.id}>
            <NavLink to={item.to} end={item.end} className={variant === 'bottom' ? styles.bottomLink : styles.navLink}>
              <span className={styles.navIcon}>
                <CustomerIcon name={item.icon} size={variant === 'bottom' ? 22 : 20} />
                {badge && variant === 'bottom' ? <BadgeMark badge={badge} compact /> : null}
              </span>
              <span className={styles.navLabel}>{label}</span>
              {badge && variant === 'sidebar' ? <BadgeMark badge={badge} /> : null}
              {badge ? <span className="visually-hidden">, {badge.label}</span> : null}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

function UserBlock() {
  const t = useT(commonMessages);
  const { user, logout } = useAuth();
  if (!user) return null;
  return (
    <div className={styles.userRow}>
      <Link to="/account" className={styles.user}>
        <Avatar name={user.name} size="md" />
        <span className={styles.userText}>
          <span className={styles.userName}>{user.name}</span>
          <span className={styles.userSub}>{t('nav.account')}</span>
        </span>
      </Link>
      <div className={styles.userActions}>
        <SettingsMenu align="start" />
        <IconButton label={t('auth.signOut')} icon="logout" onClick={logout} tooltipPlacement="top" />
      </div>
    </div>
  );
}

/**
 * Customer super-app frame. Desktop: a left sidebar (Beranda, Belanja, Makanan, Keranjang, Pesanan, Komplain,
 * Bantuan, Akun) with live badges, display settings and sign out; tablets get a labelled icon rail. Phones: a
 * compact top bar (greeting, cart, account) and a bottom navigation (Beranda, Belanja, Makanan, Pesanan, Bantuan).
 * Pages own their <h1> (PageHeader) and pick a layout with `useCustomerShellLayout`.
 */
export function CustomerShell({ children, layout }: CustomerShellProps) {
  if (children !== undefined && layout) {
    const fixed: ResolvedCustomerLayout = { layout: layout === 'fill' ? 'fill' : 'page', phoneTopBar: true, phoneNav: true };
    return <CustomerFrame layout={fixed}>{children}</CustomerFrame>;
  }
  return <CustomerShellLayoutProvider>{(resolved) => <CustomerFrame layout={resolved}>{children}</CustomerFrame>}</CustomerShellLayoutProvider>;
}

function CustomerFrame({ children, layout }: { children?: ReactNode; layout: ResolvedCustomerLayout }) {
  const t = useT(commonMessages);
  const { user } = useAuth();
  const badges = useBadges();
  const firstName = user?.name.trim().split(/\s+/)[0] ?? '';
  const fill = layout.layout === 'fill';
  const cartBadge = badges.cart;
  return (
    <div
      className={[
        styles.shell,
        fill ? styles.fill : '',
        fill && !layout.phoneTopBar ? styles.noPhoneTopBar : '',
        fill && !layout.phoneNav ? styles.noPhoneNav : '',
      ].join(' ')}
    >
      <SkipLink>{t('nav.skipToContent')}</SkipLink>
      <div className={styles.sidebar}>
        <div className={styles.brand}>
          <Link to="/" className={styles.wordmark}>
            {t('app.name')}
          </Link>
          {firstName ? <span className={styles.brandGreeting}>{t('user.greeting', { name: firstName })}</span> : null}
        </div>
        <nav className={styles.nav} aria-label={t('nav.main')}>
          <NavLinks variant="sidebar" badges={badges} />
        </nav>
        <div className={styles.sidebarFooter}>
          <UserBlock />
        </div>
      </div>

      <div className={styles.column}>
        <header className={styles.topbar}>
          <Link to="/" className={styles.topbarBrand}>
            {firstName ? <span className={styles.topbarGreeting}>{t('user.greeting', { name: firstName })}</span> : null}
            <span className={[styles.topbarWordmark, firstName ? '' : styles.topbarWordmarkOnly].join(' ')}>{t('app.name')}</span>
          </Link>
          <div className={styles.topbarActions}>
            <Link to="/cart" className={styles.topbarIcon} aria-label={cartBadge ? `${t('nav.cart')}, ${cartBadge.label}` : t('nav.cart')}>
              <CustomerIcon name="cart" size={22} />
              {cartBadge ? <BadgeMark badge={cartBadge} compact /> : null}
            </Link>
            <Link to="/account" className={styles.topbarIcon} aria-label={t('nav.account')}>
              {user ? <Avatar name={user.name} size="sm" /> : <CustomerIcon name="person" size={22} />}
            </Link>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className={styles.main}>
          {children ?? <Outlet />}
        </main>
        <nav className={styles.bottomNav} aria-label={t('nav.main')}>
          <NavLinks variant="bottom" badges={badges} />
        </nav>
      </div>
    </div>
  );
}
