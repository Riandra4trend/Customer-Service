import { Link } from 'react-router';
import { CustomerIcon } from '../../app/shell/customerIcons';
import type { ClaimStatus, ShopClaim } from '../../lib/api/types';
import { formatDate, formatDateTime } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { Badge, Money, type BadgeTone } from '../../ui';
import { VerticalChip } from '../orders/OrderBits';
import styles from './ClaimCard.module.css';
import { claimSteps, type ClaimStepState } from './claimLogic';
import { claimsMessages, type ClaimsMessageKey } from './i18n';

const REFUND_REASON_CODES = new Set(['WRONG_ITEM', 'MISSING_ITEM', 'DAMAGED_ITEM', 'NOT_AS_DESCRIBED', 'QUALITY_ISSUE', 'NOT_RECEIVED', 'DUPLICATE_CHARGE', 'CANCELLATION']);
const STEP_CLASS: Record<ClaimStepState, string | undefined> = {
  done: styles.stepDone,
  current: styles.stepCurrent,
  todo: styles.stepTodo,
  rejected: styles.stepRejected,
};

export function claimStatusTone(status: ClaimStatus): BadgeTone {
  switch (status) {
    case 'SUBMITTED':
    case 'IN_REVIEW':
      return 'attention';
    case 'APPROVED':
      return 'brand';
    case 'REFUNDED':
      return 'success';
    case 'REJECTED':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** Reason in the vertical's wording; a support case's intent gets a readable name (fallback "Komplain"). */
export function useClaimReason() {
  const t = useT(claimsMessages);
  const labels = useLabels();
  return (claim: Pick<ShopClaim, 'reason_code' | 'vertical'>) => {
    if (REFUND_REASON_CODES.has(claim.reason_code)) return labels.refundReason(claim.reason_code, claim.vertical);
    const key = `intent.${claim.reason_code}` as ClaimsMessageKey;
    return Object.prototype.hasOwnProperty.call(claimsMessages.id, key) ? t(key) : t('card.reasonFallback');
  };
}

export function ClaimSteps({ claim }: { claim: Pick<ShopClaim, 'status' | 'kind'> }) {
  const t = useT(claimsMessages);
  const steps = claimSteps(claim.status, claim.kind);
  return (
    <ol className={styles.steps} aria-label={t('steps.label')} style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
      {steps.map((s) => (
        <li key={s.key} className={[styles.step, STEP_CLASS[s.state] ?? ''].join(' ')} aria-current={s.state === 'current' ? 'step' : undefined}>
          <span className={styles.dot} aria-hidden="true">
            {s.state === 'done' ? <CustomerIcon name="check" size={12} strokeWidth={3} /> : s.state === 'rejected' ? <CustomerIcon name="close" size={12} strokeWidth={3} /> : null}
          </span>
          <span className={styles.stepLabel}>{t(`step.${s.key}`)}</span>
          <span className="visually-hidden">({t(`step.state.${s.state}`)})</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * One complaint: reason, status stepper, claimed items, refund amount + method, case reference, and links to the
 * order and to the help conversation. `compact` (inside the order page) leaves out the order line.
 */
export function ClaimCard({ claim, compact }: { claim: ShopClaim; compact?: boolean }) {
  const t = useT(claimsMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const reasonOf = useClaimReason();
  const reason = reasonOf(claim);
  const titleId = `claim-${claim.claim_id}`;
  return (
    <article className={[styles.card, compact ? styles.compact : ''].join(' ')} aria-labelledby={titleId}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <h3 id={titleId} className={styles.title}>
            {reason}
            <span className="visually-hidden"> · {t('card.order', { id: claim.order_id })}</span>
          </h3>
          {compact ? null : (
            <span className={styles.meta}>
              {claim.vertical ? <VerticalChip vertical={claim.vertical} /> : null}
              {claim.store_name ? <span>{claim.store_name}</span> : null}
              <Link to={`/orders/${encodeURIComponent(claim.order_id)}`} className="mono">
                {claim.order_id}
              </Link>
            </span>
          )}
        </div>
        <Badge tone={claimStatusTone(claim.status)}>{labels.claimStatus(claim.status)}</Badge>
      </div>

      <ClaimSteps claim={claim} />

      {claim.items.length > 0 ? (
        <ul className={styles.items} aria-label={t('card.items')}>
          {claim.items.map((item, i) => (
            <li key={`${item.name}-${i}`}>
              <span className={styles.itemName}>{item.name}</span>
              {item.quantity ? <span className={styles.muted}>{t('card.qty', { count: item.quantity })}</span> : null}
              {typeof item.amount === 'number' ? <Money amount={item.amount} className={styles.itemAmount} /> : null}
            </li>
          ))}
        </ul>
      ) : null}

      <dl className={styles.facts}>
        {typeof claim.amount === 'number' ? (
          <div>
            <dt>{t('card.amount')}</dt>
            <dd className={styles.amount}>
              <Money amount={claim.amount} />
            </dd>
          </div>
        ) : null}
        {claim.method ? (
          <div>
            <dt>{t('card.method')}</dt>
            <dd>{labels.refundMethod(claim.method)}</dd>
          </div>
        ) : null}
        {claim.case_reference ? (
          <div>
            <dt>{t('card.case')}</dt>
            <dd className="mono">{claim.case_reference}</dd>
          </div>
        ) : null}
      </dl>

      <div className={styles.foot}>
        <span className={styles.muted}>
          {claim.status === 'REFUNDED' && claim.refunded_at
            ? t('card.refundedAt', { date: formatDateTime(claim.refunded_at, lang) })
            : t('card.submitted', { date: formatDate(claim.created_at, lang) })}
        </span>
        <span className={styles.links}>
          {compact ? null : <Link to={`/orders/${encodeURIComponent(claim.order_id)}`}>{t('card.openOrder')}</Link>}
          {claim.conversation_id ? <Link to={`/help?conversation=${encodeURIComponent(claim.conversation_id)}`}>{t('card.openChat')}</Link> : null}
        </span>
      </div>
    </article>
  );
}
