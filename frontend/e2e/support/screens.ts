/**
 * Shared e2e page helpers (any area's spec may import them; only the foundation edits this file).
 *
 *   import { newProjectPage, shoot, devHarnessAvailable } from './support/screens';
 *   await shoot(page, testInfo, 'crm', 'queue');   // -> <shots root>/crm/queue-desktop-light.png
 */
import type { Browser, Page, TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Screenshot folder of an area: `E2E_SHOTS_ROOT/<area>` when set (e.g. the build review folder), else
 * `test-results/shots/<area>`.
 */
export function shotsDir(area: string): string {
  const dir = join(process.env.E2E_SHOTS_ROOT ?? join('test-results', 'shots'), area);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Saves `<name>-<project>-<theme>.png` (project: desktop | mobile; theme from <html data-theme>).
 * Waits for fonts and a settled frame first. Pass `fullPage` for long pages.
 */
export async function shoot(page: Page, info: TestInfo, area: string, name: string, options: { fullPage?: boolean } = {}): Promise<string> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const theme = (await page.evaluate(() => document.documentElement.dataset.theme)) ?? 'light';
  const path = join(shotsDir(area), `${name}-${info.project.name}-${theme}.png`);
  await page.screenshot({ path, fullPage: options.fullPage ?? false, animations: 'disabled' });
  return path;
}

/** A second tab (own context: own sessionStorage) with the current project's device settings. */
export async function newProjectPage(browser: Browser, info: TestInfo, colorScheme?: 'light' | 'dark'): Promise<Page> {
  const use = info.project.use;
  const context = await browser.newContext({
    viewport: use.viewport ?? undefined,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    deviceScaleFactor: use.deviceScaleFactor,
    userAgent: use.userAgent,
    locale: use.locale,
    timezoneId: use.timezoneId,
    baseURL: use.baseURL,
    colorScheme,
  });
  return context.newPage();
}

/**
 * Opens the development-only component page (/__dev/ui). Returns false against a production build
 * (E2E_SERVER=preview), where the page does not exist: `test.skip(!(await devHarnessAvailable(page)), ...)`.
 */
export async function devHarnessAvailable(page: Page): Promise<boolean> {
  await page.goto('/__dev/ui');
  const h1 = page.getByRole('heading', { level: 1 }).first();
  const found = await h1
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  return found && /Uji komponen bersama|Shared component check/.test((await h1.textContent()) ?? '');
}
