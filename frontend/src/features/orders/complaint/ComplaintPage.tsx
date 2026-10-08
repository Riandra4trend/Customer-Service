import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { CustomerIcon, type CustomerIconName } from '../../../app/shell/customerIcons';
import { useCustomerShellLayout } from '../../../app/shell/customerShellLayout';
import { buildClaimSummary } from '../../../components/conversation/claimSummary';
import { describeError, isApiError } from '../../../lib/api';
import { useDocumentTitle } from '../../../lib/documentTitle';
import type { ClaimAction, OrderDetail, RefundReason } from '../../../lib/api/types';
import { useAuth } from '../../../lib/auth';
import { formatDateTime, formatRupiah, useNow } from '../../../lib/format';
import { commonMessages, translate, useLabels, useLang, useT, type Lang } from '../../../lib/i18n';
import { Button, EmptyState, ErrorState, IconButton, LinkButton, Money, Skeleton, Spinner } from '../../../ui';
import { openSession, postMessage, uploadAttachment } from '../../chat/api';
import { validateFiles } from '../../chat/attachments';
import { newClientMessageId } from '../../chat/ids';
import { writeStoredConversation } from '../../chat/storage';
import { shopKeys, useOrderDetail } from '../api';
import { ordersMessages, type OrdersMessageKey } from '../i18n';
import { ItemTile } from '../ItemTile';
import { helpPath, orderPath } from '../OrderActions';
import { StoreName } from '../OrderBits';
import styles from './Complaint.module.css';
import {
  estimateRefund,
  MAX_PHOTOS,
  normalizeSelection,
  NOTE_MAX,
  photoRequired,
  reasonDeadline,
  reasonOptions,
  refundMethodFor,
  reviewPath,
  validateStep,
  wizardSteps,
  type ClaimSelection,
  type WizardStep,
} from './complaintRules';

const REASON_ICON: Record<RefundReason, CustomerIconName> = {
  WRONG_ITEM: 'refresh',
  MISSING_ITEM: 'package',
  DAMAGED_ITEM: 'warning',
  NOT_AS_DESCRIBED: 'info',
  NOT_RECEIVED: 'truck',
};

interface Photo {
  key: string;
  file: File;
  url: string;
}

let photoCounter = 0;

/** Reason label in a given language (the claim text is written in the conversation's language). */
function reasonIn(reason: RefundReason, vertical: string, lang: Lang): string {
  const food = `refundReason.FOOD.${reason}` as const;
  const key = vertical === 'FOOD' && Object.prototype.hasOwnProperty.call(commonMessages.id, food) ? food : (`refundReason.${reason}` as const);
  return translate(commonMessages, key, undefined, lang);
}

/**
 * Complaint wizard at /orders/:orderId/complaint (a full-screen sheet on phones): reason, items + quantities
 * (skipped for "not received"), photos + note, review with the estimated refund. Submitting opens a fresh help
 * conversation, uploads the photos there and sends ONE `claim` message; the AI answers it right away (refund card
 * or "ditinjau tim CS"), so the customer lands in /help?conversation=<id>.
 */
export function ComplaintPage() {
  useCustomerShellLayout('fill', { phoneTopBar: false, phoneNav: false });
  const { orderId = '' } = useParams();
  const t = useT(ordersMessages);
  useDocumentTitle(`${t('wizard.title')} ${orderId.toUpperCase()}`);
  const detail = useOrderDetail(orderId);
  return (
    <div className={styles.frame}>
      {detail.isPending ? (
        <div className={styles.sheet} aria-busy="true">
          <div className={styles.loading}>
            <Skeleton width="50%" height={22} />
            <Skeleton height={72} radius="md" />
            <Skeleton height={72} radius="md" />
          </div>
        </div>
      ) : detail.isError ? (
        <div className={styles.sheet}>
          <div className={styles.loading}>
            <h1 className={styles.title}>{t('wizard.title')}</h1>
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          </div>
        </div>
      ) : (
        <Wizard order={detail.data} />
      )}
    </div>
  );
}

