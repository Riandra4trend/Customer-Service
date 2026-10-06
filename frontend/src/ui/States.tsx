import type { ReactNode } from 'react';
import { isApiError } from '../lib/api/client';
import { describeError } from '../lib/api/errors';
import { commonMessages } from '../lib/i18n/common';
import { useLang, useT } from '../lib/i18n/I18nProvider';
import { Button } from './Button';
import styles from './Display.module.css';
import { cx } from './cx';
import { Icon, type IconName } from './icons';

export interface EmptyStateProps {
  title: ReactNode;
  body?: ReactNode;
  /** Only a content-relevant icon (inbox for an empty queue, document for no documents...). */
  icon?: IconName;
  /** E.g. a Button or LinkButton that resolves the empty state. */
  action?: ReactNode;
  compact?: boolean;
  /** 1 when the state IS the page (404, 403, route error), else 2 (default) or 3. */
  headingLevel?: 1 | 2 | 3;
  /** Small line above the title, outside the heading (e.g. the "404" code). */
  eyebrow?: ReactNode;
  className?: string;
}

const HEADINGS = { 1: 'h1', 2: 'h2', 3: 'h3' } as const;

export function EmptyState({ title, body, icon, action, compact, headingLevel = 2, eyebrow, className }: EmptyStateProps) {
  const Heading = HEADINGS[headingLevel];
  return (
    <div className={cx(styles.state, compact && styles.stateCompact, className)}>
      {icon ? (
        <span className={styles.stateIcon}>
          <Icon name={icon} size={24} />
        </span>
      ) : null}
      {eyebrow ? <p className={styles.stateEyebrow}>{eyebrow}</p> : null}
      <Heading className={styles.stateTitle}>{title}</Heading>
      {body ? <p className={styles.stateBody}>{body}</p> : null}
      {action ? <div className={styles.stateActions}>{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  /** Any thrown value; ApiErrors become a localized sentence (+ request id for 500s). */
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  title?: ReactNode;
  /** Override the message (e.g. "This source is no longer available" for a 404). */
  message?: ReactNode;
  compact?: boolean;
  headingLevel?: 1 | 2 | 3;
  className?: string;
}

/** Error block with the server/network reason and a retry button. Uses role="alert" so it is announced. */
export function ErrorState({ error, onRetry, retrying, title, message, compact, headingLevel = 2, className }: ErrorStateProps) {
  const t = useT(commonMessages);
  const { lang } = useLang();
  const Heading = HEADINGS[headingLevel];
  // describeError already appends the request id of a 500 ("Kode permintaan: ...") for support.
  const text = message ?? describeError(error, lang);
  return (
    <div role="alert" className={cx(styles.state, compact && styles.stateCompact, className)}>
      <span className={cx(styles.stateIcon, styles.stateIconDanger)}>
        <Icon name={isApiError(error) && error.isNetwork ? 'refresh' : 'warning'} size={24} />
      </span>
      <Heading className={styles.stateTitle}>{title ?? t('error.title')}</Heading>
      <p className={styles.stateBody}>{text}</p>
      {onRetry ? (
        <div className={styles.stateActions}>
          <Button variant="secondary" icon="refresh" onClick={onRetry} loading={retrying}>
            {t('action.retry')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
