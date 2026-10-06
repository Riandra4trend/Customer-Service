import type { ReactNode } from 'react';
import type { ConversationStatus } from '../../lib/api/types';
import { useT } from '../../lib/i18n';
import { Button, CopyButton, Icon, type IconName } from '../../ui';
import { chatMessages } from './i18n';
import styles from './StatusNotices.module.css';

function Notice({ tone, icon, title, children, action }: { tone: 'attention' | 'brand' | 'success' | 'neutral'; icon: IconName; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={[styles.notice, styles[tone]].join(' ')} role="status">
      <span className={styles.icon}>
        <Icon name={icon} size={20} />
      </span>
      <div className={styles.text}>
        <p className={styles.title}>{title}</p>
        {children}
      </div>
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}

function Reference({ value }: { value: string }) {
  const t = useT(chatMessages);
  return (
    <p className={styles.reference}>
      <span>{t('handoff.reference')}</span>
      <span className={styles.refValue}>
        <span className="mono">{value}</span>
        <CopyButton value={value} />
      </span>
    </p>
  );
}

export interface HandoffNoticeProps {
  status: ConversationStatus;
  caseReference: string | null;
  agentName: string | null;
}

/**
 * Waiting for the team / an agent is helping, with the case reference. It says where the customer's messages go
 * now (to people, not the AI), which is the question every customer has at this point.
 */
export function HandoffNotice({ status, caseReference, agentName }: HandoffNoticeProps) {
  const t = useT(chatMessages);
  if (status === 'WAITING_FOR_AGENT') {
    return (
      <Notice tone="attention" icon="headset" title={t('handoff.waiting.title')}>
        <p className={styles.body}>{t('handoff.waiting.body')}</p>
        {caseReference ? <Reference value={caseReference} /> : null}
      </Notice>
    );
  }
  if (status === 'HUMAN_ACTIVE') {
    return (
      <Notice
        tone="brand"
        icon="headset"
        title={agentName ? t('handoff.human.title', { name: agentName }) : t('handoff.human.titleNoName')}
      >
        <p className={styles.body}>{agentName ? t('handoff.human.body', { name: agentName }) : t('handoff.human.bodyNoName')}</p>
        {caseReference ? <Reference value={caseReference} /> : null}
      </Notice>
    );
  }
  return null;
}

/** Shown instead of the composer while the conversation is resolved: start fresh, or reply to reopen it. */
export function EndedPanel({ onStartNew, onReply, starting }: { onStartNew: () => void; onReply: () => void; starting: boolean }) {
  const t = useT(chatMessages);
  return (
    <div className={styles.ended}>
      <div className={styles.endedInner}>
        <span className={[styles.icon, styles.endedIcon].join(' ')}>
          <Icon name="check" size={20} />
        </span>
        <div className={styles.text}>
          <p className={styles.title}>{t('ended.title')}</p>
          <p className={styles.body}>{t('ended.body')}</p>
        </div>
        <div className={styles.endedActions}>
          <Button variant="primary" icon="chat" onClick={onStartNew} loading={starting}>
            {t('ended.startNew')}
          </Button>
          <Button variant="secondary" onClick={onReply}>
            {t('ended.reply')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A resolved conversation was reopened by the customer's reply: the AI answers again. */
export function ReopenedNote() {
  const t = useT(chatMessages);
  return (
    <p className={styles.reopened} role="status">
      <Icon name="refresh" size={16} />
      {t('reopened.note')}
    </p>
  );
}
