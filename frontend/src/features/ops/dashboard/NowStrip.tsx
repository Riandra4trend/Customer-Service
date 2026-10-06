import { useId } from 'react';
import { useAuth } from '../../../lib/auth';
import { formatNumber } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { Icon, LinkButton, cx } from '../../../ui';
import { opsMessages } from '../i18n';
import type { CaseMetrics, RealtimeMetrics } from '../types';
import styles from './Dashboard.module.css';

/**
 * The dashboard's focal point: what needs a person right now. Cases past their SLA are the one amber element
 * on the page (with a link to the queue for users who can open it); open cases and live connections sit beside
 * it. None of these numbers depend on the time window.
 */
export function NowStrip({ cases, realtime }: { cases: CaseMetrics; realtime: RealtimeMetrics }) {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const { can } = useAuth();
  const headingId = useId();
  const breached = cases.sla_breached;

  return (
    <section className={styles.now} aria-labelledby={headingId}>
      <div className={styles.nowHead}>
        <h2 id={headingId} className={styles.sectionTitle}>
          {t('now.title')}
        </h2>
        <p className={styles.sectionNote}>{t('now.note')}</p>
      </div>
      <div className={styles.nowBody}>
        <div className={cx(styles.hero, breached > 0 ? styles.heroAttention : styles.heroCalm)} data-testid="sla-hero">
          {breached > 0 ? (
            <>
              <p className={styles.heroLine}>
                <span className={styles.heroFigure}>{formatNumber(breached, lang)}</span>
                <span className={styles.heroLabel}>{t('now.slaBreachedLabel', { count: breached })}</span>
              </p>
              <p className={styles.heroBody}>{t('now.slaBreachedBody', { open: cases.open })}</p>
              {can('crm:read') ? (
                <div className={styles.heroAction}>
                  <LinkButton to="/crm" variant="secondary" size="sm" icon="inbox">
                    {t('now.openQueue')}
                  </LinkButton>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <p className={styles.heroLine}>
                <span className={styles.heroCheck}>
                  <Icon name="check" size={22} />
                </span>
                <span className={styles.heroLabelCalm}>{t('now.slaCalmTitle')}</span>
              </p>
              <p className={styles.heroBody}>{t('now.slaCalmBody', { open: cases.open })}</p>
            </>
          )}
        </div>
        <dl className={styles.nowStats}>
          <div className={styles.nowStat}>
            <dt>{t('now.openCases')}</dt>
            <dd className={styles.nowValue}>{formatNumber(cases.open, lang)}</dd>
            <dd className={styles.nowHint}>{t('now.openCasesHint')}</dd>
          </div>
          <div className={styles.nowStat}>
            <dt>{t('now.connections')}</dt>
            <dd className={styles.nowValueSmall}>
              {t('now.connectionsValue', { customers: realtime.ws_customer, staff: realtime.ws_staff })}
            </dd>
            <dd className={styles.nowHint}>{t('now.connectionsHint')}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
