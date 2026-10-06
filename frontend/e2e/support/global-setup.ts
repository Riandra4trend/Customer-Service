/**
 * Runs once before the e2e suites:
 * 1. the backend answers at BACKEND_URL, and the web server (possibly an already running one that Playwright
 *    reuses) proxies /health and /ready to a live backend that reports the same readiness as BACKEND_URL;
 * 2. dev server only: one browser visit so Vite transforms and pre-bundles the modules before parallel
 *    workers ask for hundreds of them at once (cold starts caused blank pages on Windows).
 */
import { chromium, type FullConfig } from '@playwright/test';

async function getJson(url: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      // not JSON
    }
    return { ok: res.ok, status: res.status, body };
  } catch (error) {
    return { ok: false, status: 0, body: String(error) };
  }
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8010';
  const baseURL = String(config.projects[0]?.use.baseURL ?? 'http://127.0.0.1:5173');

  const direct = await getJson(`${backend}/health`);
  if (!direct.ok) {
    throw new Error(`e2e: the backend does not answer at ${backend}/health (${direct.status}). Start it or set BACKEND_URL.`);
  }
  const proxied = await getJson(`${baseURL}/health`);
  if (!proxied.ok) {
    throw new Error(
      `e2e: ${baseURL}/health is not proxied to a backend (${proxied.status}). A server already running on that port ` +
        `was started without BACKEND_URL=${backend}? Stop it, or start it with that BACKEND_URL.`,
    );
  }
  const [readyDirect, readyProxied] = await Promise.all([getJson(`${backend}/ready`), getJson(`${baseURL}/ready`)]);
  if (readyDirect.ok && readyProxied.ok && JSON.stringify(readyDirect.body) !== JSON.stringify(readyProxied.body)) {
    throw new Error(
      `e2e: ${baseURL} proxies to a different backend than BACKEND_URL=${backend} ` +
        `(/ready ${JSON.stringify(readyProxied.body)} vs ${JSON.stringify(readyDirect.body)}).`,
    );
  }

  // Warm-up (dev server): transform the app shell, login page and the shared UI once.
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage();
    for (const path of ['/login', '/__dev/ui', '/halaman-tidak-ada']) {
      await page.goto(`${baseURL}${path}`, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => undefined);
    }
  } finally {
    await browser.close();
  }
}
