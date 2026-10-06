import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { apiFetch, isApiError } from '../api/client';
import type { AuthUser, LoginResponse, MeResponse, Permission } from '../api/types';
import { commonMessages } from '../i18n/common';
import { translate } from '../i18n/I18nProvider';
import { toast } from '../toast';
import { hasAnyPermission, hasPermission, homePathFor, isStaffRole } from './permissions';
import { sessionStore, type Session, type SignOutReason } from './session';

/** Warn this long before `expires_at`; sign out this long before it (client clock is only a hint). */
const WARN_BEFORE_MS = 5 * 60_000;
const SIGN_OUT_BEFORE_MS = 60_000;
const ME_REFRESH_THROTTLE_MS = 60_000;

export interface AuthContextValue {
  user: AuthUser | null;
  session: Session | null;
  isAuthenticated: boolean;
  isStaff: boolean;
  isCustomer: boolean;
  /** POST /api/auth/login; resolves with the user or throws ApiError (401 invalid_credentials, 429, network). */
  login: (email: string, password: string) => Promise<AuthUser>;
  /** Client-side sign out: clears the tab's session, closes sockets, resets caches, tells same-user tabs. */
  logout: () => void;
  can: (permission: Permission) => boolean;
  canAny: (permissions: readonly Permission[]) => boolean;
  /** Landing page for the current user ("/login" when signed out). */
  homePath: string;
  /** Re-validates the session with GET /api/auth/me (throttled unless `force`). */
  refreshMe: (force?: boolean) => Promise<void>;
  /** Why the previous session ended, for the login page notice. */
  signOutReason: SignOutReason | null;
  clearSignOutReason: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function samePermissions(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((p, i) => p === sb[i]);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.getSnapshot, sessionStore.getSnapshot);
  const user = session?.user ?? null;
  const lastMeCheck = useRef(0);

  // Reset caches whenever a session ends (any reason, including other tabs and 401s).
  useEffect(
    () =>
      sessionStore.onSignOut(() => {
        queryClient.cancelQueries().catch(() => undefined);
        queryClient.clear();
        lastMeCheck.current = 0;
      }),
    [queryClient],
  );

  const refreshMe = useCallback(async (force = false) => {
    const current = sessionStore.getSnapshot();
    if (!current) return;
    const now = Date.now();
    if (!force && now - lastMeCheck.current < ME_REFRESH_THROTTLE_MS) return;
    lastMeCheck.current = now;
    try {
      const me = await apiFetch<MeResponse>('/api/auth/me');
      const still = sessionStore.getSnapshot();
      if (!still || still.token !== current.token) return;
      if (me.role !== still.user.role || !samePermissions(me.permissions, still.user.permissions)) {
        // Server authorization still follows the token's role claim: re-login so UI gating and server agree.
        sessionStore.signOut('role_changed');
        return;
      }
      sessionStore.updateUser(me);
    } catch (error) {
      // 401s are handled by the API client (sign out). Network/5xx: keep the optimistic session.
      if (!isApiError(error)) throw error;
    }
  }, []);

  // Validate a stored session on boot, and again (throttled) when the tab comes back. Timers are throttled in
  // background tabs and paused during sleep, so the expiry is re-checked here too.
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!userId) return undefined;
    refreshMe(true).catch(() => undefined);
    const onBack = () => {
      if (document.visibilityState === 'hidden') return;
      const current = sessionStore.getSnapshot();
      if (current && current.expiresAt - SIGN_OUT_BEFORE_MS <= Date.now()) {
        sessionStore.signOut('expired');
        return;
      }
      refreshMe().catch(() => undefined);
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [userId, refreshMe]);

  // Expiry: warn 5 minutes before, sign out 60 s before (no refresh endpoint exists).
  const expiresAt = session?.expiresAt ?? null;
  useEffect(() => {
    if (!expiresAt) return undefined;
    const timers: number[] = [];
    const warnIn = expiresAt - WARN_BEFORE_MS - Date.now();
    const outIn = expiresAt - SIGN_OUT_BEFORE_MS - Date.now();
    if (outIn <= 0) {
      sessionStore.signOut('expired');
      return undefined;
    }
    if (warnIn > 0) {
      timers.push(
        window.setTimeout(() => {
          toast.warning(translate(commonMessages, 'auth.sessionEndingSoon', { minutes: 5 }), {
            id: 'session-ending',
            durationMs: 0,
          });
        }, warnIn),
      );
    }
    // setTimeout overflows above ~24.8 days; tokens live 8 h, so a single timer is enough.
    timers.push(window.setTimeout(() => sessionStore.signOut('expired'), Math.min(outIn, 2 ** 31 - 1)));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [expiresAt]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<LoginResponse>('/api/auth/login', {
      method: 'POST',
      json: { email: email.trim(), password },
      auth: false,
      handleUnauthorized: false,
    });
    toast.dismiss('session-ending');
    sessionStore.setFromLogin(res);
    lastMeCheck.current = Date.now();
    return res.user;
  }, []);

  const logout = useCallback(() => {
    toast.dismiss('session-ending');
    sessionStore.signOut('manual');
  }, []);

  const clearSignOutReason = useCallback(() => sessionStore.clearSignOutReason(), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      isAuthenticated: !!user,
      isStaff: !!user && isStaffRole(user.role),
      isCustomer: user?.role === 'CUSTOMER',
      login,
      logout,
      can: (permission) => hasPermission(user, permission),
      canAny: (permissions) => hasAnyPermission(user, permissions),
      homePath: user ? homePathFor(user) : '/login',
      refreshMe,
      signOutReason: sessionStore.lastSignOutReason,
      clearSignOutReason,
    }),
    [user, session, login, logout, refreshMe, clearSignOutReason],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in user; throws when used outside an authenticated route (guards guarantee it). */
export function useCurrentUser(): AuthUser {
  const { user } = useAuth();
  if (!user) throw new Error('useCurrentUser called without a signed-in user');
  return user;
}

/** `can('crm:reply')`, stable per user. */
export function usePermission(permission: Permission): boolean {
  const { user } = useAuth();
  return hasPermission(user, permission);
}
