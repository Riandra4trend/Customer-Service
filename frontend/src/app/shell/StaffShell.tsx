import { useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '../../lib/auth/AuthProvider';
import { hasAnyPermission, STAFF_AREAS, type StaffArea } from '../../lib/auth/permissions';
import { commonMessages } from '../../lib/i18n/common';
import { useT } from '../../lib/i18n/I18nProvider';
import { useLabels } from '../../lib/i18n/labels';
import { Avatar, Button, Drawer, Icon, IconButton, SkipLink, Tooltip, type IconName } from '../../ui';
import { ConnectionIndicator } from './ConnectionIndicator';
import { useCmsNavBadge } from '../../features/cms/navBadge';
import { useCrmNavBadge } from '../../features/crm/navBadge';
import { useOpsNavBadge } from '../../features/ops/navBadge';
import { NavBadgeProvider, NavBadgeSource, useNavBadges, type NavBadgeHook } from './navBadges';
import { SettingsMenu } from './SettingsMenu';
import { ShellLayoutProvider } from './shellLayout';
import styles from './StaffShell.module.css';

const COLLAPSE_KEY = 'cs.sidebarCollapsed';

const NAV_ICONS: Record<StaffArea, IconName> = { crm: 'inbox', cms: 'document', ops: 'chart' };

/** Badge hooks exported by each feature's navBadge.ts (null = no badge). */
const BADGE_HOOKS: Record<StaffArea, NavBadgeHook | null> = { crm: useCrmNavBadge, cms: useCmsNavBadge, ops: useOpsNavBadge };

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function useVisibleAreas() {
  const { user } = useAuth();
  return STAFF_AREAS.filter((a) => hasAnyPermission(user, a.anyOf));
}

function NavItems({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const t = useT(commonMessages);
  const areas = useVisibleAreas();
  const badges = useNavBadges();
  return (
    <ul className={styles.navList}>
      {areas.map((area) => {
        const label = t(`nav.${area.area}`);
        const badge = badges[area.area];
        const count = badge?.count ?? 0;
        const badgeText = count ? (badge?.label ?? t('nav.badgeWaiting', { count })) : null;
        const link = (
          <NavLink to={area.path} className={styles.navLink} onClick={onNavigate} aria-label={collapsed ? (badgeText ? `${label}, ${badgeText}` : label) : undefined}>
            <Icon name={NAV_ICONS[area.area]} size={20} />
            {collapsed ? null : <span className={styles.navLabel}>{label}</span>}
            {count ? (
              <span className={styles.navBadge} aria-hidden={collapsed ? true : undefined}>
                <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
                {collapsed ? null : <span className="visually-hidden">{badgeText}</span>}
              </span>
            ) : null}
          </NavLink>
        );
        return (
          <li key={area.area}>
            {collapsed ? (
              <Tooltip content={label} placement="right" mode="label" block>
                {link}
              </Tooltip>
            ) : (
              link
            )}
          </li>
        );
      })}
    </ul>
  );
}

function UserBlock({ compact }: { compact?: boolean }) {
  const t = useT(commonMessages);
  const labels = useLabels();
  const { user, logout } = useAuth();
  if (!user) return null;
  return (
    <div className={styles.footerRow}>
      <div className={styles.user}>
        <Avatar name={user.name} size="md" label={compact ? `${user.name}, ${labels.role(user.role)}` : undefined} />
        {compact ? null : (
          <div className={styles.userText}>
            <span className={styles.userName}>{user.name}</span>
            <span className={styles.userRole}>{labels.role(user.role)}</span>
          </div>
        )}
      </div>
      <IconButton label={t('auth.signOut')} icon="logout" onClick={logout} tooltipPlacement={compact ? 'right' : 'top'} />
    </div>
  );
}

function BadgeSources() {
  const areas = useVisibleAreas();
  return (
    <>
      {areas.map(({ area }) => {
        const useCount = BADGE_HOOKS[area];
        return useCount ? <NavBadgeSource key={area} area={area} useCount={useCount} /> : null;
      })}
    </>
  );
}

/**
 * Staff frame: sidebar (collapsible to icons) on desktop, top bar + navigation drawer below 1024px.
 * Nav items appear only for permitted areas. The header holds the realtime status and display settings.
 * Pages pick the content layout with `useStaffShellLayout('fill')` (see ./shellLayout).
 */
export function StaffShell({ children }: { children?: ReactNode }) {
  return <ShellLayoutProvider>{(layout) => <StaffFrame layout={layout}>{children}</StaffFrame>}</ShellLayoutProvider>;
}

function StaffFrame({ children, layout }: { children?: ReactNode; layout: 'page' | 'fill' }) {
  const t = useT(commonMessages);
  const { homePath } = useAuth();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const location = useLocation();
  const [lastPath, setLastPath] = useState(location.pathname);
  if (lastPath !== location.pathname) {
    // Close the mobile drawer after navigation (render-time sync, no effect needed).
    setLastPath(location.pathname);
    if (drawerOpen) setDrawerOpen(false);
  }

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
      } catch {
        // ignore
      }
      return !c;
    });
  };

  return (
    <NavBadgeProvider>
      <BadgeSources />
      <div className={[styles.shell, collapsed ? styles.collapsed : ''].join(' ')}>
        <SkipLink>{t('nav.skipToContent')}</SkipLink>
        <aside className={styles.sidebar}>
          <div className={styles.brand}>
            {collapsed ? (
              <span className="visually-hidden">{t('app.name')}</span>
            ) : (
              <>
                <Link to={homePath} className={styles.wordmark}>
                  {t('app.name')}
                </Link>
                <span className={styles.brandSub}>{t('app.staffConsole')}</span>
              </>
            )}
            {collapsed ? (
              <IconButton label={t('nav.expand')} icon="chevron-right" onClick={toggleCollapsed} tooltipPlacement="right" />
            ) : null}
          </div>
          <nav className={styles.nav} aria-label={t('nav.main')}>
            <NavItems collapsed={collapsed} />
          </nav>
          <div className={styles.sidebarFooter}>
            <UserBlock compact={collapsed} />
            {collapsed ? null : (
              <Button variant="ghost" size="sm" icon="chevron-left" onClick={toggleCollapsed}>
                {t('nav.collapse')}
              </Button>
            )}
          </div>
        </aside>

        <div className={styles.mainColumn}>
          <header className={styles.topbar}>
            <span className={styles.mobileOnly}>
              <IconButton
                label={t('nav.openMenu')}
                icon="menu"
                onClick={() => setDrawerOpen(true)}
                aria-expanded={drawerOpen}
                tooltip={false}
              />
            </span>
            <Link to={homePath} className={styles.topbarBrand}>
              {t('app.name')}
            </Link>
            <span className={styles.topbarSpacer} />
            <ConnectionIndicator />
            <SettingsMenu />
          </header>
          <main id="main-content" className={[styles.main, layout === 'fill' ? styles.mainFill : ''].join(' ')} tabIndex={-1}>
            {children ?? <Outlet />}
          </main>
        </div>

        <Drawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title={t('app.name')}
          side="left"
          sheetOnMobile={false}
          width="300px"
          flush
        >
          <div className={styles.drawerNav}>
            <nav className={styles.nav} aria-label={t('nav.main')}>
              <NavItems onNavigate={() => setDrawerOpen(false)} />
            </nav>
            <div className={styles.drawerFooter}>
              <UserBlock />
            </div>
          </div>
        </Drawer>
      </div>
    </NavBadgeProvider>
  );
}
