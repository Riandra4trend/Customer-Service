import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useDocumentTitle } from '../lib/documentTitle';
import { formatDate, formatDateTime, formatRelative, formatRupiah, formatTime, parseApiDate, useNow, type DateInput } from '../lib/format';
import { commonMessages } from '../lib/i18n/common';
import { useLang, useT } from '../lib/i18n/I18nProvider';
import { cx } from './cx';
import { IconButton } from './IconButton';
import { Icon } from './icons';
import styles from './Values.module.css';

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

export interface CopyButtonProps {
  value: string;
  /** Accessible label; defaults to "Salin <value>". */
  label?: string;
  size?: 'sm' | 'md';
}

/** Copies an identifier; the icon turns into a check and "Tersalin" is announced. */
export function CopyButton({ value, label, size = 'sm' }: CopyButtonProps) {
  const t = useT(commonMessages);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return (
    <>
      <IconButton
        size={size}
        icon={copied ? 'check' : 'copy'}
        label={copied ? t('action.copied') : (label ?? t('action.copyValue', { value }))}
        onClick={() => {
          writeClipboard(value)
            .then(() => {
              setCopied(true);
              if (timer.current) window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setCopied(false), 2000);
            })
            .catch(() => setCopied(false));
        }}
      />
      <span className="visually-hidden" aria-live="polite">
        {copied ? t('action.copied') : ''}
      </span>
    </>
  );
}

export interface IdProps {
  value: string;
  /** Show a copy button (default true). */
  copy?: boolean;
  /** Optional link target (e.g. the order drawer route). */
  to?: string;
  className?: string;
}

/** Identifier people copy or compare (ORD-10001, CS-7F2A91, rfd_...): Plex Mono + copy. */
export function Id({ value, copy = true, to, className }: IdProps) {
  return (
    <span className={cx(styles.id, className)}>
      {to ? (
        <Link to={to} className={cx(styles.mono, styles.idText)}>
          {value}
        </Link>
      ) : (
        <span className={cx(styles.mono, styles.idText)}>{value}</span>
      )}
      {copy ? <CopyButton value={value} /> : null}
    </span>
  );
}

export interface MoneyProps {
  amount: number | null | undefined;
  /** Shown when amount is null/undefined. */
  fallback?: ReactNode;
  className?: string;
}

/** "Rp38.000" in Plex Mono with tabular numerals. */
export function Money({ amount, fallback = '-', className }: MoneyProps) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) {
    return <span className={cx(styles.muted, className)}>{fallback}</span>;
  }
  return <span className={cx(styles.mono, className)}>{formatRupiah(amount)}</span>;
}

export interface TimestampProps {
  value: DateInput | null | undefined;
  /** relative (default, live-updating) | time | date | datetime. All in WIB. */
  mode?: 'relative' | 'time' | 'date' | 'datetime';
  fallback?: ReactNode;
  className?: string;
}

/** <time> with a readable text and the absolute WIB date-time in its title. */
export function Timestamp({ value, mode = 'relative', fallback = '-', className }: TimestampProps) {
  const { lang } = useLang();
  // Only relative times tick; absolute ones never re-render on a timer.
  const now = useNow(30_000, { enabled: mode === 'relative' });
  if (value === null || value === undefined || value === '') return <span className={cx(styles.muted, className)}>{fallback}</span>;
  const date = parseApiDate(value);
  if (Number.isNaN(date.getTime())) return <span className={cx(styles.muted, className)}>{fallback}</span>;
  const absolute = formatDateTime(date, lang);
  const text =
    mode === 'relative'
      ? formatRelative(date, lang, now)
      : mode === 'time'
        ? formatTime(date, lang)
        : mode === 'date'
          ? formatDate(date, lang)
          : absolute;
  return (
    <time dateTime={date.toISOString()} title={absolute} className={cx(styles.time, className)}>
      {text}
    </time>
  );
}

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Optional back link above the title. */
  back?: { to: string; label: string };
  /** Extra line under the title (badges, ids). */
  meta?: ReactNode;
  /**
   * Browser tab title ("<documentTitle> - Customer Service Platform"). Defaults to `title` when it is a string;
   * pass it when `title` is JSX, or `false` to leave the tab title alone.
   */
  documentTitle?: string | false;
  className?: string;
}

/** Page title block for feature pages: the page's single <h1>, and the browser tab title. */
export function PageHeader({ title, description, actions, back, meta, documentTitle, className }: PageHeaderProps) {
  useDocumentTitle(documentTitle === false ? null : (documentTitle ?? (typeof title === 'string' ? title : null)));
  return (
    <header className={cx(styles.pageHeader, className)}>
      <div className={styles.pageHeaderText}>
        {back ? (
          <Link to={back.to} className={styles.pageBack}>
            <Icon name="chevron-left" size={16} />
            {back.label}
          </Link>
        ) : null}
        <h1 className={styles.pageTitle}>{title}</h1>
        {meta ? <div style={{ marginTop: 'var(--space-2)' }}>{meta}</div> : null}
        {description ? <p className={styles.pageDescription}>{description}</p> : null}
      </div>
      {actions ? <div className={styles.pageActions}>{actions}</div> : null}
    </header>
  );
}
