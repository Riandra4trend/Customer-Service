/**
 * One dialog per agent tool (contract/crm.md 1.1 + 5.5). Checks run in place and show their result; actions
 * that move money or change an order go form -> confirmation -> result, with one idempotency key generated
 * when the dialog opens and reused for retries of that dialog.
 */
import { useState, type ReactNode } from 'react';
import { describeError, type RefundReason } from '../../../lib/api';
import { formatRupiah } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { Button, Dialog, Money, RadioGroup, TextArea, TextField } from '../../../ui';
import { useOrderDetail, usePendingRefunds } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { newClientId, verticalOf } from '../logic';
import { useRunTool } from '../mutations';
import { Notice } from '../shared';
import type {
  ActionResponse,
  CancelResult,
  CancellationDecision,
  CompensationResult,
  ConversationPermissions,
  DeliveryTracking,
  DuplicateCheck,
  PaymentLookup,
  RefundActionResult,
  RefundDecision,
  ToolArgs,
} from '../types';
import {
  AmountInput,
  ClaimItemsPicker,
  isItemReason,
  OrderSelect,
  ReasonSelect,
  selectionSummary,
  selectionToItems,
  type ClaimSelection,
} from './fields';
import {
  CancellationView,
  CancelResultView,
  CompensationResultView,
  DuplicateView,
  EligibilityView,
  OutcomeBanner,
  PaymentsView,
  RefundResultView,
  TrackingView,
} from './results';
import type { ToolName } from './toolSpecs';
import styles from './Tools.module.css';

/**
 * Defaults from backend config (`agent_refund_limit`, `supervisor_refund_limit` in app/config.py; not exposed by any
 * endpoint): used for hints only, the server decides.
 */
export const AGENT_REFUND_LIMIT = 500_000;
export const APPROVAL_LIMIT = 10_000_000;
export const COMPENSATION_MIN = 1_000;
export const COMPENSATION_MAX = 200_000;

export interface ToolContext {
  conversationId: string;
  customerId: string;
  /** case.order_id || conversation.current_order_id */
  orderId: string | null;
  /** Service of that order (null while unknown): labels follow it (toko vs restoran). */
  vertical: 'MARKET' | 'FOOD' | null;
  can: ConversationPermissions;
  meId: string | null;
  /** The customer attached a photo somewhere in the conversation (staff checks never carry it). */
  customerSentPhoto: boolean;
}

export interface ToolPreset {
  paymentId?: string;
  paymentAmount?: number;
  orderId?: string;
}

interface DialogProps {
  ctx: ToolContext;
  onClose: () => void;
  preset?: ToolPreset;
  onSwitch?: (tool: ToolName, preset: ToolPreset) => void;
}

/** Runs one tool call and keeps its response; transport failures (network, 4xx/5xx) become an inline error. */
function useToolCall(conversationId: string) {
  const { lang } = useLang();
  const run = useRunTool(conversationId);
  const [response, setResponse] = useState<ActionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const exec = async (tool: ToolName, args: ToolArgs): Promise<ActionResponse | null> => {
    setError(null);
    try {
      const res = await run.mutateAsync({ tool, args });
      setResponse(res);
      return res;
    } catch (err) {
      setError(describeError(err, lang));
      return null;
    }
  };
  const reset = () => {
    setResponse(null);
    setError(null);
  };
  return { exec, response, error, busy: run.isPending, reset };
}

function Frame({
  tool,
  onClose,
  children,
  footer,
  error,
  busy,
}: {
  tool: ToolName;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  error: string | null;
  busy: boolean;
}) {
  const t = useT(crmMessages);
  return (
    <Dialog open onClose={busy ? () => undefined : onClose} title={t(`tool.${tool}`)} description={t(`tool.${tool}.desc`)} footer={footer} error={error} size="md">
      <div className={styles.dialogBody}>{children}</div>
    </Dialog>
  );
}

function CloseButton({ onClose, disabled }: { onClose: () => void; disabled?: boolean }) {
  const t = useT(crmMessages);
  return (
    <Button onClick={onClose} disabled={disabled}>
      {t('tool.close')}
    </Button>
  );
}

