import { NavLink } from 'react-router';
import { useAuth } from '../../../lib/auth';
import { useT } from '../../../lib/i18n';
import { cx } from '../../../ui';
import { opsMessages } from '../i18n';
import styles from './OpsNav.module.css';

/**
 * Section links inside Ops. Dashboard and Audit are gated by their permissions (metrics:read / audit:read);
 * Tools and System are open to every staff user who reaches /ops (contract 5.1).
 */
export function OpsNav() {
  const t = useT(opsMessages);
  const { can } = useAuth();
  const items = [
    can('metrics:read') ? { to: '/ops', label: t('nav.dashboard'), end: true } : null,
    can('audit:read') ? { to: '/ops/audit', label: t('nav.audit'), end: false } : null,
    { to: '/ops/tools', label: t('nav.tools'), end: false },
    { to: '/ops/system', label: t('nav.system'), end: false },
  ].filter((i): i is { to: string; label: string; end: boolean } => i !== null);

  return (
    <nav className={styles.nav} aria-label={t('nav.label')}>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item.to}>
            <NavLink to={item.to} end={item.end} className={({ isActive }) => cx(styles.link, isActive && styles.active)}>
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
