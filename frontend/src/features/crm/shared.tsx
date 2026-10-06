/**
 * Small CRM building blocks shared by the queue, the workspace and the approvals page.
 */
import type { ReactNode } from 'react';
import type { CaseStatus, ConversationStatus, Priority } from '../../lib/api';
import { formatDateTime, formatDuration, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { caseStatusTone, conversationStatusTone, priorityTone } from '../../lib/status';
import { Badge, Icon, VisuallyHidden, cx } from '../../ui';
import { crmMessages } from './i18n';
import { clockText, slaInfo } from './logic';
import styles from './Shared.module.css';
import type { CrmCase } from './types';

export function PriorityBadge({ priority }: { priority: Priority }) {
  const labels = useLabels();
  return <Badge tone={priorityTone(priority)}>{labels.priority(priority)}</Badge>;
}

export function ConversationStatusBadge({ status }: { status: ConversationStatus }) {
  const labels = useLabels();
  return (
    <Badge tone={conversationStatusTone(status)} dot={status === 'WAITING_FOR_AGENT'}>
      {labels.conversationStatus(status)}
    </Badge>
  );
}

export function CaseStatusBadge({ status }: { status: CaseStatus }) {
  const labels = useLabels();
  return <Badge tone={caseStatusTone(status)}>{labels.caseStatus(status)}</Badge>;
}

/** Remaining/overdue time text: "12:04" under an hour, else "3 jam 20 menit". */
function slaText(msLeft: number, lang: 'id' | 'en'): string {
  const minutes = Math.abs(msLeft) / 60_000;
  return minutes < 60 ? clockText(msLeft) : formatDuration(Math.floor(minutes), lang);
}

export interface SlaCountdownProps {
  sla: Pick<CrmCase, 'status' | 'sla_due_at' | 'created_at'> | null | undefined;
  /** `inline`: compact text for table rows; `block`: with the due time underneath. */
  variant?: 'inline' | 'block';
}

/**
 * Live SLA countdown (ticks every second, client clock). Amber when close, red with a label when breached,
 * a muted dash when there is no active case. The state is always spelled out, never color alone.
 */
export function SlaCountdown({ sla, variant = 'inline' }: SlaCountdownProps) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const now = useNow(1000);
  const info = slaInfo(sla, now);
  const text = slaText(info.msLeft ?? 0, lang);
  if (info.tone === 'none' || info.msLeft === null || !sla) {
    return (
      <span className={styles.slaNone}>
        <span aria-hidden="true">-</span>
        <VisuallyHidden>{t('sla.none')}</VisuallyHidden>
      </span>
    );
  }
  const due = formatDateTime(sla.sla_due_at, lang);
  const body =
    info.tone === 'breached' ? (
      <span className={cx(styles.sla, styles.slaBreached)} title={t('sla.due', { time: due })}>
        <Icon name="warning" size={14} />
        <span className={styles.slaLabel}>{t('sla.breached')}</span>
        <span className={styles.slaTime}>{t('sla.over', { time: text })}</span>
      </span>
    ) : (
      <span className={cx(styles.sla, info.tone === 'soon' ? styles.slaSoon : styles.slaOk)} title={t('sla.due', { time: due })}>
        <Icon name="clock" size={14} />
        {info.tone === 'soon' ? <VisuallyHidden>{t('sla.soon')}: </VisuallyHidden> : null}
        <span className={styles.slaTime}>{t('sla.left', { time: text })}</span>
      </span>
    );
  if (variant === 'inline') return body;
  return (
    <span className={styles.slaBlock}>
      {body}
      <span className={styles.slaDue}>{t('sla.due', { time: due })}</span>
    </span>
  );
}

/** Definition list row used by the side panels (label left/top, value right/bottom). */
export function Field({ label, children, wide }: { label: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cx(styles.field, wide && styles.fieldWide)}>
      <dt className={styles.fieldLabel}>{label}</dt>
      <dd className={styles.fieldValue}>{children}</dd>
    </div>
  );
}

export function Fields({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cx(styles.fields, className)}>{children}</dl>;
}

/** A labelled section inside a side panel (h3 by default so headings stay in order under the page h1/h2). */
export function Section({
  title,
  level = 3,
  actions,
  children,
  hint,
  className,
}: {
  title: ReactNode;
  level?: 2 | 3 | 4;
  actions?: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  const Heading = `h${level}` as 'h2' | 'h3' | 'h4';
  return (
    <section className={cx(styles.section, className)}>
      <div className={styles.sectionHead}>
        <Heading className={styles.sectionTitle}>{title}</Heading>
        {actions ? <div className={styles.sectionActions}>{actions}</div> : null}
      </div>
      {hint ? <p className={styles.sectionHint}>{hint}</p> : null}
      {children}
    </section>
  );
}

const NOTICE_TONES = {
  neutral: styles.noticeNeutral,
  attention: styles.noticeAttention,
  danger: styles.noticeDanger,
  success: styles.noticeSuccess,
  brand: styles.noticeBrand,
} as const;

/** Inline notice inside panels and dialogs (tone is always paired with text). */
export function Notice({ tone = 'neutral', icon, children }: { tone?: 'neutral' | 'attention' | 'danger' | 'success' | 'brand'; icon?: 'info' | 'warning' | 'lock' | 'shield' | 'check' | 'clock'; children: ReactNode }) {
  return (
    <div className={cx(styles.notice, NOTICE_TONES[tone])}>
      {icon ? (
        <span className={styles.noticeIcon}>
          <Icon name={icon} size={16} />
        </span>
      ) : null}
      <div className={styles.noticeText}>{children}</div>
    </div>
  );
}
