import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import type { Permission } from '../lib/api/types';
import { useAuth } from '../lib/auth/AuthProvider';
import { sessionStore } from '../lib/auth/session';
import { ForbiddenContent } from './pages/StatusPages';

/** Signed-out users go to /login?next=<current path> (no `next` after a manual sign-out). */
export function RequireAuth({ children }: { children?: ReactNode }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) {
    const here = `${location.pathname}${location.search}${location.hash}`;
    const keepNext = sessionStore.lastSignOutReason !== 'manual' && here !== '/';
    return <Navigate to={keepNext ? `/login?next=${encodeURIComponent(here)}` : '/login'} replace />;
  }
  return children ?? <Outlet />;
}

/** Staff-only areas: customers are sent to their chat at "/". */
export function RequireStaff({ children }: { children?: ReactNode }) {
  const { user } = useAuth();
  if (user?.role === 'CUSTOMER') return <Navigate to="/" replace />;
  return children ?? <Outlet />;
}

/** Customer-only pages: staff are sent to their landing page. */
export function RequireCustomer({ children }: { children?: ReactNode }) {
  const { user, homePath } = useAuth();
  if (user && user.role !== 'CUSTOMER') return <Navigate to={homePath} replace />;
  return children ?? <Outlet />;
}

/** Renders the 403 page (inside the current shell) unless the user has one of `anyOf`. */
export function RequirePermission({ anyOf, children }: { anyOf: readonly Permission[]; children?: ReactNode }) {
  const { canAny } = useAuth();
  if (!canAny(anyOf)) return <ForbiddenContent />;
  return children ?? <Outlet />;
}
