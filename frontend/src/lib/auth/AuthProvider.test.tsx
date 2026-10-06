import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createTestQueryClient, jsonResponse, makeUser, mockFetch } from '../../test/render';
import { Toaster } from '../../ui';
import type { AuthUser } from '../api/types';
import { I18nProvider } from '../i18n/I18nProvider';
import { AuthProvider } from './AuthProvider';
import { sessionStore } from './session';

function signIn(user: AuthUser, expiresInMs: number) {
  sessionStore.setFromLogin({
    access_token: 'tok-1',
    token_type: 'bearer',
    expires_at: new Date(Date.now() + expiresInMs).toISOString(),
    user,
  });
}

function renderAuth() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <I18nProvider initialLang="en">
        <AuthProvider>
          <Toaster />
          <p>app</p>
        </AuthProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('AuthProvider', () => {
  it('signs out with role_changed when /me reports another role', async () => {
    const agent = makeUser('CUSTOMER_SERVICE_AGENT');
    signIn(agent, 3_600_000);
    mockFetch((url) => (url.pathname === '/api/auth/me' ? jsonResponse({ ...agent, role: 'VIEWER', permissions: makeUser('VIEWER').permissions }) : undefined));
    renderAuth();
    await waitFor(() => expect(sessionStore.getSnapshot()).toBeNull());
    expect(sessionStore.lastSignOutReason).toBe('role_changed');
  });

  it('keeps the session when /me confirms it and throttles the focus re-check', async () => {
    const viewer = makeUser('VIEWER');
    signIn(viewer, 3_600_000);
    let status = 200;
    mockFetch((url) =>
      url.pathname === '/api/auth/me'
        ? status === 200
          ? jsonResponse(viewer)
          : jsonResponse({ error: { code: 'unauthorized', message: 'Account disabled', details: {} } }, 401)
        : undefined,
    );
    renderAuth();
    await waitFor(() => expect(sessionStore.getUser()?.id).toBe(viewer.id));
    status = 401;
    await act(async () => {
      window.dispatchEvent(new Event('focus')); // throttled: within 60 s nothing happens
      await Promise.resolve();
    });
    expect(sessionStore.getSnapshot()).not.toBeNull();
  });

  it('warns 5 minutes before expiry and signs out 60 s before it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const agent = makeUser('CUSTOMER_SERVICE_AGENT');
    signIn(agent, 10 * 60_000);
    mockFetch((url) => (url.pathname === '/api/auth/me' ? jsonResponse(agent) : undefined));
    renderAuth();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 100);
    });
    expect(screen.getByText(/Your session ends in 5 minutes/)).toBeInTheDocument();
    expect(sessionStore.getSnapshot()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(sessionStore.lastSignOutReason).toBe('expired');
  });

  it('signs a session out when the tab comes back after its expiry passed (late timers)', async () => {
    const agent = makeUser('CUSTOMER_SERVICE_AGENT');
    let now = Date.now();
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    signIn(agent, 3_600_000);
    mockFetch((url) => (url.pathname === '/api/auth/me' ? jsonResponse(agent) : undefined));
    renderAuth();
    await waitFor(() => expect(sessionStore.getUser()).not.toBeNull());
    now += 2 * 3_600_000; // the machine slept: no timer fired
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(sessionStore.getSnapshot()).toBeNull();
    expect(sessionStore.lastSignOutReason).toBe('expired');
    dateSpy.mockRestore();
  });
});
