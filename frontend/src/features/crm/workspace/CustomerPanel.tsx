import { Link } from 'react-router';
import { useLabels, useT } from '../../../lib/i18n';
import { caseStatusTone, conversationStatusTone, orderStatusTone, refundStatusTone } from '../../../lib/status';
import { Avatar, Badge, ErrorState, Money, Skeleton, Timestamp } from '../../../ui';
import { useCustomerProfile } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import styles from '../Panels.module.css';
import { Field, Fields, Notice, Section } from '../shared';

interface CustomerPanelProps {
  customerId: string;
  conversationId: string;
  onOpenOrder: (orderId: string) => void;
}

/** Customer 360 (GET /api/crm/customers/{id}): identity (masked for agents), stats, history and risk. */
export function CustomerPanel({ customerId, conversationId, onOpenOrder }: CustomerPanelProps) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const query = useCustomerProfile(customerId);

  if (query.isPending) {
    return (
      <div className={styles.panelScroll} aria-busy="true">
        <div className={styles.padded}>
          <Skeleton lines={8} />
        </div>
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className={styles.panelScroll}>
        <ErrorState compact error={query.error} title={t('cust.error')} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      </div>
    );
  }
  const p = query.data;
  const c = p.customer;
  const statusTone = c.account_status === 'SUSPENDED' ? 'danger' : c.account_status === 'UNDER_REVIEW' ? 'attention' : 'success';

  return (
    <div className={styles.panelScroll}>
      <Section level={2} title={t('cust.title')}>
        <div className={styles.identity}>
          <Avatar name={c.name} size="lg" />
          <div className={styles.identityText}>
            <span className={styles.identityName}>{c.name}</span>
            <span className={styles.subtle}>
              <span className="mono">{c.id}</span> · {c.city}
            </span>
          </div>
        </div>
        <div className={styles.inlineRow}>
          <Badge tone={statusTone}>{crm.accountStatus(c.account_status)}</Badge>
          <Badge tone="neutral">{crm.tier(c.tier)}</Badge>
        </div>
        {c.pii_masked ? (
          <Notice icon="lock">
            <strong>{t('cust.masked')}.</strong> {t('cust.maskedHint')}
          </Notice>
        ) : null}
        <Fields>
          <Field label={t('cust.email')} wide>
            <span className={styles.piiValue} data-masked={c.pii_masked || undefined}>
              {c.email}
            </span>
          </Field>
          <Field label={t('cust.phone')}>
            <span className="mono">{c.phone}</span>
          </Field>
          <Field label={t('cust.language')}>{crm.language(c.language)}</Field>
          <Field label={t('cust.memberSince')}>
            <Timestamp value={c.member_since} mode="date" />
          </Field>
        </Fields>
      </Section>

      <Section title={t('cust.stats')}>
        <dl className={styles.stats}>
          <div className={styles.stat}>
            <dt>{t('cust.stats.orders')}</dt>
            <dd className="mono">{p.stats.order_count}</dd>
          </div>
          <div className={styles.stat}>
            <dt>{t('cust.stats.refunds')}</dt>
            <dd className="mono">{p.stats.refunds_30d}</dd>
          </div>
          <div className={styles.stat}>
            <dt>{t('cust.stats.refundAmount')}</dt>
            <dd>
              <Money amount={p.stats.refund_amount_30d} />
            </dd>
          </div>
          <div className={styles.stat}>
            <dt>{t('cust.stats.openCases')}</dt>
            <dd className="mono">{p.stats.open_cases}</dd>
          </div>
        </dl>
      </Section>

      {p.risk ? (
        <Section title={t('cust.risk.title')} hint={t('risk.internal')}>
          <dl className={styles.stats}>
            <div className={styles.stat}>
              <dt>{t('cust.risk.disputes')}</dt>
              <dd className="mono">{p.risk.disputes_90d}</dd>
            </div>
            <div className={styles.stat}>
              <dt>{t('cust.risk.fraud')}</dt>
              <dd className="mono">{p.risk.open_fraud_reviews}</dd>
            </div>
            <div className={styles.stat}>
              <dt>{t('cust.risk.failed')}</dt>
              <dd className="mono">{p.risk.failed_payments_7d}</dd>
            </div>
            <div className={styles.stat}>
              <dt>{t('cust.risk.age')}</dt>
              <dd>{t('cust.risk.days', { count: p.risk.account_age_days })}</dd>
            </div>
          </dl>
        </Section>
      ) : null}

      <Section title={t('cust.orders')}>
        {p.recent_orders.length === 0 ? (
          <p className={styles.empty}>{t('cust.empty.orders')}</p>
        ) : (
          <ul className={styles.plainList}>
            {p.recent_orders.map((o) => (
              <li key={o.order_id}>
                <button type="button" className={styles.rowButton} onClick={() => onOpenOrder(o.order_id)} aria-label={t('cust.openOrder', { id: o.order_id })}>
                  <span className={styles.listMain}>
                    <span className="mono">{o.order_id}</span>
                    <span className={styles.subtle}>
                      {o.merchant} · <Timestamp value={o.placed_at} mode="date" />
                    </span>
                  </span>
                  <span className={styles.listSide}>
                    <Money amount={o.total} />
                    <Badge tone={orderStatusTone(o.status)}>{labels.orderStatus(o.status)}</Badge>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('cust.refunds')}>
        {p.refunds.length === 0 ? (
          <p className={styles.empty}>{t('cust.empty.refunds')}</p>
        ) : (
          <ul className={styles.plainList}>
            {p.refunds.map((r) => (
              <li key={r.refund_id} className={styles.listRow}>
                <span className={styles.listMain}>
                  <span className="mono">{r.refund_id}</span>
                  <span className={styles.subtle}>
                    <span className="mono">{r.order_id}</span> · {crm.refundReason(r.reason_code)} · <Timestamp value={r.created_at} mode="date" />
                  </span>
                </span>
                <span className={styles.listSide}>
                  <Money amount={r.amount} />
                  <Badge tone={refundStatusTone(r.status)}>{labels.refundStatus(r.status)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('cust.cases')}>
        {p.cases.length === 0 ? (
          <p className={styles.empty}>{t('cust.empty.cases')}</p>
        ) : (
          <ul className={styles.plainList}>
            {p.cases.map((c2) => (
              <li key={c2.id} className={styles.listRow}>
                <span className={styles.listMain}>
                  <span className="mono">{c2.reference}</span>
                  {c2.issue ? <span className={styles.clamp}>{c2.issue}</span> : null}
                  <span className={styles.subtle}>
                    {labels.queue(c2.queue)} · {labels.priority(c2.priority)} · <Timestamp value={c2.created_at} mode="date" />
                  </span>
                </span>
                <span className={styles.listSide}>
                  <Badge tone={caseStatusTone(c2.status)}>{labels.caseStatus(c2.status)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('cust.conversations')}>
        {p.conversations.length === 0 ? (
          <p className={styles.empty}>{t('cust.empty.conversations')}</p>
        ) : (
          <ul className={styles.plainList}>
            {p.conversations.map((cv) => (
              <li key={cv.id} className={styles.listRow}>
                <span className={styles.listMain}>
                  {cv.id === conversationId ? (
                    <span className={styles.current}>{t('cust.thisConversation')}</span>
                  ) : (
                    <Link to={`/crm/c/${cv.id}`}>{cv.intent ? crm.intent(cv.intent) : cv.id}</Link>
                  )}
                  <span className={styles.subtle}>
                    <Timestamp value={cv.last_activity_at} />
                  </span>
                </span>
                <span className={styles.listSide}>
                  <Badge tone={conversationStatusTone(cv.status)}>{labels.conversationStatus(cv.status)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
