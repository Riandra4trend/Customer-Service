import type { ReactNode } from 'react';
import type { ToolStatus } from '../../../lib/api';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useT } from '../../../lib/i18n';
import { refundStatusTone } from '../../../lib/status';
import { Badge, Button, CopyButton, Icon, Id, Money, Timestamp, type IconName } from '../../../ui';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { Field, Fields } from '../shared';
import type {
  ActionResponse,
  CancelResult,
  CancellationDecision,
  CompensationResult,
  DeliveryTracking,
  DuplicateCheck,
  PaymentLookup,
  RefundActionResult,
  RefundDecision,
} from '../types';
import styles from './Tools.module.css';

const OUTCOME: Record<ToolStatus, { tone: string; icon: IconName }> = {
  success: { tone: styles.outcomeSuccess ?? '', icon: 'check' },
  duplicate: { tone: styles.outcomeNeutral ?? '', icon: 'history' },
  rejected: { tone: styles.outcomeAttention ?? '', icon: 'warning' },
  denied: { tone: styles.outcomeDanger ?? '', icon: 'lock' },
  error: { tone: styles.outcomeDanger ?? '', icon: 'warning' },
};

/**
 * Status line of a tool result (HTTP 200 for every outcome): success, already processed, rejected by policy
 * (amber, with the server's reason), denied (red, server reason), error (red, retry with the same key).
 */
export function OutcomeBanner({ response, title, onRetry, retrying }: { response: ActionResponse; title?: ReactNode; onRetry?: () => void; retrying?: boolean }) {
  const t = useT(crmMessages);
  const o = OUTCOME[response.status] ?? OUTCOME.error;
  const policyMax = response.status === 'rejected' && typeof response.data.max_amount === 'number' ? response.data.max_amount : null;
  return (
    <div className={[styles.outcome, o.tone].join(' ')} role="status">
      <span className={styles.outcomeIcon}>
        <Icon name={o.icon} size={18} />
      </span>
      <div className={styles.outcomeText}>
        <strong>{title ?? t(`result.${response.status}`)}</strong>
        {response.status === 'duplicate' ? <span>{t('result.duplicateBody')}</span> : null}
        {response.error ? <span>{response.error}</span> : null}
        {policyMax !== null ? <span>{t('result.policyMax', { amount: formatRupiah(policyMax) })}</span> : null}
        {response.status === 'error' ? <span>{t('result.errorBody')}</span> : null}
      </div>
      {response.status === 'error' && onRetry ? (
        <Button size="sm" icon="refresh" onClick={onRetry} loading={retrying}>
          {t('result.retry')}
        </Button>
      ) : null}
    </div>
  );
}

type VerticalProp = 'MARKET' | 'FOOD' | null | undefined;

