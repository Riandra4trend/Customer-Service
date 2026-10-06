import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../lib/auth/AuthProvider';
import { I18nProvider } from '../lib/i18n/I18nProvider';
import { ThemeProvider } from '../lib/theme';
import { createTestQueryClient, signInAs } from '../test/render';
import { routes } from './router';

// The CRM area fails to render (like a stale chunk after a redeploy).
vi.mock('../features/crm', () => ({
  CrmRoutes: () => {
    throw new Error('Failed to fetch dynamically imported module');
  },
}));

describe('area error boundary inside the staff shell', () => {
  it('shows one main landmark, an h1, reload and a way to another area', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    signInAs('CUSTOMER_SERVICE_AGENT');
    const router = createMemoryRouter(routes, { initialEntries: ['/crm'] });
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <I18nProvider initialLang="en">
          <ThemeProvider initialPreference="light">
            <AuthProvider>
              <RouterProvider router={router} />
            </AuthProvider>
          </ThemeProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: "This page didn't load" })).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    // The agent's home is the failing /crm: offer the other permitted area instead.
    const nav = screen.getAllByRole('navigation', { name: 'Main navigation' })[0];
    expect(nav).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Knowledge base' }).some((a) => !nav?.contains(a))).toBe(true);
    expect(screen.queryByRole('link', { name: 'Back to the main page' })).not.toBeInTheDocument();
  });
});