function Summary({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className={styles.summary}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function KeyLine({ value }: { value: string }) {
  const t = useT(crmMessages);
  return (
    <p className={styles.key}>
      {t('tool.key')}: <span className="mono">{value}</span>
    </p>
  );
}

/** Service of the order picked in a dialog (the conversation's order until the agent picks another). */
function useDialogVertical(orderId: string, ctx: ToolContext): 'MARKET' | 'FOOD' | null {
  const order = useOrderDetail(orderId || null);
  if (order.data) return verticalOf(order.data.vertical);
  return orderId && orderId === ctx.orderId ? ctx.vertical : null;
}

// ================================================================================================
// Read-only checks
// ================================================================================================
function OrderCheckDialog({ ctx, onClose, tool, onSwitch }: DialogProps & { tool: 'check_cancellation' | 'get_delivery_tracking' | 'get_payment' | 'verify_duplicate_payment' }) {
  const t = useT(crmMessages);
  const call = useToolCall(ctx.conversationId);
  const [orderId, setOrderId] = useState(ctx.orderId ?? '');
  const [orderError, setOrderError] = useState<string | null>(null);
  const vertical = useDialogVertical(orderId, ctx);

  const run = () => {
    if (!orderId) {
      setOrderError(t('tool.needsOrder'));
      return;
    }
    setOrderError(null);
    void call.exec(tool, { order_id: orderId });
  };
  const res = call.response;
  const data = res?.data;

  return (
    <Frame
      tool={tool}
      onClose={onClose}
      error={call.error}
      busy={call.busy}
      footer={
        <>
          <CloseButton onClose={onClose} disabled={call.busy} />
          <Button variant="primary" icon="search" onClick={run} loading={call.busy}>
            {res ? t('tool.again') : t('tool.run')}
          </Button>
        </>
      }
    >
      <OrderSelect
        customerId={ctx.customerId}
        currentOrderId={ctx.orderId}
        value={orderId}
        onChange={(v) => {
          setOrderId(v);
          call.reset();
        }}
        error={orderError}
      />
      {res ? (
        <div className={styles.result} aria-live="polite">
          {res.ok ? null : <OutcomeBanner response={res} />}
          {res.ok && data && tool === 'check_cancellation' ? <CancellationView decision={data as unknown as CancellationDecision} vertical={vertical} /> : null}
          {res.ok && data && tool === 'get_delivery_tracking' ? <TrackingView data={data as unknown as DeliveryTracking} vertical={vertical} /> : null}
          {res.ok && data && tool === 'get_payment' ? <PaymentsView data={data as unknown as PaymentLookup} vertical={vertical} /> : null}
          {res.ok && data && tool === 'verify_duplicate_payment' ? (
            <DuplicateView
              data={data as unknown as DuplicateCheck}
              onReverse={
                ctx.can.refund && onSwitch
                  ? (paymentId, amount) => onSwitch('reverse_duplicate_payment', { paymentId, paymentAmount: amount, orderId })
                  : undefined
              }
            />
          ) : null}
        </div>
      ) : null}
    </Frame>
  );
}

function EligibilityCheckDialog({ ctx, onClose }: DialogProps) {
  const t = useT(crmMessages);
  const call = useToolCall(ctx.conversationId);
  const [orderId, setOrderId] = useState(ctx.orderId ?? '');
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [selection, setSelection] = useState<ClaimSelection>({});
  const [errors, setErrors] = useState<{ order?: string; reason?: string }>({});
  const vertical = useDialogVertical(orderId, ctx);
  const items = reason && isItemReason(reason) ? selectionToItems(selection) : [];

  const run = () => {
    const next = { order: orderId ? undefined : t('tool.needsOrder'), reason: reason ? undefined : t('validation.required') };
    setErrors(next);
    if (next.order || next.reason) return;
    void call.exec('check_refund_eligibility', { order_id: orderId, reason_code: reason, items: items.length ? items : undefined });
  };
  const res = call.response;
  return (
    <Frame
      tool="check_refund_eligibility"
      onClose={onClose}
      error={call.error}
      busy={call.busy}
      footer={
        <>
          <CloseButton onClose={onClose} disabled={call.busy} />
          <Button variant="primary" icon="search" onClick={run} loading={call.busy}>
            {res ? t('tool.again') : t('tool.run')}
          </Button>
        </>
      }
    >
      <OrderSelect
        customerId={ctx.customerId}
        currentOrderId={ctx.orderId}
        value={orderId}
        onChange={(v) => {
          setOrderId(v);
          setSelection({});
          call.reset();
        }}
        error={errors.order}
      />
      <ReasonSelect
        value={reason}
        vertical={vertical}
        onChange={(v) => {
          setReason(v);
          call.reset();
        }}
        error={errors.reason}
      />
      {orderId && reason && isItemReason(reason) ? (
        <ClaimItemsPicker
          orderId={orderId}
          value={selection}
          onChange={(next) => {
            setSelection(next);
            call.reset();
          }}
        />
      ) : null}
      {res ? (
        <div className={styles.result} aria-live="polite">
          {res.ok ? (
            <EligibilityView decision={res.data as unknown as RefundDecision} customerSentPhoto={ctx.customerSentPhoto} vertical={vertical} />
          ) : (
            <OutcomeBanner response={res} />
          )}
        </div>
      ) : null}
    </Frame>
  );
}

// ================================================================================================
// Actions that change data
// ================================================================================================
type Step = 'form' | 'confirm' | 'result';

function MoneyFooter({
  step,
  onClose,
  busy,
  onReview,
  reviewDisabled,
  onBack,
  onConfirm,
  confirmLabel,
  tone = 'primary',
  result,
}: {
  step: Step;
  onClose: () => void;
  busy: boolean;
  onReview: () => void;
  reviewDisabled?: boolean;
  onBack: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  result: ActionResponse | null;
}) {
  const t = useT(crmMessages);
  if (step === 'form') {
    return (
      <>
        <CloseButton onClose={onClose} disabled={busy} />
        <Button variant="primary" onClick={onReview} disabled={reviewDisabled || busy} iconEnd="chevron-right">
          {t('tool.review')}
        </Button>
      </>
    );
  }
  if (step === 'confirm') {
    return (
      <>
        <Button onClick={onBack} disabled={busy} icon="chevron-left">
          {t('tool.edit')}
        </Button>
        <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>
          {confirmLabel}
        </Button>
      </>
    );
  }
  return (
    <>
      {result && !result.ok && result.status !== 'error' ? (
        <Button onClick={onBack} icon="chevron-left">
          {t('tool.edit')}
        </Button>
      ) : null}
      <Button variant="primary" onClick={onClose}>
        {t('tool.close')}
      </Button>
    </>
  );
}

function RefundDialog({ ctx, onClose }: DialogProps) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const [key] = useState(newClientId);
  const check = useToolCall(ctx.conversationId);
  const act = useToolCall(ctx.conversationId);
  const [step, setStep] = useState<Step>('form');
  const [orderId, setOrderId] = useState(ctx.orderId ?? '');
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [selection, setSelection] = useState<ClaimSelection>({});
  const [amount, setAmount] = useState<number | null>(null);
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<{ order?: string; reason?: string; amount?: string; items?: string }>({});
  const order = useOrderDetail(orderId || null);
  const vertical = useDialogVertical(orderId, ctx);
  const itemReason = !!reason && isItemReason(reason);
  const items = itemReason ? selectionToItems(selection) : [];
  const itemLines = itemReason ? selectionSummary(selection, order.data?.items ?? []) : [];

  const decision = check.response?.ok ? (check.response.data as unknown as RefundDecision) : null;
  const needsItems = decision?.decision_code === 'NEEDS_ITEM_SELECTION';
  const canProceed = !!decision && (decision.eligible || ctx.can.override) && !needsItems;
  const maxHint = decision && decision.max_amount > 0 ? decision.max_amount : null;

  const runCheck = async () => {
    const next = {
      order: orderId ? undefined : t('tool.needsOrder'),
      reason: reason ? undefined : t('validation.required'),
      items: itemReason && (order.data?.items.length ?? 0) > 1 && items.length === 0 ? t('tool.needsItems') : undefined,
    };
    setErrors(next);
    if (next.order || next.reason || next.items) return;
    const res = await check.exec('check_refund_eligibility', { order_id: orderId, reason_code: reason, items: items.length ? items : undefined });
    if (res?.ok) {
      const d = res.data as unknown as RefundDecision;
      setAmount(d.max_amount > 0 ? d.max_amount : null);
    }
  };

  const resetCheck = () => {
    check.reset();
    setAmount(null);
  };

  const review = () => {
    const next: typeof errors = {};
    if (!amount || amount < 1) next.amount = t('field.amountInvalid');
    else if (decision && amount > decision.facts.order_total) next.amount = t('field.amountRange', { min: formatRupiah(1), max: formatRupiah(decision.facts.order_total) });
    if (needsItems) next.items = t('tool.needsItems');
    setErrors(next);
    if (Object.keys(next).length) return;
    setStep('confirm');
  };

  const submit = async () => {
    const res = await act.exec('create_refund_request', {
      order_id: orderId,
      reason_code: reason,
      items: items.length ? items : undefined,
      description: description.trim() || undefined,
      amount: amount ?? undefined,
      idempotency_key: key,
    });
    if (res) setStep('result');
  };

  const result = act.response;
  const resultData = result && (result.ok || result.status === 'duplicate') && 'refund_id' in result.data ? (result.data as unknown as RefundActionResult) : null;

  return (
    <Frame
      tool="create_refund_request"
      onClose={onClose}
      error={step === 'form' ? check.error : act.error}
      busy={check.busy || act.busy}
      footer={
        <MoneyFooter
          step={step}
          onClose={onClose}
          busy={act.busy}
          onReview={review}
          reviewDisabled={!canProceed}
          onBack={() => setStep('form')}
          onConfirm={() => void submit()}
          confirmLabel={t('tool.confirm.refund', { amount: formatRupiah(amount ?? 0) })}
          result={result}
        />
      }
    >
      {step === 'form' ? (
        <>
          <OrderSelect
            customerId={ctx.customerId}
            currentOrderId={ctx.orderId}
            value={orderId}
            onChange={(v) => {
              setOrderId(v);
              setSelection({});
              resetCheck();
            }}
            error={errors.order}
          />
          <ReasonSelect
            value={reason}
            vertical={vertical}
            onChange={(v) => {
              setReason(v);
              resetCheck();
            }}
            error={errors.reason}
          />
          {orderId && itemReason ? (
            <ClaimItemsPicker
              orderId={orderId}
              value={selection}
              onChange={(next) => {
                setSelection(next);
                resetCheck();
              }}
              error={errors.items}
            />
          ) : null}
          <div>
            <Button icon="search" onClick={() => void runCheck()} loading={check.busy}>
              {check.response ? t('tool.recheck') : t('tool.checkFirst')}
            </Button>
          </div>
          {!decision && !check.response ? <p className={styles.subtle}>{t('tool.checkRequired')}</p> : null}
          {check.response && !check.response.ok ? <OutcomeBanner response={check.response} /> : null}
          {decision ? <EligibilityView decision={decision} customerSentPhoto={ctx.customerSentPhoto} vertical={vertical} /> : null}
          {decision && needsItems ? <Notice tone="attention" icon="info">{t('tool.needsItems')}</Notice> : null}
          {canProceed ? (
            <>
              <AmountInput
                value={amount}
                onChange={setAmount}
                hint={maxHint ? t('field.amountRefundHint', { max: formatRupiah(maxHint) }) : undefined}
                error={errors.amount}
              />
              <TextArea label={t('field.description')} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} minRows={2} />
              {ctx.can.override ? (
                <Notice icon="shield">{t('tool.override')}</Notice>
              ) : (
                <Notice tone={amount && amount > AGENT_REFUND_LIMIT ? 'attention' : 'neutral'} icon="info">
                  {t('tool.agentLimit', { limit: formatRupiah(AGENT_REFUND_LIMIT) })}
                </Notice>
              )}
            </>
          ) : null}
        </>
      ) : null}
      {step === 'confirm' ? (
        <>
          <Summary
            rows={[
              [t('tool.summary.order'), <span className="mono">{orderId}</span>],
              [t('tool.summary.reason'), reason ? crm.refundReason(reason, vertical) : '-'],
              ...(itemLines.length
                ? ([
                    [
                      t('tool.summary.items'),
                      <ul className={styles.summaryLines}>
                        {itemLines.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>,
                    ],
                  ] as [string, ReactNode][])
                : []),
              [t('tool.summary.amount'), <Money amount={amount} />],
              ...(description.trim() ? ([[t('field.description'), description.trim()]] as [string, ReactNode][]) : []),
            ]}
          />
          <Notice tone="attention" icon="warning">
            {t('tool.irreversible')}
          </Notice>
          <KeyLine value={key} />
        </>
      ) : null}
      {step === 'result' && result ? (
        <div className={styles.result} aria-live="polite">
          <OutcomeBanner response={result} onRetry={() => void submit()} retrying={act.busy} />
          {resultData ? <RefundResultView data={resultData} /> : null}
        </div>
      ) : null}
    </Frame>
  );
}

function CancelDialog({ ctx, onClose }: DialogProps) {
  const t = useT(crmMessages);
  const check = useToolCall(ctx.conversationId);
  const act = useToolCall(ctx.conversationId);
  const [step, setStep] = useState<Step>('form');
  const [orderId, setOrderId] = useState(ctx.orderId ?? '');
  const [reason, setReason] = useState(() => t('field.cancelReasonDefault'));
  const [orderError, setOrderError] = useState<string | null>(null);
  const vertical = useDialogVertical(orderId, ctx);

  const decision = check.response?.ok ? (check.response.data as unknown as CancellationDecision) : null;
  const canProceed = !!decision && (decision.allowed || ctx.can.override || decision.decision_code === 'ALREADY_CANCELLED');

  const runCheck = () => {
    if (!orderId) {
      setOrderError(t('tool.needsOrder'));
      return;
    }
    setOrderError(null);
    void check.exec('check_cancellation', { order_id: orderId });
  };
  const submit = async () => {
    const res = await act.exec('cancel_order', { order_id: orderId, reason: reason.trim().slice(0, 255) || undefined });
    if (res) setStep('result');
  };
  const result = act.response;
  const done = result && (result.ok || result.status === 'duplicate') && 'order_id' in result.data ? (result.data as unknown as CancelResult) : null;
  const rejectedDecision = result?.status === 'rejected' && 'decision_code' in result.data ? (result.data as unknown as CancellationDecision) : null;

  return (
    <Frame
      tool="cancel_order"
      onClose={onClose}
      error={step === 'form' ? check.error : act.error}
      busy={check.busy || act.busy}
      footer={
        <MoneyFooter
          step={step}
          onClose={onClose}
          busy={act.busy}
          onReview={() => setStep('confirm')}
          reviewDisabled={!canProceed}
          onBack={() => setStep('form')}
          onConfirm={() => void submit()}
          confirmLabel={t('tool.confirm.cancel', { order: orderId })}
          tone="danger"
          result={result}
        />
      }
    >
      {step === 'form' ? (
        <>
          <OrderSelect
            customerId={ctx.customerId}
            currentOrderId={ctx.orderId}
            value={orderId}
            onChange={(v) => {
              setOrderId(v);
              check.reset();
            }}
            error={orderError}
          />
          <TextField label={t('field.cancelReason')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} />
          <div>
            <Button icon="search" onClick={runCheck} loading={check.busy}>
              {t('tool.check_cancellation')}
            </Button>
          </div>
          {check.response && !check.response.ok ? <OutcomeBanner response={check.response} /> : null}
          {decision ? <CancellationView decision={decision} vertical={vertical} /> : null}
          {decision && !decision.allowed && ctx.can.override ? <Notice icon="shield">{t('tool.override')}</Notice> : null}
        </>
      ) : null}
      {step === 'confirm' ? (
        <>
          <Summary
            rows={[
              [t('tool.summary.order'), <span className="mono">{orderId}</span>],
              [t('field.cancelReason'), reason.trim() || '-'],
              ...(decision ? ([[t('cancel.refundLabel'), <Money amount={decision.refund_amount} />]] as [string, ReactNode][]) : []),
            ]}
          />
          <Notice tone="attention" icon="warning">
            {t('tool.irreversible')}
          </Notice>
        </>
      ) : null}
      {step === 'result' && result ? (
        <div className={styles.result} aria-live="polite">
          <OutcomeBanner response={result} onRetry={() => void submit()} retrying={act.busy} />
          {done ? <CancelResultView data={done} /> : null}
          {rejectedDecision ? <CancellationView decision={rejectedDecision} vertical={vertical} /> : null}
        </div>
      ) : null}
    </Frame>
  );
}

function ReverseDialog({ ctx, onClose, preset }: DialogProps) {
  const t = useT(crmMessages);
  const check = useToolCall(ctx.conversationId);
  const act = useToolCall(ctx.conversationId);
  const [step, setStep] = useState<Step>('form');
  const [orderId, setOrderId] = useState(preset?.orderId ?? ctx.orderId ?? '');
  const [paymentId, setPaymentId] = useState(preset?.paymentId ?? '');
  const [orderError, setOrderError] = useState<string | null>(null);
  const dup = check.response?.ok ? (check.response.data as unknown as DuplicateCheck) : null;
  const choices = dup?.duplicates ?? (preset?.paymentId ? [{ payment_id: preset.paymentId, order_id: orderId, amount: preset.paymentAmount ?? 0, captured_at: null }] : []);
  const chosen = choices.find((c) => c.payment_id === paymentId);

  const runCheck = () => {
    if (!orderId) {
      setOrderError(t('tool.needsOrder'));
      return;
    }
    setOrderError(null);
    void check.exec('verify_duplicate_payment', { order_id: orderId });
  };
  const submit = async () => {
    const res = await act.exec('reverse_duplicate_payment', { payment_id: paymentId });
    if (res) setStep('result');
  };
  const result = act.response;
  const resultData = result && (result.ok || result.status === 'duplicate') && 'refund_id' in result.data ? (result.data as unknown as RefundActionResult) : null;

  return (
    <Frame
      tool="reverse_duplicate_payment"
      onClose={onClose}
      error={step === 'form' ? check.error : act.error}
      busy={check.busy || act.busy}
      footer={
        <MoneyFooter
          step={step}
          onClose={onClose}
          busy={act.busy}
          onReview={() => setStep('confirm')}
          reviewDisabled={!chosen}
          onBack={() => setStep('form')}
          onConfirm={() => void submit()}
          confirmLabel={t('tool.confirm.reverse', { amount: formatRupiah(chosen?.amount ?? 0) })}
          result={result}
        />
      }
    >
      {step === 'form' ? (
        <>
          <OrderSelect
            customerId={ctx.customerId}
            currentOrderId={ctx.orderId}
            value={orderId}
            onChange={(v) => {
              setOrderId(v);
              setPaymentId('');
              check.reset();
            }}
            error={orderError}
          />
          <div>
            <Button icon="search" onClick={runCheck} loading={check.busy}>
              {t('tool.verify_duplicate_payment')}
            </Button>
          </div>
          {check.response && !check.response.ok ? <OutcomeBanner response={check.response} /> : null}
          {dup && !dup.duplicate_found ? <DuplicateView data={dup} /> : null}
          {choices.length > 0 ? (
            <RadioGroup
              legend={t('field.payment')}
              value={paymentId}
              onChange={setPaymentId}
              options={choices.map((c) => ({ value: c.payment_id, label: `${c.payment_id}, ${formatRupiah(c.amount)}` }))}
            />
          ) : !dup ? (
            <p className={styles.subtle}>{t('tool.noDuplicates')}</p>
          ) : null}
        </>
      ) : null}
      {step === 'confirm' && chosen ? (
        <>
          <Summary
            rows={[
              [t('tool.summary.order'), <span className="mono">{orderId}</span>],
              [t('tool.summary.payment'), <span className="mono">{chosen.payment_id}</span>],
              [t('tool.summary.amount'), <Money amount={chosen.amount} />],
            ]}
          />
          <Notice tone="attention" icon="warning">
            {t('tool.irreversible')}
          </Notice>
        </>
      ) : null}
      {step === 'result' && result ? (
        <div className={styles.result} aria-live="polite">
          <OutcomeBanner response={result} onRetry={() => void submit()} retrying={act.busy} />
          {resultData ? <RefundResultView data={resultData} /> : null}
        </div>
      ) : null}
    </Frame>
  );
}

function ApproveDialog({ ctx, onClose }: DialogProps) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const act = useToolCall(ctx.conversationId);
  const pending = usePendingRefunds(true);
  const [step, setStep] = useState<Step>('form');
  const mine = (pending.data ?? []).filter((r) => r.conversation_id === ctx.conversationId);
  const [refundId, setRefundId] = useState('');
  const chosen = mine.find((r) => r.refund_id === refundId) ?? (mine.length === 1 ? mine[0] : undefined);
  const ownRequest = !!chosen && chosen.requested_by === ctx.meId;
  const overLimit = !!chosen && chosen.amount > APPROVAL_LIMIT;

  const submit = async () => {
    if (!chosen) return;
    const res = await act.exec('approve_refund', { refund_id: chosen.refund_id });
    if (res) setStep('result');
  };
  const result = act.response;
  const resultData = result && (result.ok || result.status === 'duplicate') && 'refund_id' in result.data ? (result.data as unknown as RefundActionResult) : null;

  return (
    <Frame
      tool="approve_refund"
      onClose={onClose}
      error={act.error}
      busy={act.busy}
      footer={
        <MoneyFooter
          step={step}
          onClose={onClose}
          busy={act.busy}
          onReview={() => setStep('confirm')}
          reviewDisabled={!chosen || ownRequest || overLimit}
          onBack={() => setStep('form')}
          onConfirm={() => void submit()}
          confirmLabel={t('tool.confirm.approve', { amount: formatRupiah(chosen?.amount ?? 0) })}
          result={result}
        />
      }
    >
      {step === 'form' ? (
        pending.isPending ? (
          <p className={styles.subtle}>{t('field.itemsLoading')}</p>
        ) : mine.length === 0 ? (
          <Notice icon="info">{t('tool.noPending')}</Notice>
        ) : (
          <>
            <RadioGroup
              legend={t('field.refund')}
              value={chosen?.refund_id ?? ''}
              onChange={setRefundId}
              options={mine.map((r) => ({
                value: r.refund_id,
                label: t('field.refundOption', { id: r.refund_id, amount: formatRupiah(r.amount) }),
                hint: `${r.order_id} · ${crm.refundReason(r.reason_code, r.order_id === ctx.orderId ? ctx.vertical : null)}${
                  r.items && r.items.length ? ` · ${r.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}` : ''
                }`,
              }))}
            />
            {ownRequest ? <Notice tone="attention" icon="lock">{t('tool.fourEyes')}</Notice> : null}
            {overLimit ? <Notice tone="danger" icon="warning">{t('approvals.overLimit', { limit: formatRupiah(APPROVAL_LIMIT) })}</Notice> : null}
          </>
        )
      ) : null}
      {step === 'confirm' && chosen ? (
        <>
          <Summary
            rows={[
              [t('tool.summary.refund'), <span className="mono">{chosen.refund_id}</span>],
              [t('tool.summary.order'), <span className="mono">{chosen.order_id}</span>],
              [t('tool.summary.reason'), crm.refundReason(chosen.reason_code, chosen.order_id === ctx.orderId ? ctx.vertical : null)],
              [t('tool.summary.amount'), <Money amount={chosen.amount} />],
            ]}
          />
          <Notice tone="attention" icon="warning">
            {t('tool.irreversible')}
          </Notice>
        </>
      ) : null}
      {step === 'result' && result ? (
        <div className={styles.result} aria-live="polite">
          <OutcomeBanner response={result} onRetry={() => void submit()} retrying={act.busy} />
          {resultData ? <RefundResultView data={resultData} /> : null}
        </div>
      ) : null}
    </Frame>
  );
}