export function EligibilityView({ decision, customerSentPhoto, vertical }: { decision: RefundDecision; customerSentPhoto: boolean; vertical?: VerticalProp }) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const labels = useLabels();
  const v = decision.vertical ?? vertical;
  const tone = decision.decision_code === 'ELIGIBLE' ? 'success' : decision.eligible ? 'attention' : 'danger';
  return (
    <div className={styles.resultBody}>
      <div className={styles.inlineRow}>
        <Badge tone={tone} size="md">
          {decision.eligible ? t('elig.eligible') : t('elig.notEligible')}
        </Badge>
        <Badge size="md">{crm.decision(decision.decision_code)}</Badge>
      </div>
      <Fields>
        <Field label={t('elig.maxAmount')}>
          <Money amount={decision.max_amount} />
        </Field>
        <Field label={t('pay.total')}>
          <Money amount={decision.facts.order_total} />
        </Field>
        <Field label={t('track.status')}>{labels.orderStatus(decision.facts.order_status, v)}</Field>
        <Field label={t('field.reason')}>{crm.refundReason(decision.reason_code, v)}</Field>
        {decision.claim_deadline ? (
          <Field label={t('elig.deadline')}>
            <Timestamp value={decision.claim_deadline} mode="datetime" />
          </Field>
        ) : null}
        <Field label={t('result.policy')}>{decision.policy_version}</Field>
      </Fields>
      <ul className={styles.flags}>
        {decision.requires_human ? (
          <li>
            {t('elig.requiresHuman')}
            {decision.review_reason ? ` (${crm.reviewReason(decision.review_reason)})` : ''}
          </li>
        ) : null}
        {decision.requires_evidence ? <li>{t('elig.requiresEvidence')}</li> : null}
        {decision.facts.high_value ? <li>{t('elig.highValue')}</li> : null}
        {typeof decision.facts.minutes_past_eta === 'number' && decision.facts.minutes_past_eta > 0 ? (
          <li>{t('elig.late', { minutes: decision.facts.minutes_past_eta })}</li>
        ) : null}
      </ul>
      {decision.requires_evidence ? (
        <p className={styles.subtle}>
          {t('elig.evidenceNote')} {customerSentPhoto ? <strong>{t('elig.photoSent')}</strong> : null}
        </p>
      ) : null}
      {decision.existing_refund ? (
        <p className={styles.subtle}>
          {t('elig.existing', {
            id: decision.existing_refund.refund_id,
            amount: formatRupiah(decision.existing_refund.amount),
            status: labels.refundStatus(decision.existing_refund.status).toLowerCase(),
          })}
        </p>
      ) : null}
      {decision.facts.invalid_items && decision.facts.invalid_items.length > 0 ? (
        <ul className={styles.flags}>
          {decision.facts.invalid_items.map((i) => (
            <li key={i.item_id}>{t('elig.invalidQty', { name: i.name, requested: i.requested, claimable: i.claimable })}</li>
          ))}
        </ul>
      ) : null}
      {decision.facts.already_claimed_items && decision.facts.already_claimed_items.length > 0 ? (
        <p className={styles.subtle}>{t('elig.alreadyClaimed', { items: decision.facts.already_claimed_items.join(', ') })}</p>
      ) : null}
      {decision.refund_items.length > 0 ? (
        <div>
          <h4 className={styles.miniTitle}>{t('elig.items')}</h4>
          <ul className={styles.itemList}>
            {decision.refund_items.map((item) => (
              <li key={item.item_id}>
                <span className={styles.stack}>
                  <span>
                    {item.quantity}x {item.name}
                  </span>
                  {item.variant ? <span className={styles.subtle}>{item.variant}</span> : null}
                </span>
                <Money amount={item.amount} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function CancellationView({ decision, vertical }: { decision: CancellationDecision; vertical?: VerticalProp }) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const labels = useLabels();
  const v = decision.vertical ?? vertical;
  return (
    <div className={styles.resultBody}>
      <div className={styles.inlineRow}>
        <Badge tone={decision.allowed ? 'success' : 'danger'} size="md">
          {decision.allowed ? t('cancel.allowed') : t('cancel.notAllowed')}
        </Badge>
        <Badge size="md">{crm.cancellation(decision.decision_code, v)}</Badge>
      </div>
      <Fields>
        <Field label={t('cancel.refundLabel')}>
          <Money amount={decision.refund_amount} />
        </Field>
        {decision.order_status ? <Field label={t('track.status')}>{labels.orderStatus(decision.order_status, v)}</Field> : null}
        {decision.refund_method ? <Field label={t('result.method')}>{labels.refundMethod(decision.refund_method)}</Field> : null}
        {decision.grace_ends_at ? (
          <Field label={t('cancel.graceEnds')}>
            <Timestamp value={decision.grace_ends_at} mode="datetime" />
          </Field>
        ) : null}
        <Field label={t('result.policy')}>{decision.policy_version}</Field>
      </Fields>
      {decision.requires_human_if_insisted ? <p className={styles.subtle}>{t('cancel.insist')}</p> : null}
    </div>
  );
}

export function TrackingView({ data, vertical }: { data: DeliveryTracking; vertical?: VerticalProp }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const v = data.vertical ?? vertical;
  const food = v === 'FOOD' || !!data.driver;
  const tracking = data.tracking_number ?? data.courier?.tracking_number ?? null;
  return (
    <div className={styles.resultBody}>
      <Fields>
        <Field label={t('track.status')}>{labels.orderStatus(data.status, v)}</Field>
        <Field label={t('track.eta')}>
          <Timestamp value={data.eta_at} mode="datetime" />
        </Field>
        <Field label={t('track.deliveredAt')}>
          <Timestamp value={data.delivered_at} mode="datetime" />
        </Field>
        <Field label={t('track.proof')}>
          {data.proof_of_delivery === 'photo' ? t('track.proof.photo') : data.proof_of_delivery === 'none' ? t('track.proof.none') : '-'}
        </Field>
        <Field label={t('track.address')} wide>
          {data.delivery_address}
        </Field>
        {food && data.driver ? (
          <>
            <Field label={t('order.driver')}>{data.driver.name}</Field>
            <Field label={t('order.vehicle')}>{[data.driver.vehicle, data.driver.plate].filter(Boolean).join(' · ') || '-'}</Field>
            {data.driver.phone ? (
              <Field label={t('order.driverPhone')}>
                <span className="mono">{data.driver.phone}</span>
              </Field>
            ) : null}
          </>
        ) : null}
        {!food && data.courier ? (
          <>
            <Field label={t('order.courierCompany')}>
              <span className={styles.stack}>
                <span>{data.courier.name}</span>
                {data.courier.service ? <span className={styles.subtle}>{t('order.serviceValue', { service: data.courier.service })}</span> : null}
              </span>
            </Field>
            <Field label={t('order.tracking')}>
              {tracking ? (
                <span className={styles.inlineRow}>
                  <span className="mono">{tracking}</span>
                  <CopyButton value={tracking} label={t('order.copyTracking', { number: tracking })} />
                </span>
              ) : (
                t('order.noTracking')
              )}
            </Field>
            {data.courier.phone ? (
              <Field label={t('order.courierPhone')}>
                <span className="mono">{data.courier.phone}</span>
              </Field>
            ) : null}
          </>
        ) : null}
        {data.recipient_name ? <Field label={t('order.recipientName')}>{data.recipient_name}</Field> : null}
        {data.courier_note ? (
          <Field label={food ? t('order.driverNote') : t('track.note')} wide>
            {data.courier_note}
          </Field>
        ) : null}
        {data.evidence ? (
          <Field label={t('order.evidence')} wide>
            {[
              data.evidence.photo_ref ? t('order.photoAvailable', { ref: data.evidence.photo_ref }) : t('order.noPhoto'),
              data.evidence.distance_from_address_m !== null ? t('track.distance', { meters: data.evidence.distance_from_address_m }) : null,
              `${t('track.recipient')}: ${data.evidence.recipient_confirmed ? t('yes') : t('no')}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Field>
        ) : null}
      </Fields>
      {data.tracking && data.tracking.length > 0 ? (
        <div>
          <h4 className={styles.miniTitle}>{t('track.latest')}</h4>
          <ul className={styles.itemList}>
            {[...data.tracking].reverse().map((e, i) => (
              <li key={`${e.event}-${e.at ?? i}`}>
                <span className={styles.stack}>
                  <span>{labels.orderEvent(e.event)}</span>
                  <span className={styles.subtle}>{e.description}</span>
                </span>
                <Timestamp value={e.at} mode="datetime" className={styles.subtle} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function PaymentsView({ data, vertical }: { data: PaymentLookup; vertical?: VerticalProp }) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  return (
    <div className={styles.resultBody}>
      <p>
        {t('pay.total')}: <Money amount={data.order_total} />
      </p>
      {data.payments.length === 0 ? (
        <p className={styles.subtle}>{t('pay.none')}</p>
      ) : (
        <div className={styles.tableScroll} role="region" aria-label={t('pay.caption', { order: data.order_id })} tabIndex={0}>
          <table className={styles.table}>
            <caption className="visually-hidden">{t('pay.caption', { order: data.order_id })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('pay.id')}</th>
                <th scope="col">{t('pay.method')}</th>
                <th scope="col">{t('pay.status')}</th>
                <th scope="col" className={styles.num}>
                  {t('pay.amount')}
                </th>
                <th scope="col" className={styles.num}>
                  {t('pay.refunded')}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.payments.map((p) => (
                <tr key={p.payment_id}>
                  <th scope="row" className="mono">
                    {p.payment_id}
                  </th>
                  <td>{crm.paymentMethod(p.method, vertical)}</td>
                  <td>{crm.paymentStatus(p.status)}</td>
                  <td className={styles.num}>
                    <Money amount={p.amount} />
                  </td>
                  <td className={styles.num}>
                    <Money amount={p.refunded_amount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function DuplicateView({ data, onReverse }: { data: DuplicateCheck; onReverse?: (paymentId: string, amount: number) => void }) {
  const t = useT(crmMessages);
  return (
    <div className={styles.resultBody}>
      <div className={styles.inlineRow}>
        <Badge tone={data.duplicate_found ? 'attention' : 'success'} size="md">
          {data.duplicate_found ? t('dup.found') : t('dup.none')}
        </Badge>
        <span className={styles.subtle}>{t('dup.checked', { count: data.payments_checked })}</span>
      </div>
      {data.duplicates.length > 0 ? (
        <ul className={styles.itemList}>
          {data.duplicates.map((d) => (
            <li key={d.payment_id}>
              <span className={styles.stack}>
                <span className="mono">{d.payment_id}</span>
                <Timestamp value={d.captured_at} mode="datetime" className={styles.subtle} />
              </span>
              <span className={styles.inlineRow}>
                <Money amount={d.amount} />
                {onReverse ? (
                  <Button size="sm" onClick={() => onReverse(d.payment_id, d.amount)}>
                    {t('dup.reverse')}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** create_refund_request / reverse_duplicate_payment / approve_refund data. */
export function RefundResultView({ data }: { data: RefundActionResult }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  return (
    <div className={styles.resultBody}>
      <p className={styles.resultHeadline}>{t(`result.refund.${data.status}`, { amount: formatRupiah(data.amount) })}</p>
      <Fields>
        <Field label={t('result.refundId')}>
          <Id value={data.refund_id} />
        </Field>
        <Field label={t('result.refundStatus')}>
          <Badge tone={refundStatusTone(data.refund_status)}>{labels.refundStatus(data.refund_status)}</Badge>
        </Field>
        <Field label={t('tool.summary.amount')}>
          <Money amount={data.amount} />
        </Field>
        <Field label={t('result.method')}>{data.method ? labels.refundMethod(data.method) : '-'}</Field>
        {data.policy_version ? <Field label={t('result.policy')}>{data.policy_version}</Field> : null}
      </Fields>
    </div>
  );
}

export function CancelResultView({ data }: { data: CancelResult }) {
  const t = useT(crmMessages);
  return (
    <div className={styles.resultBody}>
      <p className={styles.resultHeadline}>
        {data.status === 'cancelled' ? t('result.cancelled', { order: data.order_id }) : t('result.alreadyCancelled', { order: data.order_id })}
      </p>
      {data.refund ? (
        <p>{t('result.cancelRefund', { amount: formatRupiah(data.refund.amount), id: data.refund.refund_id })}</p>
      ) : data.status === 'cancelled' ? (
        <p className={styles.subtle}>{t('result.cancelNoRefund')}</p>
      ) : null}
      {data.policy_version ? <p className={styles.subtle}>{t('elig.policy', { version: data.policy_version })}</p> : null}
    </div>
  );
}

export function CompensationResultView({ data }: { data: CompensationResult }) {
  const t = useT(crmMessages);
  return (
    <div className={styles.resultBody}>
      <p className={styles.resultHeadline}>{t(`result.comp.${data.status}`, { amount: formatRupiah(data.amount) })}</p>
      <Fields>
        <Field label={t('result.compId')}>
          <Id value={data.compensation_id} />
        </Field>
        <Field label={t('tool.summary.amount')}>
          <Money amount={data.amount} />
        </Field>
      </Fields>
    </div>
  );
}
