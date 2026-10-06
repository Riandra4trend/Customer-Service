/**
 * Shared e2e helpers (any area's spec may import them; only the foundation edits this file).
 *
 *   import { loginViaApi, loginViaUi, openStaffNav } from './support/auth';
 *   await loginViaApi(page, 'agent@cs.local');  // fast: seeds the tab session, then page.goto('/crm')
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const DEMO_PASSWORD = 'Demo123!';

/**
 * The dev backend limits logins to 10/min per (client IP, email) and every agent's e2e suite runs from
 * 127.0.0.1 against the same backend. The backend takes the client IP from X-Forwarded-For (contract/auth.md
 * 1.1), so each test process uses its own synthetic address to keep parallel suites from throttling each other.
 */
const CLIENT_IP = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
export const TEST_HEADERS = { 'X-Forwarded-For': CLIENT_IP };

/** Logins can queue behind other writers on the shared SQLite backend: allow them more time. */
export const LOGIN_TIMEOUT = 30_000;

export interface E2eUser {
  id: string;
  email: string;
  name: string;
  role: string;
  customer_id: string | null;
  permissions: string[];
}

export interface E2eLogin {
  access_token: string;
  expires_at: string;
  user: E2eUser;
}

/**
 * Logs in through the API and seeds the tab's sessionStorage before the app boots (no login form).
 * Call it before the first page.goto(). The seed applies once per tab, so a later sign-out stays signed out.
 */
export async function loginViaApi(page: Page, email: string, password = DEMO_PASSWORD): Promise<E2eLogin> {
  const res = await page.request.post('/api/auth/login', { data: { email, password }, headers: TEST_HEADERS, timeout: LOGIN_TIMEOUT });
  expect(res.ok(), `login ${email} -> ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as E2eLogin;
  const session = {
    token: body.access_token,
    expiresAt: Date.parse(body.expires_at.replace(/(\.\d{3})\d+/, '$1')),
    user: body.user,
  };
  await page.addInitScript(
    ([key, value]) => {
      if (!window.sessionStorage.getItem('cs.e2e.seeded')) {
        window.sessionStorage.setItem(key, value);
        window.sessionStorage.setItem('cs.e2e.seeded', '1');
      }
    },
    ['cs.session', JSON.stringify(session)] as const,
  );
  return body;
}

/** Signs in through the real login form (language-agnostic) and waits to leave /login. */
export async function loginViaUi(page: Page, email: string, password = DEMO_PASSWORD): Promise<void> {
  await page.setExtraHTTPHeaders(TEST_HEADERS);
  await page.goto('/login');
  await page.getByLabel(/^Email$/).fill(email);
  await page.getByLabel(/^(Kata sandi|Password)$/).fill(password);
  await page.getByRole('button', { name: /^(Masuk|Sign in)$/ }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: LOGIN_TIMEOUT });
}

/** The main staff navigation; on narrow screens it first opens the navigation drawer. */
export async function openStaffNav(page: Page): Promise<Locator> {
  const menuButton = page.getByRole('button', { name: /^(Buka menu navigasi|Open navigation menu)$/ });
  if (await menuButton.isVisible()) {
    await menuButton.click();
    return page.getByRole('dialog').getByRole('navigation', { name: /^(Navigasi utama|Main navigation)$/ });
  }
  return page.getByRole('navigation', { name: /^(Navigasi utama|Main navigation)$/ }).first();
}

/** Opens the display settings menu (language + theme). */
export async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: /^(Tampilan dan bahasa|Display and language)/ }).click();
  return page.getByRole('menu');
}
