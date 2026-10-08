import { defineConfig, devices } from '@playwright/test';
import { BACKEND_URL, BASE_URL } from './e2e/support/env';

/**
 * E2E_SERVER=preview runs the suite against a production build (`vite build` + `vite preview` with the same
 * proxy): a handful of chunks instead of hundreds of dev modules, the most stable choice when several suites
 * run at once. Development-only pages (/__dev/ui) do not exist there; tests that need them skip themselves.
 * The default is the dev server (fast feedback, no build).
 */
const PREVIEW = process.env.E2E_SERVER === 'preview';
const base = new URL(BASE_URL);
const port = base.port || '5173';
// "[::1]" in a URL is "::1" on the command line; `localhost` lets Vite pick the address the machine resolves.
const host = base.hostname.replace(/^\[(.*)\]$/, '$1');

// Hundreds of unbundled dev modules per page x workers x projects can exhaust Windows socket buffers
// (net::ERR_NO_BUFFER_SPACE, blank page): keep the default lower there.
const DEFAULT_WORKERS = process.platform === 'win32' ? 2 : 3;

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  globalSetup: './e2e/support/global-setup.ts',
  fullyParallel: true,
  // The shared dev backend is SQLite: every login writes (last_login_at + audit), so bursts of parallel
  // logins queue behind the write lock. A few workers keep suites fast without starving other agents.
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : DEFAULT_WORKERS,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: BASE_URL,
    channel: 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile',
      use: {
        channel: 'chrome',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent: devices['Pixel 7'].userAgent,
      },
    },
  ],
  webServer: {
    command: PREVIEW
      ? `npx pnpm@10 build && npx pnpm@10 exec vite preview --host ${host} --port ${port} --strictPort`
      : `npx pnpm@10 exec vite --host ${host} --port ${port} --strictPort`,
    url: BASE_URL,
    // Reusing a running server is convenient; global-setup checks that it proxies to a live backend.
    reuseExistingServer: true,
    timeout: PREVIEW ? 300_000 : 120_000,
    env: { BACKEND_URL, E2E_SERVER: PREVIEW ? 'preview' : 'dev' },
  },
});
