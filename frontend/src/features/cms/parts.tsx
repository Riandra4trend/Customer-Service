/**
 * Small building blocks shared by the CMS screens: status badges, the live progress bar, notices, people,
 * version windows and the fact list.
 */
import { Fragment, type ReactNode } from 'react';
import { useAuth } from '../../lib/auth';
import { formatDateTime, formatNumber, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { lifecycleTone } from '../../lib/status';
import { Badge, cx, Icon, Timestamp, type IconName } from '../../ui';
import { cmsMessages } from './i18n';
import { isProcessing, liveState, type LiveState } from './lifecycle';
import { resolvePerson } from './people';
import { useLiveProgress } from './realtime';
import styles from './Cms.module.css';
import type { Audience, DocumentVersion, JobStatus, KnowledgeLifecycle, ProcessingStatus } from './types';

export function useCmsT() {
  return useT(cmsMessages);
}

export function AudienceBadge({ audience }: { audience: Audience }) {
  const t = useCmsT();
  if (audience === 'PUBLIC') return <span className={styles.muted}>{t('audience.PUBLIC')}</span>;
  return (
    <Badge tone="neutral" icon="lock" title={t('audience.internalTitle')} className={styles.internalBadge}>
      {t('audience.INTERNAL')}
    </Badge>
  );
}

export function LifecycleBadge({ lifecycle }: { lifecycle: KnowledgeLifecycle }) {
  const labels = useLabels();
  return <Badge tone={lifecycleTone(lifecycle)}>{labels.lifecycle(lifecycle)}</Badge>;
}

/**
 * Processing state. READY shows nothing unless `showReady` (the lifecycle badge already implies it);
 * in-flight states show the live percentage when an event reported one.
 */
export function ProcessingBadge({
  version,
  showReady,
}: {
  version: Pick<DocumentVersion, 'id' | 'processing_status'>;
  showReady?: boolean;
}) {
  const t = useCmsT();
  const live = useLiveProgress(version.id);
  const status = version.processing_status;
  if (status === 'READY') return showReady ? <Badge tone="success">{t('processing.READY')}</Badge> : null;
  if (status === 'FAILED') return <Badge tone="danger" icon="warning">{t('processing.FAILED')}</Badge>;
  if (status === 'ARCHIVED') return null;
  const shown: ProcessingStatus = live?.stage && isProcessing(live.stage) ? live.stage : status;
  const label = t(`processing.${shown}`);
  return (
    <Badge tone="brand" dot className={styles.pulse}>
      {live ? t('processing.percent', { label, percent: Math.round(live.progress) }) : label}
    </Badge>
  );
}

export function JobStatusBadge({ status, attempts }: { status: JobStatus; attempts: number }) {
  const t = useCmsT();
  if (status === 'QUEUED' && attempts >= 1) {
    return <Badge tone="attention">{t('jobStatus.retrying', { n: attempts + 1 })}</Badge>;
  }
  const tone = status === 'FAILED' ? 'danger' : status === 'SUCCEEDED' ? 'success' : status === 'RUNNING' ? 'brand' : 'neutral';
  return (
    <Badge tone={tone} dot={status === 'RUNNING'}>
      {t(`jobStatus.${status}`)}
    </Badge>
  );
}

export function useLiveStateText(): (state: LiveState) => string {
  const t = useCmsT();
  const { lang } = useLang();
  return (state) => {
    switch (state.kind) {
      case 'scheduled':
        return t('live.scheduled', { date: formatDateTime(state.from, lang) });
      case 'liveUntil':
        return t('live.liveUntil', { date: formatDateTime(state.until, lang) });
      default:
        return t(`live.${state.kind}`);
    }
  };
}

/** "Aktif dipakai" / "Aktif mulai ..." for PUBLISHED/SUPERSEDED/closed-window versions. */
export function LiveStateTag({ version }: { version: DocumentVersion }) {
  const now = useNow(60_000);
  const text = useLiveStateText();
  const state = liveState(version, now);
  if (!state) return null;
  const tone = state.kind === 'live' || state.kind === 'liveUntil' ? 'success' : state.kind === 'scheduled' ? 'brand' : 'neutral';
  const icon: IconName | undefined = state.kind === 'scheduled' ? 'clock' : undefined;
  return (
    <Badge tone={tone} dot={state.kind === 'live'} icon={icon}>
      {text(state)}
    </Badge>
  );
}

export function ProgressBar({ value, label, className }: { value: number; label: string; className?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className={cx(styles.progress, className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <span className={styles.progressFill} style={{ width: `${pct}%` }} />
    </div>
  );
}

export type NoticeTone = 'attention' | 'danger' | 'info' | 'neutral' | 'success';

const NOTICE_CLASS: Record<NoticeTone, string | undefined> = {
  attention: styles.noticeAttention,
  danger: styles.noticeDanger,
  info: styles.noticeInfo,
  neutral: styles.noticeNeutral,
  success: styles.noticeSuccess,
};

const NOTICE_ICONS: Record<NoticeTone, IconName> = {
  attention: 'warning',
  danger: 'warning',
  info: 'info',
  neutral: 'info',
  success: 'check',
};

/** Inline banner. `role` only for messages that appear after an action (alert/status). */
export function Notice({
  tone = 'info',
  title,
  children,
  icon,
  role,
  actions,
  className,
}: {
  tone?: NoticeTone;
  title?: ReactNode;
  children?: ReactNode;
  icon?: IconName | null;
  role?: 'alert' | 'status';
  actions?: ReactNode;
  className?: string;
}) {
  const glyph = icon === null ? null : (icon ?? NOTICE_ICONS[tone]);
  return (
    <div className={cx(styles.notice, NOTICE_CLASS[tone], className)} role={role}>
      {glyph ? (
        <span className={styles.noticeIcon}>
          <Icon name={glyph} size={18} />
        </span>
      ) : null}
      <div className={styles.noticeBody}>
        {title ? <p className={styles.noticeTitle}>{title}</p> : null}
        {children ? <div className={styles.noticeText}>{children}</div> : null}
        {actions ? <div className={styles.noticeActions}>{actions}</div> : null}
      </div>
    </div>
  );
}

/** A user reference resolved per contract 6 Q5 ("Anda", "Sistem", a name, or "Pengguna ·a1b2c3"). */
export function Person({ value, idHint }: { value: string | null | undefined; idHint?: string | null }) {
  const t = useCmsT();
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const ref = resolvePerson(idHint && meId && idHint === meId ? meId : value, meId, user?.name);
  switch (ref.kind) {
    case 'none':
      return <span className={styles.muted}>-</span>;
    case 'you':
      return <strong className={styles.you}>{t('person.you')}</strong>;
    case 'seed':
      return <span>{t('person.seed')}</span>;
    case 'name':
      return <span>{ref.name}</span>;
    case 'unknown':
      return (
        <span className={styles.unknownPerson} title={t('person.unknownTitle', { id: ref.id })}>
          {t('person.unknown', { short: ref.short })}
        </span>
      );
    default:
      return null;
  }
}

/**
 * Private-use characters (never part of a translation) that stand in for React nodes inside a translated
 * sentence: t('person.byWhen', { when: SLOTS[0], who: SLOTS[1] }), then `fillSlots` puts the nodes in.
 */
export const SLOTS = ['\uE000', '\uE001', '\uE002'] as const;

/** A translated sentence with React nodes in place of its SLOTS (the word order stays the translator's). */
export function fillSlots(text: string, nodes: readonly ReactNode[]): ReactNode {
  return text.split(/([\uE000-\uE002])/).map((part, i) => {
    const slot = SLOTS.indexOf(part as (typeof SLOTS)[number]);
    if (slot !== -1) return <Fragment key={i}>{nodes[slot]}</Fragment>;
    return part ? <span key={i}>{part}</span> : null;
  });
}

/** "27 Sep 2026, 14.30 WIB oleh Kevin Knowledge". */
export function ByWhen({ when, who, idHint }: { when: string | null; who: string | null; idHint?: string | null }) {
  const t = useCmsT();
  if (!when) return <span className={styles.muted}>-</span>;
  return (
    <span>
      {fillSlots(t('person.byWhen', { when: SLOTS[0], who: SLOTS[1] }), [
        <Timestamp key="when" value={when} mode="datetime" />,
        <Person key="who" value={who} idHint={idHint} />,
      ])}
    </span>
  );
}

/** Effective window in words. */
export function WindowText({ from, until }: { from: string | null; until: string | null }) {
  const t = useCmsT();
  const { lang } = useLang();
  if (!from && !until) return <span>{t('fact.windowOpen')}</span>;
  const f = from ? formatDateTime(from, lang) : null;
  const u = until ? formatDateTime(until, lang) : null;
  if (f && u) return <span>{t('fact.windowRange', { from: f, until: u })}</span>;
  if (f) return <span>{t('fact.windowFrom', { from: f })}</span>;
  return <span>{t('fact.windowUntil', { until: u ?? '' })}</span>;
}

/** Definition list of facts (label/value rows), two columns on wide screens. */
export function Facts({ items, className }: { items: { label: ReactNode; value: ReactNode; wide?: boolean }[]; className?: string }) {
  return (
    <dl className={cx(styles.facts, className)}>
      {items.map((item, i) => (
        <div key={i} className={cx(styles.fact, item.wide && styles.factWide)}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx('mono', styles.monoText, className)}>{children}</span>;
}

/** Formatted count for inline use ("12.345"). */
export function useCount(): (n: number) => string {
  const { lang } = useLang();
  return (n) => formatNumber(n, lang);
}
