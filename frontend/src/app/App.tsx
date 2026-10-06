import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router/dom';
import { AuthProvider } from '../lib/auth/AuthProvider';
import { I18nProvider } from '../lib/i18n/I18nProvider';
import { queryClient } from '../lib/queryClient';
import { ThemeProvider } from '../lib/theme';
import { RealtimeProvider } from '../lib/ws/RealtimeProvider';
import { Toaster } from '../ui';
import { createAppRouter } from './router';

const router = createAppRouter();

/**
 * Provider order: QueryClient, I18n, Theme, Auth, (Toaster: module-level queue), Realtime sockets (lazy,
 * per signed-in role), Router.
 */
export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <ThemeProvider>
          <AuthProvider>
            <Toaster />
            <RealtimeProvider>
              <RouterProvider router={router} />
            </RealtimeProvider>
          </AuthProvider>
        </ThemeProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}
