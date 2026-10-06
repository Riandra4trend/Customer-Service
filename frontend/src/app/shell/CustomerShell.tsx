import type { ReactNode } from 'react';
import { Link, Outlet } from 'react-router';
import { useAuth } from '../../lib/auth/AuthProvider';
import { useDocumentTitle } from '../../lib/documentTitle';
import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { IconButton, SkipLink } from '../../ui';
import { SettingsMenu } from './SettingsMenu';
import styles from './CustomerShell.module.css';

export interface CustomerShellProps {
  children?: ReactNode;
  /**
   * `fill` (default): the content area is a fixed-height flex column; the page manages its own scrolling
   * (the chat transcript). `scroll`: the content area scrolls (e.g. the knowledge viewer).
   */
  layout?: 'fill' | 'scroll';
}

/**
 * Mobile-first frame for customers: a personal greeting as the header's focal line (the product wordmark is
 * secondary), display settings and sign out; full-height content. In the `fill` layout (the chat at "/") the
 * shell provides the page's <h1> ("Obrolan bantuan", visually hidden): the chat uses h2 and below.
 */
export function CustomerShell({ children, layout = 'fill' }: CustomerShellProps) {
  const t = useT(commonMessages);
  const { user, logout } = useAuth();
  const firstName = user?.name.trim().split(/\s+/)[0] ?? '';
  useDocumentTitle(t('nav.chat'), 0);
  return (
    <div className={styles.shell}>
      <SkipLink>{t('nav.skipToContent')}</SkipLink>
      <header className={styles.header}>
        <div className={styles.brand}>
          {firstName ? <span className={styles.greeting}>{t('user.greeting', { name: firstName })}</span> : null}
          <Link to="/" className={[styles.wordmark, firstName ? '' : styles.wordmarkOnly].join(' ')}>
            {t('app.name')}
          </Link>
        </div>
        <div className={styles.actions}>
          <SettingsMenu />
          <IconButton label={t('auth.signOut')} icon="logout" onClick={logout} tooltipPlacement="bottom" />
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className={[styles.content, layout === 'scroll' ? styles.scrollContent : ''].join(' ')}>
        {layout === 'fill' ? <h1 className="visually-hidden">{t('nav.chat')}</h1> : null}
        {children ?? <Outlet />}
      </main>
    </div>
  );
}
