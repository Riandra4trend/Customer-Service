import { type FormEvent, type KeyboardEvent, type Ref } from 'react';
import { useLang, useT } from '../../../lib/i18n';
import { formatNumber, formatRelative, useNow } from '../../../lib/format';
import { Button, Icon, TextArea, cx, type IconName } from '../../../ui';
import { crmMessages } from '../i18n';
import type { ComposerBlock as BlockReason } from '../logic';
import styles from './Workspace.module.css';

export const MAX_REPLY = 4000;

interface ComposerProps {
  customerName: string;
  value: string;
  onChange: (value: string) => void;
  /** The text as it came from AI assist (null when the agent wrote it). */
  assistOrigin: string | null;
  onSend: (kind: 'message' | 'request_info') => void;
  /** request-info only makes sense while the case is active. */
  canRequestInfo: boolean;
  textareaRef?: Ref<HTMLTextAreaElement>;
}

/** Agent reply box: Enter sends, Shift+Enter adds a line, "Send and request info" parks the case on the customer. */
export function Composer({ customerName, value, onChange, assistOrigin, onSend, canRequestInfo, textareaRef }: ComposerProps) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const length = value.length;
  const tooLong = length > MAX_REPLY;
  const empty = !value.trim();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!empty && !tooLong) onSend('message');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!empty && !tooLong) onSend('message');
    }
  };
  const edited = assistOrigin !== null && value.trim() !== assistOrigin.trim();

  return (
    <form className={styles.composer} onSubmit={submit}>
      {assistOrigin !== null ? (
        <span className={styles.assistTag}>
          <Icon name="note" size={14} />
          {edited ? t('composer.fromAssistEdited') : t('composer.fromAssist')}
        </span>
      ) : null}
      <TextArea
        ref={textareaRef}
        label={t('composer.label', { name: customerName })}
        hideLabel
        placeholder={t('composer.placeholder', { name: customerName })}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        minRows={2}
        maxRows={8}
        error={tooLong ? t('composer.tooLong', { max: formatNumber(MAX_REPLY, lang) }) : undefined}
        className={styles.composerInput}
      />
      <div className={styles.composerBar}>
        <span className={styles.composerKeys}>{t('composer.keys')}</span>
        <span className={cx(styles.counter, tooLong && styles.counterOver)} aria-live="off" title={t('composer.counter', { count: length, max: MAX_REPLY })}>
          {formatNumber(length, lang)}/{formatNumber(MAX_REPLY, lang)}
        </span>
        <span className={styles.composerButtons}>
          {canRequestInfo ? (
            <Button type="button" variant="ghost" size="sm" disabled={empty || tooLong} onClick={() => onSend('request_info')} title={t('composer.requestInfoHint')}>
              {t('composer.requestInfo')}
            </Button>
          ) : null}
          <Button type="submit" variant="primary" size="sm" icon="send" disabled={empty || tooLong}>
            {t('composer.send')}
          </Button>
        </span>
      </div>
    </form>
  );
}

interface ComposerBlockProps {
  reason: BlockReason;
  status: string;
  customerName: string;
  ownerName: string | null;
  waitingSince: string | null;
  takeover: { show: boolean; fromName: string | null };
  onTakeover: () => void;
  takingOver: boolean;
}

/** Why the agent cannot reply right now, and the one action that changes it (usually "Take over"). */
export function ComposerBlock({ reason, status, customerName, ownerName, waitingSince, takeover, onTakeover, takingOver }: ComposerBlockProps) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const now = useNow(30_000);
  let icon: IconName = 'info';
  let tone: 'attention' | 'neutral' | 'brand' = 'neutral';
  let text: string;
  if (reason === 'readOnly') {
    icon = 'lock';
    text = t('block.readOnly');
  } else if (reason === 'resolved') {
    icon = 'check';
    text = t('block.resolved');
  } else if (reason === 'ownedByOther') {
    icon = 'headset';
    text = ownerName ? t('block.ownedByOther', { name: ownerName }) : t('block.ownedByOtherNoName');
  } else if (status === 'WAITING_FOR_AGENT') {
    icon = 'headset';
    tone = 'attention';
    text = t('block.waiting', { name: customerName, time: waitingSince ? formatRelative(waitingSince, lang, now) : '' });
  } else if (status === 'HUMAN_ACTIVE' && ownerName) {
    icon = 'headset';
    text = t('block.humanOther', { name: ownerName });
  } else {
    icon = 'chat';
    text = t('block.aiActive', { name: customerName });
  }
  const label = takeover.fromName ? t('action.takeoverFrom', { name: takeover.fromName }) : t('action.takeover');
  return (
    <div className={cx(styles.block, tone === 'attention' && styles.blockAttention)} role="status">
      <span className={styles.blockIcon}>
        <Icon name={icon} size={18} />
      </span>
      <p className={styles.blockText}>{text}</p>
      {takeover.show ? (
        <Button variant={tone === 'attention' ? 'primary' : 'secondary'} icon="headset" onClick={onTakeover} loading={takingOver} className={styles.blockAction}>
          {label}
        </Button>
      ) : null}
    </div>
  );
}
