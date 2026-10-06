import { isRouteErrorResponse, Link, useLocation, useNavigate, useRouteError } from 'react-router';
import { useAuth } from '../../lib/auth/AuthProvider';
import { hasAnyPermission, STAFF_AREAS } from '../../lib/auth/permissions';
import { useDocumentTitle } from '../../lib/documentTitle';
import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { useLabels } from '../../lib/i18n/labels';
import { Button, EmptyState, LinkButton } from '../../ui';
import { SettingsMenu } from '../shell/SettingsMenu';
import styles from './StatusPages.module.css';

function StandaloneFrame({ children }: { children: React.ReactNode }) {
  const t = useT(commonMessages);
  const { user, homePath } = useAuth();
  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <Link to={user ? homePath : '/login'} className={styles.wordmark}>
          {t('app.name')}
        </Link>
        <SettingsMenu />
      </header>
      <main id="main-content" className={styles.body}>
        <div className={styles.card}>{children}</div>
      </main>
    </div>
  );
}

/** 404 content for use inside a shell (features: `<Route path="*" element={<NotFoundContent />} />`). */
export function NotFoundContent() {
  const t = useT(commonMessages);
  const { user, homePath } = useAuth();
  useDocumentTitle(t('page.notFound.title'), 2);
  return (
    <div className={styles.inline}>
      <EmptyState
        icon="search"
        title={t('page.notFound.title')}
        body={t('page.notFound.body')}
        headingLevel={1}
        action={
          <LinkButton to={user ? homePath : '/login'} variant="primary">
            {t('action.backHome')}
          </LinkButton>
        }
      />
    </div>
  );
}

/** Full-page 404 (unknown top-level paths). */
export function NotFoundPage() {
  const t = useT(commonMessages);
  const { user, homePath } = useAuth();
  useDocumentTitle(t('page.notFound.title'), 2);
  return (
    <StandaloneFrame>
      <EmptyState
        icon="search"
        eyebrow={<span aria-hidden="true">404</span>}
        title={t('page.notFound.title')}
        body={t('page.notFound.body')}
        headingLevel={1}
        action={
          <LinkButton to={user ? homePath : '/login'} variant="primary">
            {t('action.backHome')}
          </LinkButton>
        }
      />
    </StandaloneFrame>
  );
}

/** 403 content shown inside the staff shell when a role lacks the area's permission (never a redirect loop). */
export function ForbiddenContent() {
  const t = useT(commonMessages);
  const labels = useLabels();
  const { user, homePath } = useAuth();
  useDocumentTitle(t('page.forbidden.title'), 2);
  return (
    <div className={styles.inline}>
      <EmptyState
        icon="lock"
        title={t('page.forbidden.title')}
        body={user ? t('page.forbidden.body', { role: labels.role(user.role) }) : undefined}
        headingLevel={1}
        action={
          <LinkButton to={homePath} variant="primary">
            {t('action.backHome')}
          </LinkButton>
        }
      />
    </div>
  );
}

/** Root error boundary (outside every shell): friendly message, reload and a way back home. */
export function RouteErrorBoundary() {
  const error = useRouteError();
  const t = useT(commonMessages);
  const { user, homePath } = useAuth();
  useDocumentTitle(t('page.error.title'), 2);
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  if (import.meta.env.DEV) console.error(error);
  return (
    <StandaloneFrame>
      <EmptyState
        icon="warning"
        title={t('page.error.title')}
        body={t('page.error.body')}
        headingLevel={1}
        action={
          <>
            <Button variant="primary" icon="refresh" onClick={() => window.location.reload()}>
              {t('page.error.reload')}
            </Button>
            <LinkButton to={user ? homePath : '/login'} variant="secondary">
              {t('action.backHome')}
            </LinkButton>
          </>
        }
      />
    </StandaloneFrame>
  );
}

/**
 * Error boundary for an area rendered INSIDE the staff shell (crm/*, cms/*, ops/*), e.g. a feature chunk that
 * failed to load after a redeploy: no second frame or <main>, an h1, reload, and a way out that is not the
 * area that just failed.
 */
export function RouteErrorContent() {
  const error = useRouteError();
  const t = useT(commonMessages);
  const { user, homePath } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useDocumentTitle(t('page.error.title'), 2);
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundContent />;
  if (import.meta.env.DEV) console.error(error);
  const inArea = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const otherArea = STAFF_AREAS.find((a) => hasAnyPermission(user, a.anyOf) && !inArea(a.path));
  const escapePath = !inArea(homePath) ? homePath : (otherArea?.path ?? null);
  const canGoBack = ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;
  return (
    <div className={styles.inline} role="alert">
      <EmptyState
        icon="warning"
        title={t('page.error.title')}
        body={t('page.error.body')}
        headingLevel={1}
        action={
          <>
            <Button variant="primary" icon="refresh" onClick={() => window.location.reload()}>
              {t('page.error.reload')}
            </Button>
            {canGoBack ? (
              <Button variant="secondary" icon="chevron-left" onClick={() => void navigate(-1)}>
                {t('action.back')}
              </Button>
            ) : null}
            {escapePath && otherArea && escapePath === otherArea.path ? (
              <LinkButton to={escapePath} variant="secondary">
                {t(`nav.${otherArea.area}`)}
              </LinkButton>
            ) : escapePath ? (
              <LinkButton to={escapePath} variant="secondary">
                {t('action.backHome')}
              </LinkButton>
            ) : null}
          </>
        }
      />
    </div>
  );
}