function CompensationDialog({ ctx, onClose }: DialogProps) {
  const t = useT(crmMessages);
  const [key] = useState(newClientId);
  const act = useToolCall(ctx.conversationId);
  const [step, setStep] = useState<Step>('form');
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [orderId, setOrderId] = useState(ctx.orderId ?? '');
  const [errors, setErrors] = useState<{ amount?: string; reason?: string }>({});

  const review = () => {
    const next: typeof errors = {};
    if (!amount) next.amount = t('field.amountInvalid');
    else if (amount < COMPENSATION_MIN || amount > COMPENSATION_MAX)
      next.amount = t('field.amountRange', { min: formatRupiah(COMPENSATION_MIN), max: formatRupiah(COMPENSATION_MAX) });
    if (!reason.trim()) next.reason = t('validation.required');
    setErrors(next);
    if (Object.keys(next).length) return;
    setStep('confirm');
  };
  const submit = async () => {
    const res = await act.exec('create_compensation', {
      customer_id: ctx.customerId,
      order_id: orderId || undefined,
      amount: amount ?? undefined,
      reason: reason.trim().slice(0, 255),
      idempotency_key: key,
    });
    if (res) setStep('result');
  };
  const result = act.response;
  const resultData = result && (result.ok || result.status === 'duplicate') && 'compensation_id' in result.data ? (result.data as unknown as CompensationResult) : null;

  return (
    <Frame
      tool="create_compensation"
      onClose={onClose}
      error={act.error}
      busy={act.busy}
      footer={
        <MoneyFooter
          step={step}
          onClose={onClose}
          busy={act.busy}
          onReview={review}
          onBack={() => setStep('form')}
          onConfirm={() => void submit()}
          confirmLabel={t('tool.confirm.compensation', { amount: formatRupiah(amount ?? 0) })}
          result={result}
        />
      }
    >
      {step === 'form' ? (
        <>
          <AmountInput value={amount} onChange={setAmount} hint={t('field.amountCompHint')} error={errors.amount} />
          <TextField label={t('field.compReason')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} required error={errors.reason} />
          <OrderSelect customerId={ctx.customerId} currentOrderId={ctx.orderId} value={orderId} onChange={setOrderId} optional />
        </>
      ) : null}
      {step === 'confirm' ? (
        <>
          <Summary
            rows={[
              [t('tool.summary.customer'), <span className="mono">{ctx.customerId}</span>],
              [t('tool.summary.amount'), <Money amount={amount} />],
              [t('field.compReason'), reason.trim()],
              [t('tool.summary.order'), orderId ? <span className="mono">{orderId}</span> : t('field.orderNone')],
            ]}
          />
          <Notice tone="attention" icon="warning">
            {t('tool.irreversible')}
          </Notice>
          <KeyLine value={key} />
        </>
      ) : null}
      {step === 'result' && result ? (
        <div className={styles.result} aria-live="polite">
          <OutcomeBanner response={result} onRetry={() => void submit()} retrying={act.busy} />
          {resultData ? <CompensationResultView data={resultData} /> : null}
        </div>
      ) : null}
    </Frame>
  );
}

/** Opens the dialog of one tool (mounted only while open: every open starts fresh, with a new key). */
export function ToolDialog({ tool, ctx, onClose, preset, onSwitch }: DialogProps & { tool: ToolName }) {
  switch (tool) {
    case 'check_refund_eligibility':
      return <EligibilityCheckDialog ctx={ctx} onClose={onClose} />;
    case 'check_cancellation':
    case 'get_delivery_tracking':
    case 'get_payment':
    case 'verify_duplicate_payment':
      return <OrderCheckDialog ctx={ctx} onClose={onClose} tool={tool} onSwitch={onSwitch} />;
    case 'create_refund_request':
      return <RefundDialog ctx={ctx} onClose={onClose} />;
    case 'cancel_order':
      return <CancelDialog ctx={ctx} onClose={onClose} />;
    case 'reverse_duplicate_payment':
      return <ReverseDialog ctx={ctx} onClose={onClose} preset={preset} />;
    case 'approve_refund':
      return <ApproveDialog ctx={ctx} onClose={onClose} />;
    case 'create_compensation':
      return <CompensationDialog ctx={ctx} onClose={onClose} />;
    default:
      return null;
  }
}
