import { useLayoutEffect, useRef } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { useAuth } from '../../lib/auth';
import { cx } from '../../ui';
import { ACTIVE_DOCUMENTS, useDocuments } from './api';
import { useCmsT } from './parts';
import { CmsLiveProvider, useCmsRealtime } from './realtime';
import styles from './Cms.module.css';

interface SectionLink {
  to: string;
  key: 'nav.documents' | 'nav.review' | 'nav.jobs' | 'nav.search' | 'nav.policies' | 'nav.categories';
  /** Path prefixes that belong to this section. */
  match: (path: string) => boolean;
}

const SECTIONS: readonly SectionLink[] = [
  { to: '/cms', key: 'nav.documents', match: (p) => p === '/cms' || p.startsWith('/cms/d/') || p.startsWith('/cms/v/') },
  { to: '/cms/review', key: 'nav.review', match: (p) => p.startsWith('/cms/review') },
  { to: '/cms/jobs', key: 'nav.jobs', match: (p) => p.startsWith('/cms/jobs') },
  { to: '/cms/search', key: 'nav.search', match: (p) => p.startsWith('/cms/search') },
  { to: '/cms/policies', key: 'nav.policies', match: (p) => p.startsWith('/cms/policies') },
  { to: '/cms/categories', key: 'nav.categories', match: (p) => p.startsWith('/cms/categories') },
];

/** Versions waiting for review (amber) next to "Tinjauan", for people who can approve them. */
function ReviewCount() {
  const t = useCmsT();
  const { can } = useAuth();
  const canApprove = can('knowledge:approve');
  const docs = useDocuments(ACTIVE_DOCUMENTS, { enabled: canApprove });
  const count = docs.data?.documents.reduce((n, d) => n + d.pending_review, 0) ?? 0;
  if (!canApprove || count === 0) return null;
  return (
    <span className={styles.subnavCount}>
      <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
      <span className="visually-hidden">{t('nav.reviewCount', { count })}</span>
    </span>
  );
}

function CmsSectionNav() {
  const t = useCmsT();
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, '') || '/';
  const listRef = useRef<HTMLUListElement>(null);

  // On a phone the strip scrolls sideways: bring the current section into view (horizontally only, the page
  // itself does not move).
  useLayoutEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current]');
    if (!list || !current || list.scrollWidth <= list.clientWidth) return;
    const left = current.offsetLeft - list.offsetLeft;
    if (left < list.scrollLeft || left + current.offsetWidth > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = Math.max(0, left - (list.clientWidth - current.offsetWidth) / 2);
    }
  }, [path]);

  return (
    <nav className={styles.subnav} aria-label={t('nav.label')}>
      <ul ref={listRef} className={styles.subnavList}>
        {SECTIONS.map((s) => {
          const active = s.match(path);
          return (
            <li key={s.to}>
              <Link
                to={s.to}
                className={cx(styles.subnavLink, active && styles.subnavActive)}
                aria-current={active ? (path === s.to ? 'page' : 'true') : undefined}
              >
                {t(s.key)}
                {s.key === 'nav.review' ? <ReviewCount /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Frame for every /cms page: live "cms" events, the section navigation, then the page. */
export function CmsLayout() {
  const state = useCmsRealtime();
  return (
    <CmsLiveProvider value={state}>
      <div className={styles.area}>
        <CmsSectionNav />
        <Outlet />
      </div>
    </CmsLiveProvider>
  );
}