function Wizard({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const now = useNow(30_000);
  const options = useMemo(() => reasonOptions(order, now), [order, now]);
  const preset = params.get('reason') as RefundReason | null;
  const [reason, setReason] = useState<RefundReason | null>(() => (preset && options.some((o) => o.reason === preset && o.available) ? preset : null));
  const [selection, setSelection] = useState<ClaimSelection>(() => {
    // One claimable line: pre-select it (nothing to choose).
    const lines = order.items.filter((i) => i.claimable_quantity > 0);
    return lines.length === 1 && lines[0] ? { [lines[0].item_id]: 1 } : {};
  });
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [stepIndex, setStepIndex] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState<null | { stage: 'session' | 'upload' | 'message'; done: number; total: number }>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  const steps = wizardSteps(reason);
  const step: WizardStep = steps[Math.min(stepIndex, steps.length - 1)] ?? 'reason';
  const food = order.vertical === 'FOOD';
  const amount = reason ? estimateRefund(order, reason, selection) : 0;
  const needPhoto = reason ? photoRequired(order, reason, amount) : false;
  const validation = validateStep(step, { order, reason, selection, photos: photos.length, note });
  const anyAvailable = options.some((o) => o.available);

  // Photos: previews are local object URLs until submit; free them when leaving.
  const photosRef = useRef(photos);
  useEffect(() => {
    photosRef.current = photos;
  });
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  // Each step change moves focus to its heading (screen readers hear the new step).
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  if (!anyAvailable) {
    return (
      <div className={styles.sheet}>
        <div className={styles.loading}>
          <h1 className={styles.title}>{t('wizard.title')}</h1>
          <EmptyState
            icon="clock"
            title={t('wizard.unavailable.title')}
            body={t('wizard.unavailable.body', { id: order.order_id })}
            action={
              <div className={styles.inlineActions}>
                <LinkButton to={orderPath(order.order_id)} variant="secondary">
                  {t('detail.title')}
                </LinkButton>
                <LinkButton to={helpPath(order.order_id)} variant="primary" icon={<CustomerIcon name="help" size={18} />}>
                  {t('action.askCs')}
                </LinkButton>
              </div>
            }
          />
        </div>
      </div>
    );
  }

  const addFiles = (files: readonly File[]) => {
    const { accepted, rejected } = validateFiles(files, photos.length);
    const first = rejected[0];
    setPhotoError(
      first ? (first.reason === 'count' ? t('evidence.error.count') : t(first.reason === 'size' ? 'evidence.error.size' : 'evidence.error.type', { name: first.file.name })) : null,
    );
    if (accepted.length === 0) return;
    setPhotos((list) => [
      ...list,
      ...accepted.map((file) => {
        photoCounter += 1;
        return { key: `p${photoCounter}`, file, url: URL.createObjectURL(file) };
      }),
    ]);
  };
  const removePhoto = (key: string) =>
    setPhotos((list) => {
      const gone = list.find((p) => p.key === key);
      if (gone) URL.revokeObjectURL(gone.url);
      return list.filter((p) => p.key !== key);
    });

  const next = () => {
    if (!validation.ok) {
      setShowErrors(true);
      return;
    }
    setShowErrors(false);
    setStepIndex((i) => Math.min(i + 1, steps.length - 1));
  };
  const back = () => {
    setShowErrors(false);
    if (stepIndex === 0) void navigate(orderPath(order.order_id));
    else setStepIndex((i) => i - 1);
  };

  const submit = async () => {
    if (!reason || submitting) return;
    setSubmitError(null);
    const chosen = normalizeSelection(order, selection);
    const items = reason === 'NOT_RECEIVED' ? [] : order.items.filter((i) => chosen[i.item_id]).map((i) => ({ item: i, quantity: chosen[i.item_id] ?? 1 }));
    try {
      setSubmitting({ stage: 'session', done: 0, total: photos.length });
      const session = await openSession({ fresh: true });
      const conversationId = session.conversation.id;
      const contentLang: Lang = session.conversation.language === 'en' ? 'en' : 'id';
      const attachmentIds: string[] = [];
      for (const [index, photo] of photos.entries()) {
        setSubmitting({ stage: 'upload', done: index, total: photos.length });
        try {
          const ref = await uploadAttachment(conversationId, photo.file);
          attachmentIds.push(ref.id);
        } catch (error) {
          throw new Error(t('submit.uploadError', { name: photo.file.name }) + (isApiError(error) ? ` (${describeError(error, lang)})` : ''));
        }
      }
      setSubmitting({ stage: 'message', done: photos.length, total: photos.length });
      const action: ClaimAction = {
        type: 'claim',
        order_id: order.order_id,
        reason,
        ...(reason === 'NOT_RECEIVED' ? {} : { items: items.map(({ item, quantity }) => ({ item_id: item.item_id, quantity })) }),
        ...(note.trim() ? { note: note.trim().slice(0, NOTE_MAX) } : {}),
      };
      const content = buildClaimSummary(
        {
          orderId: order.order_id,
          reason: reasonIn(reason, order.vertical, contentLang),
          lines: items.map(({ item, quantity }) => ({ name: item.variant ? `${item.name} (${item.variant})` : item.name, quantity })),
          note: note.trim() || null,
        },
        contentLang,
      );
      await postMessage({ conversation_id: conversationId, client_message_id: newClientMessageId(), content, action, attachment_ids: attachmentIds });
      writeStoredConversation(user?.customer_id ?? user?.id ?? 'anon', conversationId);
      void queryClient.invalidateQueries({ queryKey: shopKeys.all });
      void queryClient.invalidateQueries({ queryKey: ['chat'] });
      void navigate(`/help?conversation=${encodeURIComponent(conversationId)}`, { replace: true });
    } catch (error) {
      setSubmitting(null);
      const reasonText = isApiError(error) ? describeError(error, lang) : error instanceof Error ? error.message : String(error);
      setSubmitError(t('submit.error', { reason: reasonText }));
    }
  };

  const stepName = (s: WizardStep) => t(s === 'items' && food ? 'wizard.stepName.itemsFood' : (`wizard.stepName.${s}` as OrdersMessageKey));
  const last = stepIndex >= steps.length - 1;

  return (
    <form
      className={styles.sheet}
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (last) void submit();
        else next();
      }}
      noValidate
    >
      <header className={styles.head}>
        <div className={styles.headTop}>
          <div className={styles.headText}>
            <h1 id={titleId} className={styles.title}>
              {t('wizard.title')}
            </h1>
            <p className={styles.subtitle}>{t('wizard.subtitle', { id: order.order_id, store: order.store.name })}</p>
          </div>
          <IconButton label={t('wizard.close')} icon="close" onClick={() => void navigate(orderPath(order.order_id))} tooltip={false} />
        </div>
        <ol className={styles.progress} aria-label={t('wizard.step', { current: stepIndex + 1, total: steps.length })}>
          {steps.map((s, i) => (
            <li key={s} className={[styles.progressStep, i < stepIndex ? styles.progressDone : i === stepIndex ? styles.progressCurrent : ''].join(' ')} aria-current={i === stepIndex ? 'step' : undefined}>
              <span className={styles.progressBar} aria-hidden="true" />
              <span className={styles.progressLabel}>{stepName(s)}</span>
            </li>
          ))}
        </ol>
      </header>

      <div className={styles.body}>
        <h2 ref={headingRef} tabIndex={-1} className={styles.stepTitle}>
          <span className={styles.stepCounter}>{t('wizard.step', { current: stepIndex + 1, total: steps.length })}</span>
          {step === 'reason'
            ? t('reason.legend')
            : step === 'items'
              ? t(food ? 'items.legendFood' : 'items.legend')
              : step === 'evidence'
                ? needPhoto
                  ? t('evidence.photosRequired')
                  : t('evidence.photos')
                : t('review.title')}
        </h2>

        {step === 'reason' ? (
          <fieldset className={styles.fieldset}>
            <legend className="visually-hidden">{t('reason.legend')}</legend>
            <div className={styles.reasons}>
              {options.map((o) => {
                const hintKey = (food ? `reason.hint.FOOD.${o.reason}` : `reason.hint.${o.reason}`) as OrdersMessageKey;
                const status = o.available
                  ? o.deadline
                    ? t('reason.until', { date: formatDateTime(o.deadline, lang) })
                    : null
                  : o.blockedBy === 'window_closed' && o.deadline
                    ? t('reason.blocked.window_closed', { date: formatDateTime(o.deadline, lang) })
                    : t(`reason.blocked.${o.blockedBy ?? 'not_allowed'}` as OrdersMessageKey);
                return (
                  <label key={o.reason} className={[styles.reason, o.available ? '' : styles.reasonDisabled].join(' ')}>
                    <input
                      type="radio"
                      name="reason"
                      value={o.reason}
                      checked={reason === o.reason}
                      disabled={!o.available}
                      onChange={() => {
                        setReason(o.reason);
                        setShowErrors(false);
                      }}
                    />
                    <span className={styles.reasonIcon} aria-hidden="true">
                      <CustomerIcon name={REASON_ICON[o.reason]} size={20} />
                    </span>
                    <span className={styles.reasonText}>
                      <span className={styles.reasonLabel}>{labels.refundReason(o.reason, order.vertical)}</span>
                      <span className={styles.reasonHint}>{t(hintKey)}</span>
                      {status ? <span className={o.available ? styles.reasonWindow : styles.reasonBlocked}>{status}</span> : null}
                    </span>
                    <span className={styles.radioMark} aria-hidden="true" />
                  </label>
                );
              })}
            </div>
            {showErrors && validation.error === 'reason' ? <FieldError>{t('reason.legend')}</FieldError> : null}
          </fieldset>
        ) : null}

        {step === 'items' ? (
          <fieldset className={styles.fieldset}>
            <legend className="visually-hidden">{t(food ? 'items.legendFood' : 'items.legend')}</legend>
            <p className={styles.hint}>{t('items.hint')}</p>
            <ul className={styles.itemList}>
              {order.items.map((item) => {
                const qty = selection[item.item_id] ?? 0;
                const selected = qty > 0;
                const disabled = item.claimable_quantity <= 0;
                const setQty = (q: number) =>
                  setSelection((s) => {
                    const nextSel = { ...s };
                    if (q <= 0) delete nextSel[item.item_id];
                    else nextSel[item.item_id] = Math.min(item.claimable_quantity, q);
                    return nextSel;
                  });
                return (
                  <li key={item.item_id} className={[styles.itemRow, selected ? styles.itemSelected : '', disabled ? styles.itemDisabled : ''].join(' ')}>
                    <label className={styles.itemPick}>
                      <input type="checkbox" checked={selected} disabled={disabled} onChange={(e) => setQty(e.target.checked ? 1 : 0)} aria-label={t('items.select', { name: item.name })} />
                      <ItemTile category={item.category} name={item.name} vertical={order.vertical} size="sm" />
                      <span className={styles.itemText}>
                        <span className={styles.itemName}>{item.name}</span>
                        {item.variant ? <span className={styles.itemSub}>{item.variant}</span> : null}
                        <span className={styles.itemSub}>
                          {disabled ? t('items.alreadyClaimed') : t('items.unitPrice', { price: formatRupiah(item.unit_price) })}
                        </span>
                      </span>
                    </label>
                    {selected ? (
                      <div className={styles.stepper} role="group" aria-label={t('items.quantity', { name: item.name })}>
                        <IconButton
                          size="sm"
                          icon={<CustomerIcon name="minus" size={16} />}
                          label={t('items.decrease', { name: item.name })}
                          onClick={() => setQty(qty - 1)}
                          tooltip={false}
                        />
                        <output className={styles.qty} aria-live="polite">
                          {qty}
                        </output>
                        <IconButton
                          size="sm"
                          icon={<CustomerIcon name="plus" size={16} />}
                          label={t('items.increase', { name: item.name })}
                          onClick={() => setQty(qty + 1)}
                          disabled={qty >= item.claimable_quantity}
                          tooltip={false}
                        />
                        <span className={styles.qtyOf}>{t('items.of', { count: item.claimable_quantity })}</span>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {showErrors && validation.error === 'items' ? <FieldError>{t('items.error')}</FieldError> : null}
            <EstimateBar amount={amount} />
          </fieldset>
        ) : null}

        {step === 'evidence' && reason ? (
          <div className={styles.evidence}>
            <p className={needPhoto ? styles.ruleRequired : styles.hint}>
              {reason === 'NOT_RECEIVED'
                ? t('evidence.photoNotNeeded')
                : needPhoto
                  ? t(food ? 'evidence.photoRuleFood' : 'evidence.photoRule', { limit: formatRupiah(order.policy.photo_required_above) })
                  : t('evidence.photoNotNeeded')}
            </p>
            <PhotoPicker photos={photos} onAdd={addFiles} onRemove={removePhoto} error={photoError ?? (showErrors && validation.error === 'photo' ? t('evidence.error.photo') : null)} />
            <NoteField value={note} onChange={setNote} invalid={showErrors && validation.error === 'note'} />
          </div>
        ) : null}

        {step === 'review' && reason ? (
          <Review order={order} reason={reason} selection={selection} photos={photos} note={note} amount={amount} />
        ) : null}

        {submitError ? (
          <p className={styles.submitError} role="alert">
            <CustomerIcon name="warning" size={18} />
            {submitError}
          </p>
        ) : null}
      </div>

      <footer className={styles.foot}>
        {step !== 'reason' && reason ? (
          <span className={styles.footEstimate}>
            <span className={styles.footEstimateLabel}>{t('review.estimate')}</span>
            <Money amount={amount} className={styles.footEstimateValue} />
          </span>
        ) : (
          <span />
        )}
        <div className={styles.footButtons}>
          <Button type="button" variant="secondary" onClick={back} disabled={!!submitting}>
            {t('wizard.back')}
          </Button>
          {last ? (
            <Button type="submit" variant="primary" icon="send" loading={!!submitting}>
              {submitting ? t('wizard.submitting') : t('wizard.submit')}
            </Button>
          ) : (
            <Button type="submit" variant="primary" iconEnd="chevron-right">
              {t('wizard.next')}
            </Button>
          )}
        </div>
        {submitting ? (
          <span className={styles.progressNote} role="status">
            <Spinner size={14} />
            {submitting.stage === 'upload' ? `${submitting.done + 1}/${submitting.total}` : null}
          </span>
        ) : null}
      </footer>
    </form>
  );
}

function FieldError({ children }: { children: ReactNode }) {
  return (
    <p className={styles.fieldError} role="alert">
      <CustomerIcon name="warning" size={16} />
      {children}
    </p>
  );
}

function EstimateBar({ amount }: { amount: number }) {
  const t = useT(ordersMessages);
  return (
    <p className={styles.estimate}>
      <span>{t('review.estimate')}</span>
      <Money amount={amount} className={styles.estimateValue} />
    </p>
  );
}

function PhotoPicker({ photos, onAdd, onRemove, error }: { photos: Photo[]; onAdd: (files: File[]) => void; onRemove: (key: string) => void; error: string | null }) {
  const t = useT(ordersMessages);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  return (
    <div className={styles.photos}>
      <div className={styles.photoGrid}>
        {photos.map((p) => (
          <figure key={p.key} className={styles.photo}>
            <img src={p.url} alt={p.file.name} />
            <IconButton size="sm" icon="close" label={t('evidence.remove', { name: p.file.name })} onClick={() => onRemove(p.key)} className={styles.photoRemove} tooltip={false} />
          </figure>
        ))}
        {photos.length < MAX_PHOTOS ? (
          <button type="button" className={styles.addPhoto} onClick={() => inputRef.current?.click()} aria-describedby={`${inputId}-count`}>
            <CustomerIcon name="camera" size={24} />
            <span>{t('evidence.add')}</span>
          </button>
        ) : null}
      </div>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onAdd(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <span id={`${inputId}-count`} className={styles.hint}>
        {t('evidence.count', { count: photos.length, max: MAX_PHOTOS })}
      </span>
      {error ? <FieldError>{error}</FieldError> : null}
    </div>
  );
}

function NoteField({ value, onChange, invalid }: { value: string; onChange: (v: string) => void; invalid: boolean }) {
  const t = useT(ordersMessages);
  const id = useId();
  return (
    <div className={styles.note}>
      <label htmlFor={id} className={styles.noteLabel}>
        {t('evidence.note')}
      </label>
      <span id={`${id}-hint`} className={styles.hint}>
        {t('evidence.noteHint', { max: NOTE_MAX })}
      </span>
      <textarea
        id={id}
        className={styles.textarea}
        value={value}
        rows={3}
        placeholder={t('evidence.notePlaceholder')}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-hint ${id}-count`}
        aria-invalid={invalid || value.length > NOTE_MAX || undefined}
      />
      <span id={`${id}-count`} className={value.length > NOTE_MAX ? styles.fieldError : styles.counter}>
        {value.length > NOTE_MAX ? t('evidence.noteTooLong', { max: NOTE_MAX }) : `${value.length}/${NOTE_MAX}`}
      </span>
    </div>
  );
}

function Review({
  order,
  reason,
  selection,
  photos,
  note,
  amount,
}: {
  order: OrderDetail;
  reason: RefundReason;
  selection: ClaimSelection;
  photos: Photo[];
  note: string;
  amount: number;
}) {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const food = order.vertical === 'FOOD';
  const chosen = normalizeSelection(order, selection);
  const path = reviewPath(order, amount);
  const deadline = reasonDeadline(order, reason);
  const policy = order.policy;
  const hours = (h: number) => (h % 24 === 0 ? t('duration.days', { count: h / 24 }) : t('duration.hours', { count: h }));
  const itemHours = policy.claim_window_hours?.[reason === 'NOT_RECEIVED' ? 'WRONG_ITEM' : reason] ?? policy.complaint_window_days * 24;
  const nrHours = policy.claim_window_hours?.NOT_RECEIVED ?? policy.not_received_window_days * 24;
  return (
    <div className={styles.review}>
      <section className={styles.reviewCard} aria-label={t('review.title')}>
        <div className={styles.reviewStore}>
          <StoreName name={order.store.name} badge={order.store.badge} vertical={order.vertical} />
          <span className="mono">{order.order_id}</span>
        </div>
        <dl className={styles.reviewDl}>
          <dt>{t('review.reason')}</dt>
          <dd>{labels.refundReason(reason, order.vertical)}</dd>
          <dt>{t(food ? 'review.itemsFood' : 'review.items')}</dt>
          <dd>
            {reason === 'NOT_RECEIVED' ? (
              t('review.wholeOrder')
            ) : (
              <ul className={styles.reviewItems}>
                {order.items
                  .filter((i) => chosen[i.item_id])
                  .map((i) => (
                    <li key={i.item_id}>
                      <span>
                        {i.name}
                        {i.variant ? <span className={styles.itemSub}> · {i.variant}</span> : null} ×{chosen[i.item_id]}
                      </span>
                      <Money amount={i.unit_price * (chosen[i.item_id] ?? 0)} />
                    </li>
                  ))}
              </ul>
            )}
          </dd>
          <dt>{t('review.photos')}</dt>
          <dd>
            {photos.length > 0 ? (
              <span className={styles.reviewPhotos}>
                {photos.map((p) => (
                  <img key={p.key} src={p.url} alt={p.file.name} />
                ))}
              </span>
            ) : (
              t('review.noPhotos')
            )}
          </dd>
          {note.trim() ? (
            <>
              <dt>{t('review.note')}</dt>
              <dd className={styles.reviewNote}>{note.trim()}</dd>
            </>
          ) : null}
        </dl>
      </section>
      <section className={styles.estimateCard} aria-label={t('review.estimate')}>
        <p className={styles.estimateRow}>
          <span>{t('review.estimate')}</span>
          <Money amount={amount} className={styles.estimateBig} />
        </p>
        <p className={styles.estimateRow}>
          <span>{t('review.method')}</span>
          <span>
            {refundMethodFor(order) === 'WALLET_CREDIT' ? labels.refundMethod('WALLET_CREDIT') : `${labels.refundMethod('ORIGINAL_PAYMENT')} (${labels.paymentMethod(order.payment_method, order.vertical)})`}
          </span>
        </p>
        <p className={path === 'instant' ? styles.pathInstant : styles.pathReview}>
          <CustomerIcon name={path === 'instant' ? 'check' : 'headset'} size={16} />
          {t(path === 'instant' ? 'review.instant' : 'review.review', { limit: formatRupiah(policy.auto_approve_limit) })}
        </p>
      </section>
      <p className={styles.hint}>
        {t('review.policy', { policy: policy.label ?? `v${policy.version}`, items: hours(itemHours), notReceived: hours(nrHours) })}
        {deadline ? ` ${t('review.window', { date: formatDateTime(deadline, lang) })}` : null}
      </p>
      <p className={styles.hint}>{t('review.next')}</p>
      <p className={styles.hint}>
        <Link to={orderPath(order.order_id)}>{t('detail.title')}</Link>
      </p>
    </div>
  );
}
