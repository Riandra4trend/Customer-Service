/**
 * Small CRM building blocks shared by the queue, the workspace and the approvals page.
 */
import type { ReactNode } from 'react';
import type { CaseStatus, ConversationStatus, Priority } from '../../lib/api';
import { formatDateTime, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { caseStatusTone, conversationStatusTone, priorityTone } from '../../lib/status';
import { Badge, Icon, VisuallyHidden, cx } from '../../ui';
import { crmMessages } from './i18n';
import { compactDuration, slaInfo } from './logic';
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

export interface SlaCountdownProps {
  sla: Pick<CrmCase, 'status' | 'sla_due_at' | 'created_at'> | null | undefined;
  /** `inline`: one-line chip for rows and headers; `block`: with the due time underneath. */
  variant?: 'inline' | 'block';
}

/**
 * Live SLA countdown (ticks every second, client clock) as a one-line chip: amber when close, red when breached
 * ("Lewat 3j 51m"), a muted dash without an active case. The state is always spelled out for screen readers
 * and the due time sits in the tooltip, never color alone.
 */
export function SlaCountdown({ sla, variant = 'inline' }: SlaCountdownProps) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const now = useNow(1000);
  const info = slaInfo(sla, now);
  if (info.tone === 'none' || info.msLeft === null || !sla) {
    return (
      <span className={styles.slaNone}>
        <span aria-hidden="true">-</span>
        <VisuallyHidden>{t('sla.none')}</VisuallyHidden>
      </span>
    );
  }
  const text = compactDuration(info.msLeft, lang, { clock: info.tone !== 'breached' });
  const due = formatDateTime(sla.sla_due_at, lang);
  const title = t('sla.due', { time: due });
  const body =
    info.tone === 'breached' ? (
      <span className={cx(styles.sla, styles.slaBreached)} title={title}>
        <Icon name="warning" size={14} />
        <VisuallyHidden>{t('sla.breached')}: </VisuallyHidden>
        <span className={styles.slaTime}>{t('sla.over', { time: text })}</span>
      </span>
    ) : (
      <span className={cx(styles.sla, info.tone === 'soon' ? styles.slaSoon : styles.slaOk)} title={title}>
        <Icon name="clock" size={14} />
        <VisuallyHidden>{info.tone === 'soon' ? t('sla.soon') : t('sla.onTrack')}: </VisuallyHidden>
        <span className={styles.slaTime}>{t('sla.left', { time: text })}</span>
      </span>
    );
  if (variant === 'inline') return body;
  return (
    <span className={styles.slaBlock}>
      {body}
      <span className={styles.slaDue}>{title}</span>
    </span>
  );
}

/** Small CRM-only glyphs that the shared icon set does not have (same 24px stroke style). */
export function CrmGlyph({ name, size = 16 }: { name: 'food' | 'star'; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === 'star' ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ flexShrink: 0 }}
    >
      {name === 'food' ? (
        <>
          <path d="M4 12h16a8 8 0 0 1-16 0Z" />
          <path d="M9.5 8.5c0-1.2 1-1.6 1-2.8s-1-1.4-1-2.2M13.5 8.5c0-1.2 1-1.6 1-2.8s-1-1.4-1-2.2" />
        </>
      ) : (
        <path d="M12 3.6l2.6 5.2 5.8.9-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.9Z" />
      )}
    </svg>
  );
}

/**
 * Belanja (shopping bag) or Makanan (bowl): which business line an order, case or conversation belongs to.
 * `compact` shows the icon only (the name stays in the accessible name and the tooltip).
 */
export function VerticalBadge({ vertical, compact, className }: { vertical: 'MARKET' | 'FOOD'; compact?: boolean; className?: string }) {
  const labels = useLabels();
  const label = labels.vertical(vertical);
  const icon = vertical === 'FOOD' ? <CrmGlyph name="food" size={14} /> : <Icon name="bag" size={14} />;
  return (
    <span
      className={cx(styles.vertical, vertical === 'FOOD' ? styles.verticalFood : styles.verticalMarket, compact && styles.verticalCompact, className)}
      title={compact ? label : undefined}
    >
      {icon}
      {compact ? <VisuallyHidden>{label}</VisuallyHidden> : <span>{label}</span>}
    </span>
  );
}

/** The customer's rating of a resolved conversation: a star and "4/5" (+ the comment when asked). */
export function CsatScore({ score, comment, showComment }: { score: number; comment?: string | null; showComment?: boolean }) {
  const t = useT(crmMessages);
  const tone = score >= 4 ? styles.csatGood : score <= 2 ? styles.csatBad : styles.csatMid;
  const label = t('csat.label', { score });
  return (
    <span className={styles.csatWrap}>
      <span className={cx(styles.csat, tone)} title={label}>
        <CrmGlyph name="star" size={13} />
        <span aria-hidden="true">{score}/5</span>
        <VisuallyHidden>{label}</VisuallyHidden>
      </span>
      {showComment && comment ? <q className={styles.csatComment}>{comment}</q> : null}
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
  const Heading: 'h2' | 'h3' | 'h4' = `h${level}`;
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
