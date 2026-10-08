import { Link } from 'react-router';
import { CustomerIcon, type CustomerIconName } from '../../app/shell/customerIcons';
import { useAuth } from '../../lib/auth';
import { formatDate, formatRupiah } from '../../lib/format';
import { commonMessages, type CommonMessageKey } from '../../lib/i18n/common';
import { useLang, useT } from '../../lib/i18n';
import { useTheme } from '../../lib/theme';
import { Avatar, Button, ErrorState, PageHeader, SegmentedControl, Skeleton } from '../../ui';
import { useProfile } from '../orders/api';
import styles from './AccountPage.module.css';
import { accountMessages } from './i18n';

const SHORTCUTS: readonly { to: string; icon: CustomerIconName; key: 'links.orders' | 'links.claims' | 'links.help' | 'links.cart' }[] = [
  { to: '/orders', icon: 'package', key: 'links.orders' },
  { to: '/claims', icon: 'flag', key: 'links.claims' },
  { to: '/cart', icon: 'cart', key: 'links.cart' },
  { to: '/help', icon: 'help', key: 'links.help' },
];

/** Akun: profile, member tier, balance, main address, order summary, display settings and sign out. */
export function AccountPage() {
  const t = useT(accountMessages);
  const tc = useT(commonMessages);
  const { lang, setLang } = useLang();
  const { preference, setPreference } = useTheme();
  const { user, logout } = useAuth();
  const profile = useProfile();
  const p = profile.data;
  const name = p?.name ?? user?.name ?? '';
  const tier = p?.tier ?? 'REGULAR';
  const tierLabel = Object.prototype.hasOwnProperty.call(commonMessages.id, `tier.${tier}`) ? tc(`tier.${tier}` as CommonMessageKey) : tier;
  const benefit = tier === 'GOLD' ? t('tier.benefit.GOLD') : tier === 'PLATINUM' ? t('tier.benefit.PLATINUM') : t('tier.benefit.other');
  return (
    <div className={styles.page}>
      <PageHeader title={t('page.title')} />
      {profile.isError ? <ErrorState error={profile.error} onRetry={() => void profile.refetch()} compact /> : null}

      <section className={styles.profile} aria-labelledby="account-profile">
        <Avatar name={name || '?'} size="lg" />
        <div className={styles.profileText}>
          <h2 id="account-profile" className={styles.name}>
            {name}
          </h2>
          {p ? (
            <>
              <span className={styles.muted}>{p.email}</span>
              {p.member_since ? <span className={styles.muted}>{t('profile.memberSince', { date: formatDate(p.member_since, lang) })}</span> : null}
            </>
          ) : (
            <Skeleton width={180} height={14} />
          )}
        </div>
        <span className={styles.tierChip}>
          <CustomerIcon name="star" size={16} />
          {tierLabel}
        </span>
      </section>

      <div className={styles.grid}>
        <section className={styles.card} aria-labelledby="account-tier">
          <h2 id="account-tier" className={styles.cardTitle}>
            <CustomerIcon name="star" size={18} className={styles.cardIcon} />
            {t('tier.title')}
          </h2>
          <p className={styles.big}>{tierLabel}</p>
          <p className={styles.muted}>{benefit}</p>
        </section>
        <section className={styles.card} aria-labelledby="account-wallet">
          <h2 id="account-wallet" className={styles.cardTitle}>
            <CustomerIcon name="wallet" size={18} className={styles.cardIcon} />
            {t('wallet.title')}
          </h2>
          <p className={styles.big}>{p ? formatRupiah(p.wallet_balance) : <Skeleton width={100} height={22} />}</p>
          <p className={styles.muted}>{t('wallet.body')}</p>
        </section>
        <section className={styles.card} aria-labelledby="account-address">
          <h2 id="account-address" className={styles.cardTitle}>
            <CustomerIcon name="pin" size={18} className={styles.cardIcon} />
            {t('address.title')}
          </h2>
          <p>{p ? (p.default_address ?? t('address.empty')) : <Skeleton height={14} lines={2} />}</p>
          {p?.phone ? (
            <p className={styles.muted}>
              {t('profile.phone')}: <span className="mono">{p.phone}</span>
            </p>
          ) : null}
        </section>
        <section className={styles.card} aria-labelledby="account-stats">
          <h2 id="account-stats" className={styles.cardTitle}>
            <CustomerIcon name="package" size={18} className={styles.cardIcon} />
            {t('stats.title')}
          </h2>
          <dl className={styles.stats}>
            <div>
              <dt>{t('stats.active')}</dt>
              <dd>
                <Link to="/orders">{p?.order_counts.active ?? '-'}</Link>
              </dd>
            </div>
            <div>
              <dt>{t('stats.delivered')}</dt>
              <dd>
                <Link to="/orders?tab=delivered">{p?.order_counts.delivered ?? '-'}</Link>
              </dd>
            </div>
            <div>
              <dt>{t('stats.complaints')}</dt>
              <dd>
                <Link to="/claims">{p?.order_counts.complaints ?? '-'}</Link>
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <section className={styles.card} aria-labelledby="account-links">
        <h2 id="account-links" className={styles.cardTitle}>
          {t('links.title')}
        </h2>
        <ul className={styles.links}>
          {SHORTCUTS.map((s) => (
            <li key={s.to}>
              <Link to={s.to} className={styles.link}>
                <CustomerIcon name={s.icon} size={20} />
                <span>{t(s.key)}</span>
                <CustomerIcon name="chevron-right" size={18} className={styles.linkArrow} />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.card} aria-labelledby="account-display">
        <h2 id="account-display" className={styles.cardTitle}>
          {t('display.title')}
        </h2>
        <div className={styles.settings}>
          <SegmentedControl
            legend={t('display.language')}
            value={lang}
            onChange={setLang}
            options={[
              { value: 'id', label: <span lang="id">{tc('lang.id')}</span> },
              { value: 'en', label: <span lang="en">{tc('lang.en')}</span> },
            ]}
          />
          <SegmentedControl
            legend={t('display.theme')}
            value={preference}
            onChange={setPreference}
            options={[
              { value: 'light', label: tc('theme.light'), icon: 'sun' },
              { value: 'dark', label: tc('theme.dark'), icon: 'moon' },
              { value: 'system', label: tc('theme.system') },
            ]}
          />
        </div>
      </section>

      <section className={[styles.card, styles.signOut].join(' ')} aria-labelledby="account-signout">
        <div>
          <h2 id="account-signout" className={styles.cardTitle}>
            {t('signOut.title')}
          </h2>
          <p className={styles.muted}>{t('signOut.body')}</p>
        </div>
        <Button variant="secondary" icon="logout" onClick={logout}>
          {tc('auth.signOut')}
        </Button>
      </section>
    </div>
  );
}
