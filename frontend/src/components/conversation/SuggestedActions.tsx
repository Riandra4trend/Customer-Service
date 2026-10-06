import { useState } from 'react';
import type { SuggestedAction } from '../../lib/api/types';
import { useLang, type Lang } from '../../lib/i18n';
import { Icon, type IconName } from '../../ui';
import styles from './Conversation.module.css';

/** How a control was activated: Enter or Space on a button fires a click whose `detail` is 0. */
export interface ActivationOrigin {
  viaKeyboard: boolean;
}

export interface SuggestedActionsProps {
  actions: readonly SuggestedAction[];
  /**
   * Send the action verbatim (content = action.text for reply, else the label; new client_message_id per click).
   * `origin` tells whether the chip was activated from the keyboard (the chat then moves focus to its composer).
   * Return the send promise: when it rejects, the chips are enabled again so the customer can retry.
   */
  onAction: (action: SuggestedAction, origin: ActivationOrigin) => void | Promise<unknown>;
  /** Disable all (older AI messages, conversation not AI_ACTIVE, expired pending action...). */
  disabled?: boolean;
  /**
   * Controlled pressed chip (index into `actions`, null = none): pass it when the chat tracks the send itself
   * (e.g. clear it when the send fails). Leave undefined to let the component track the click.
   */
  pendingIndex?: number | null;
  /** Changing this value re-enables the chips (uncontrolled mode), e.g. after a failed WebSocket send. */
  resetKey?: unknown;
  /** Staff and read-only views render nothing (customers are the only ones who can act on these). */
  viewer?: 'customer' | 'staff';
  readOnly?: boolean;
  /** Accessible group label, e.g. "Pilihan balasan". */
  label?: string;
  /** Language of the labels (they come from the AI in the conversation language). */
  contentLang?: Lang;
}

function iconFor(action: SuggestedAction): IconName | null {
  switch (action.action.type) {
    case 'handoff':
      return 'headset';
    case 'select_order':
      return 'bag';
    case 'confirm':
      return 'check';
    default:
      return null;
  }
}

/** Quick-reply buttons from `suggested_actions`. A click disables the set immediately (no double submit). */
export function SuggestedActions({
  actions,
  onAction,
  disabled,
  pendingIndex,
  resetKey,
  viewer = 'customer',
  readOnly,
  label,
  contentLang,
}: SuggestedActionsProps) {
  const { lang } = useLang();
  const [clicked, setClicked] = useState<number | null>(null);
  const [seenResetKey, setSeenResetKey] = useState(resetKey);
  if (!Object.is(seenResetKey, resetKey)) {
    // Render-time sync: a new resetKey re-enables the chips.
    setSeenResetKey(resetKey);
    setClicked(null);
  }
  if (viewer === 'staff' || readOnly || actions.length === 0) return null;
  const pressed = pendingIndex !== undefined ? pendingIndex : clicked;
  const isDisabled = disabled || pressed !== null;
  const labelLang = contentLang && contentLang !== lang ? contentLang : undefined;
  return (
    <div className={styles.actions} role="group" aria-label={label}>
      {actions.map((a, i) => {
        const icon = iconFor(a);
        return (
          <button
            key={`${a.label}-${i}`}
            type="button"
            className={[styles.actionChip, a.action.type === 'confirm' ? styles.actionChipPrimary : ''].join(' ')}
            disabled={isDisabled}
            aria-pressed={pressed === i ? true : undefined}
            onClick={(event) => {
              if (isDisabled) return;
              setClicked(i);
              const result = onAction(a, { viaKeyboard: event.detail === 0 });
              if (result instanceof Promise) {
                result.then(
                  () => undefined,
                  () => setClicked((current) => (current === i ? null : current)),
                );
              }
            }}
          >
            {icon ? <Icon name={icon} size={16} /> : null}
            <span lang={labelLang}>{a.label}</span>
          </button>
        );
      })}
    </div>
  );
}
