/**
 * Test helpers shared by every area.
 *
 *   renderWithProviders(<MyComponent />, { lang: 'en', route: '/crm', user: 'CUSTOMER_SERVICE_AGENT' });
 *
 * Wraps the UI in QueryClient (no retries), I18n, Theme, Auth (optionally signed in) and a memory router.
 * `mockFetch` stubs window.fetch with a route table.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, type RenderOptions } from '@testing-library/react';
import { useState, type ReactElement, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import type { AuthUser, Role } from '../lib/api/types';
import { AuthProvider } from '../lib/auth/AuthProvider';
import { ROLE_PERMISSIONS } from '../lib/auth/permissions';
import { sessionStore } from '../lib/auth/session';
import { I18nProvider } from '../lib/i18n/I18nProvider';
import type { Lang } from '../lib/i18n/types';
import { ThemeProvider } from '../lib/theme';

const NAMES: Record<Role, string> = {
  ADMIN: 'Alya Admin',
  KNOWLEDGE_MANAGER: 'Kevin Knowledge',
  SUPERVISOR: 'Sari Supervisor',
  CUSTOMER_SERVICE_AGENT: 'Dimas Pratama',
  VIEWER: 'Vina Viewer',
  CUSTOMER: 'Budi Santoso',
};

export function makeUser(role: Role, overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: `usr_${role.toLowerCase()}`,
    email: `${role.toLowerCase()}@test.local`,
    name: NAMES[role],
    role,
    customer_id: role === 'CUSTOMER' ? 'CUS-1001' : null,
    permissions: [...ROLE_PERMISSIONS[role]],
    ...overrides,
  };
}

/** Signs the shared session store in (8 h token) without calling the API. */
export function signInAs(roleOrUser: Role | AuthUser): AuthUser {
  const user = typeof roleOrUser === 'string' ? makeUser(roleOrUser) : roleOrUser;
  sessionStore.setFromLogin({
    access_token: `test-token-${user.id}`,
    token_type: 'bearer',
    expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
    user,
  });
  return user;
}

export function signOutForTest(): void {
  sessionStore.signOut('manual', { broadcast: false });
  sessionStore.clearSignOutReason();
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
}

export interface ProviderOptions {
  lang?: Lang;
  /** Initial URL for the memory router. */
  route?: string;
  /** Route pattern the UI is mounted at (for useParams), default "*". */
  path?: string;
  /** Sign in before rendering. */
  user?: Role | AuthUser;
  queryClient?: QueryClient;
}

/**
 * Renders `ui` inside every app provider and a memory router. `rerender(next)` updates the SAME tree (props
 * change, state is kept), unlike Testing Library's own rerender, which would replace the router.
 */
export function renderWithProviders(ui: ReactElement, options: ProviderOptions & Omit<RenderOptions, 'wrapper'> = {}) {
  const { lang = 'en', route = '/', path = '*', user, queryClient = createTestQueryClient(), ...rest } = options;
  if (user) signInAs(user);
  let setUi: (next: ReactElement) => void = () => undefined;
  function Host() {
    const [current, setCurrent] = useState<ReactElement>(ui);
    setUi = setCurrent;
    return current;
  }
  const router = createMemoryRouter([{ path, element: <Host /> }], { initialEntries: [route] });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLang={lang}>
        <ThemeProvider initialPreference="light">
          <AuthProvider>{children}</AuthProvider>
        </ThemeProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
  const result = render(<RouterProvider router={router} />, { wrapper: Wrapper, ...rest });
  const rerender = (next: ReactElement) => {
    act(() => setUi(next));
  };
  return { ...result, rerender, router, queryClient };
}

export type FetchRoute = (url: URL, init: RequestInit | undefined) => Response | Promise<Response> | undefined;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Stubs fetch; the first route returning a Response wins, else 404 {detail:"Not Found"}. */
export function mockFetch(...routes: FetchRoute[]) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
    for (const route of routes) {
      const res = await route(url, init);
      if (res) return res;
    }
    return jsonResponse({ detail: 'Not Found' }, 404);
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}
