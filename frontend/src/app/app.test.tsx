import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { Role } from '../lib/api/types';
import { AuthProvider } from '../lib/auth/AuthProvider';
import { sessionStore } from '../lib/auth/session';
import { I18nProvider } from '../lib/i18n/I18nProvider';
import { ThemeProvider } from '../lib/theme';
import { RealtimeProvider } from '../lib/ws/RealtimeProvider';
import { createTestQueryClient, jsonResponse, makeUser, mockFetch, signInAs } from '../test/render';
import { postLoginPath } from './pages/login/LoginPage';
import { routes } from './router';

function renderApp(path: string, lang: 'id' | 'en' = 'en') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <I18nProvider initialLang={lang}>
        <ThemeProvider initialPreference="light">
          <AuthProvider>
            <RealtimeProvider>
              <RouterProvider router={router} />
            </RealtimeProvider>
          </AuthProvider>
        </ThemeProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return router;
}

const demoAccounts = {
  password: 'Demo123!',
  accounts: [
    { email: 'agent@cs.local', name: 'Dimas Pratama', role: 'CUSTOMER_SERVICE_AGENT', note: 'CRM agent' },
    { email: 'budi@example.com', name: 'Budi Santoso', role: 'CUSTOMER', note: 'Customer: status, wrong item' },
  ],
};

describe('routing and guards', () => {
  it('sends signed-out users to /login with next', async () => {
    const router = renderApp('/crm/conversations/cnv_1');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/crm/conversations/cnv_1')}`);
  });

  it('sends staff hitting "/" to their landing page and customers away from staff areas', async () => {
    signInAs('KNOWLEDGE_MANAGER');
    const router = renderApp('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/cms'));
    act(() => sessionStore.signOut('manual', { broadcast: false }));

    signInAs('CUSTOMER');
    const router2 = renderApp('/crm');
    await waitFor(() => expect(router2.state.location.pathname).toBe('/'));
  });

  it('shows a 403 page (not a redirect) for a staff area without permission', async () => {
    signInAs('CUSTOMER_SERVICE_AGENT');
    const router = renderApp('/ops');
    expect(await screen.findByRole('heading', { name: "You don't have access to this page" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/ops');
  });

  it('shows only permitted nav items (viewer: CRM + CMS)', async () => {
    signInAs('VIEWER');
    renderApp('/crm');
    const nav = (await screen.findAllByRole('navigation', { name: 'Main navigation' }))[0];
    expect(within(nav).getByRole('link', { name: 'Conversations' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Knowledge base' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Operations' })).not.toBeInTheDocument();
  });

  it('renders the 404 page for unknown paths with an h1 and a tab title', async () => {
    renderApp('/does-not-exist');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Page not found - Customer Service Platform'));
  });

  it('sets the tab title from the page header and the customer shell', async () => {
    signInAs('SUPERVISOR');
    renderApp('/crm');
    expect(await screen.findByRole('heading', { level: 1, name: 'Conversations' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Conversations - Customer Service Platform'));
    cleanup();
    act(() => sessionStore.signOut('manual', { broadcast: false }));

    signInAs('CUSTOMER');
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Help chat' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Help chat - Customer Service Platform'));
  });

  it('post-login target honours an allowed next only', () => {
    const agent = makeUser('CUSTOMER_SERVICE_AGENT');
    expect(postLoginPath(agent, '/crm/x')).toBe('/crm/x');
    expect(postLoginPath(agent, '/ops')).toBe('/crm');
    expect(postLoginPath(agent, '//evil')).toBe('/crm');
    expect(postLoginPath(makeUser('CUSTOMER'), null)).toBe('/');
  });
});

describe('LoginPage', () => {
  function loginRoutes(role: Role) {
    return mockFetch((url, init) => {
      if (url.pathname === '/api/auth/demo-accounts') return jsonResponse(demoAccounts);
      if (url.pathname === '/api/auth/login') {
        const body = JSON.parse(String(init?.body)) as { email: string; password: string };
        if (body.password !== 'Demo123!') {
          return jsonResponse({ error: { code: 'invalid_credentials', message: 'Invalid email or password', details: {} } }, 401);
        }
        const user = makeUser(role, { email: body.email });
        return jsonResponse({ access_token: 'tok', token_type: 'bearer', expires_at: new Date(Date.now() + 3_600_000).toISOString(), user });
      }
      if (url.pathname === '/api/auth/me') return jsonResponse(makeUser(role));
      return undefined;
    });
  }

  it('validates, fills from a demo account without submitting, then signs in and redirects', async () => {
    const fetchSpy = loginRoutes('CUSTOMER_SERVICE_AGENT');
    const router = renderApp('/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter your email address.')).toBeInTheDocument();

    // The whole card is the accessible name: prefix, name, role, email and note.
    const demoButton = await screen.findByRole('button', { name: /^Fill in the form with\s*Dimas Pratama/ });
    expect(demoButton).toHaveAccessibleName(expect.stringContaining('agent@cs.local'));
    await userEvent.click(demoButton);
    expect(screen.getByLabelText('Email')).toHaveValue('agent@cs.local');
    expect(screen.getByLabelText('Password')).toHaveValue('Demo123!');
    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('/api/auth/login'))).toBe(false);
    expect(screen.getByText('Customers')).toBeInTheDocument();
    expect(screen.getByText('Customers from the sample data pack')).toBeInTheDocument();
    // Sample-pack notes are UI text in the current language.
    expect(screen.getByText('Brand-new account with no orders: new-user voucher, FAQ, account security')).toBeInTheDocument();
    expect(document.title).toBe('Sign in - Customer Service Platform');

    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/crm'));
  });

  it('shows one generic message on 401 and clears the password', async () => {
    loginRoutes('CUSTOMER');
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'budi@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('toggles password visibility', async () => {
    loginRoutes('CUSTOMER');
    renderApp('/login');
    const input = await screen.findByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(input).toHaveAttribute('type', 'text');
  });

  it('disables submit with a countdown after 429', async () => {
    mockFetch((url) => {
      if (url.pathname === '/api/auth/login') {
        return jsonResponse({ error: { code: 'rate_limited', message: 'Too many requests. Please slow down.', details: {} } }, 429);
      }
      return undefined;
    });
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'budi@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Try again in 60 seconds/);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  });

  it('hides the demo panel when the endpoint 404s', async () => {
    renderApp('/login');
    expect(await screen.findByRole('heading', { name: 'Sign in to your account' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Demo accounts' })).not.toBeInTheDocument();
  });
});
