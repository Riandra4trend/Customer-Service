import { NavLink } from 'react-router';
import { useAuth } from '../../../lib/auth';
import { useT } from '../../../lib/i18n';
import { usePendingRefunds } from '../api';
import { crmMessages } from '../i18n';
import styles from './Queue.module.css';

/**
 * "Antrean | Persetujuan refund" switch under the page title, only for people who may approve refunds
 * (the approvals list is a supervisor tool). The count is amber: refunds waiting for a person.
 */
export function SectionNav() {
  const t = useT(crmMessages);
  const { can } = useAuth();
  const canApprove = can('refund:approve');
  const pending = usePendingRefunds(canApprove);
  if (!canApprove) return null;
  const count = pending.data?.length ?? 0;
  return (
    <nav className={styles.sectionNav} aria-label={t('queue.sections')}>
      <NavLink to="/crm" end className={styles.sectionLink}>
        {t('queue.section.queue')}
      </NavLink>
      <NavLink to="/crm/approvals" className={styles.sectionLink}>
        {t('queue.section.approvals')}
        {count > 0 ? (
          <span className={styles.sectionCount}>
            <span aria-hidden="true">{count}</span>
            <span className="visually-hidden">{t('approvals.count', { count })}</span>
          </span>
        ) : null}
      </NavLink>
    </nav>
  );
}
