import { useId, useState } from 'react';
import type { ActivationOrigin } from '../../components/conversation';
import type { ChatAction, FeedbackRating, SuggestedAction } from '../../lib/api/types';
import { parseApiDate, useNow } from '../../lib/format';
import { useLang, useT, type Lang } from '../../lib/i18n';
import { Button, Icon, toast } from '../../ui';
import type { OutboxError } from './chatState';
import { chatMessages } from './i18n';
import styles from './MessageExtras.module.css';
import { CHAT_LIMITS } from './types';

type SelectItems = Extract<ChatAction, { type: 'select_items' }>;

/** Several `select_items` chips (one item each) merged into ONE action with up to 6 items (contract 2.2). */
export function mergeItemActions(actions: readonly SuggestedAction[], picked: readonly number[]): SuggestedAction | null {
  const chosen = picked
    .map((i) => actions[i])
    .filter((a): a is SuggestedAction & { action: SelectItems } => !!a && a.action.type === 'select_items')
    .slice(0, CHAT_LIMITS.maxItems);
  const first = chosen[0];
  if (!first) return null;
  const items = chosen.flatMap((a) => a.action.items);
  return {
    label: chosen.map((a) => a.label).join(', '),
    action: { type: 'select_items', items: [...new Set(items)].slice(0, CHAT_LIMITS.maxItems), intent: first.action.intent, order_id: first.action.order_id },
  };
}

export interface ItemPickerProps {
  actions: readonly SuggestedAction[];
  disabled: boolean;
  contentLang: Lang;
  onSend: (merged: SuggestedAction, origin: ActivationOrigin) => void;
}

/** "Which item?" as a multi-select: toggle one or more items, then send them as one answer. */
export function ItemPicker({ actions, disabled, contentLang, onSend }: ItemPickerProps) {
  const t = useT(chatMessages);
  const { lang } = useLang();
  const [picked, setPicked] = useState<number[]>([]);
  const [sent, setSent] = useState(false);
  const legendId = useId();
  const off = disabled || sent;
  const toggle = (i: number) =>
    setPicked((current) =>
      current.includes(i) ? current.filter((x) => x !== i) : current.length >= CHAT_LIMITS.maxItems ? current : [...current, i],
    );
  const labelLang = contentLang !== lang ? contentLang : undefined;
  return (
    <div className={styles.picker} role="group" aria-labelledby={legendId}>
      <p className={styles.pickerLegend} id={legendId}>
        {t('items.legend')}
      </p>
      <div className={styles.pickerItems}>
        {actions.map((a, i) => {
          const on = picked.includes(i);
          return (
            <button
              key={`${a.label}-${i}`}
              type="button"
              className={[styles.item, on ? styles.itemOn : ''].join(' ')}
              aria-pressed={on}
              disabled={off}
              onClick={() => toggle(i)}
            >
              <span className={styles.check} aria-hidden="true">
                {on ? <Icon name="check" size={14} strokeWidth={2.5} /> : null}
              </span>
              <span lang={labelLang}>{a.label}</span>
            </button>
          );
        })}
      </div>
      <div className={styles.pickerFooter}>
        <Button
          variant="primary"
          size="sm"
          icon="send"
          disabled={off || picked.length === 0}
          onClick={(event) => {
            const merged = mergeItemActions(actions, picked);
            if (!merged) return;
            setSent(true);
            onSend(merged, { viaKeyboard: event.detail === 0 });
          }}
        >
          {t('items.send', { count: picked.length })}
        </Button>
      </div>
    </div>
  );
}

/** Countdown on the cancel confirmation (pending_action.expires_at, 10 minutes). */
export function CancelCountdown({ expiresAt }: { expiresAt: string }) {
  const t = useT(chatMessages);
  const now = useNow(1000);
  const left = Math.max(0, parseApiDate(expiresAt).getTime() - now);
  if (left <= 0) {
    return (
      <p className={styles.countdown}>
        <Icon name="clock" size={16} />
        {t('pending.cancelExpired')}
      </p>
    );
  }
  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);
  return (
    <p className={styles.countdown}>
      <Icon name="clock" size={16} />
      {t('pending.cancelCountdown', { time: `${minutes}:${String(seconds).padStart(2, '0')}` })}
    </p>
  );
}

export interface FeedbackButtonsProps {
  messageId: string;
  rating: FeedbackRating | null;
  onRate: (messageId: string, rating: FeedbackRating) => Promise<void>;
}

/** Helpful / not helpful on an AI answer; shows that the rating is saved, and it can be changed. */
export function FeedbackButtons({ messageId, rating, onRate }: FeedbackButtonsProps) {
  const t = useT(chatMessages);
  const [busy, setBusy] = useState(false);
  const rate = (value: FeedbackRating) => {
    if (busy || value === rating) return;
    setBusy(true);
    onRate(messageId, value)
      .catch(() => toast.error(t('feedback.error')))
      .finally(() => setBusy(false));
  };
  return (
    <div className={styles.feedback} role="group" aria-label={t('feedback.question')}>
      {rating ? (
        <span className={styles.feedbackThanks} role="status">
          {rating === 'up' ? t('feedback.thanksUp') : t('feedback.thanksDown')}
        </span>
      ) : (
        <span className={styles.feedbackQuestion} aria-hidden="true">
          {t('feedback.question')}
        </span>
      )}
      <button
        type="button"
        className={[styles.thumb, rating === 'up' ? styles.thumbOn : ''].join(' ')}
        aria-pressed={rating === 'up'}
        aria-label={t('feedback.up')}
        title={t('feedback.up')}
        disabled={busy}
        onClick={() => rate('up')}
      >
        <Icon name="thumbs-up" size={16} />
      </button>
      <button
        type="button"
        className={[styles.thumb, rating === 'down' ? styles.thumbOn : ''].join(' ')}
        aria-pressed={rating === 'down'}
        aria-label={t('feedback.down')}
        title={t('feedback.down')}
        disabled={busy}
        onClick={() => rate('down')}
      >
        <Icon name="thumbs-down" size={16} />
      </button>
    </div>
  );
}

/** Why a customer message did not go out, and a way to drop it. */
export function FailedNote({ reason, onDiscard }: { reason: OutboxError | 'server'; onDiscard?: () => void }) {
  const t = useT(chatMessages);
  const text =
    reason === 'server'
      ? t('failed.server')
      : reason === 'rate_limited'
        ? t('failed.rate_limited')
        : reason === 'network'
          ? t('failed.network')
          : reason === 'not_found'
            ? t('failed.not_found')
            : t('failed.rejected');
  return (
    <div className={styles.failed}>
      <span>{text}</span>
      {onDiscard ? (
        <button type="button" className={styles.discard} onClick={onDiscard}>
          {t('failed.discard')}
        </button>
      ) : null}
    </div>
  );
}
