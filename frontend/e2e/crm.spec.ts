/**
 * CRM (agent / supervisor console). Read-mostly: the filter tests only read; the workspace test opens one new
 * customer conversation (asks for an agent), takes it over and sends one reply.
 *
 * Data-agnostic: case numbers and conversation ids are discovered through the API, never hard-coded.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations } from './support/a11y';
import { DEMO_PASSWORD, LOGIN_TIMEOUT, loginViaApi, TEST_HEADERS } from './support/auth';
import { shoot } from './support/screens';

const AREA = 'crm';

interface QueueBody {
  items: { conversation_id: string; status: string; case: { reference: string } | null }[];
  total?: number;
  facets?: { vertical?: Record<string, number> };
}

async function apiLogin(request: APIRequestContext, email: string): Promise<string> {
  const res = await request.post('/api/auth/login', { data: { email, password: DEMO_PASSWORD }, headers: TEST_HEADERS, timeout: LOGIN_TIMEOUT });
  expect(res.ok(), `login ${email}`).toBeTruthy();
  return ((await res.json()) as { access_token: string }).access_token;
}

async function staffQueue(request: APIRequestContext, token: string, query = ''): Promise<QueueBody> {
  const res = await request.get(`/api/crm/queue${query}`, { headers: { ...TEST_HEADERS, authorization: `Bearer ${token}` } });
  expect(res.ok(), 'GET /api/crm/queue').toBeTruthy();
  return (await res.json()) as QueueBody;
}

/** The page fits the viewport: the workspace scrolls its own panes, never the document. */
async function expectFillsViewport(page: Page) {
  const { scrollHeight, innerHeight } = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(scrollHeight, 'document height vs viewport').toBeLessThanOrEqual(innerHeight + 1);
}

async function expectInViewport(page: Page, locator: ReturnType<Page['locator']>, what: string) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, what).not.toBeNull();
  if (!box || !viewport) return;
  expect(box.y, `${what}: top`).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, `${what}: bottom`).toBeLessThanOrEqual(viewport.height + 1);
}

test.describe('CRM queue filters', () => {
  test('legacy links, chips, clear filters and case-number search (URL is the source of truth)', async ({ page }, info) => {
    await loginViaApi(page, 'supervisor@cs.local');
    // Old single-select queue views become the queue refinement.
    await page.goto('/crm?view=refund');
    await expect(page).toHaveURL(/\/crm\?queue=refund$/);
    const chip = page.getByRole('button', { name: /^(Hapus filter|Remove filter) Antrean: Refund$/ });
    await expect(chip).toBeVisible();
    await expect(page.locator('p[aria-live="polite"]').first()).toHaveText(/\d+ dari \d+ percakapan/);
    await chip.click();
    await expect(page).toHaveURL(/\/crm$/);

    if (info.project.name === 'desktop') {
      await page.getByRole('group', { name: 'Layanan' }).getByRole('button', { name: /^Belanja/ }).click();
      await expect(page).toHaveURL(/vertical=MARKET/);
      await page.getByRole('button', { name: /^Tinggi/ }).click();
      await expect(page).toHaveURL(/vertical=MARKET&priority=high/);
      await expect(page.getByRole('button', { name: /Prioritas: Tinggi$/ })).toBeVisible();
      await shoot(page, info, AREA, 'queue-filtered');
      await page.getByRole('group', { name: /^Filter aktif$/ }).getByRole('button', { name: 'Hapus filter', exact: true }).click();
      await expect(page).toHaveURL(/\/crm$/);
    } else {
      await page.getByRole('button', { name: /^Filter/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Filter kasus' });
      await sheet.getByRole('button', { name: /^Belanja/ }).click();
      await expect(page).toHaveURL(/vertical=MARKET/);
      await shoot(page, info, AREA, 'queue-filter-sheet');
      await sheet.getByRole('button', { name: /^Tampilkan/ }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByRole('button', { name: /Layanan: Belanja$/ })).toBeVisible();
    }
    await expectNoHorizontalOverflow(page);

    // A case number without the "CS-" prefix finds its conversation (server-side search).
    const token = await apiLogin(page.request, 'supervisor@cs.local');
    const withCase = (await staffQueue(page.request, token)).items.find((i) => i.case);
    test.skip(!withCase, 'no conversation with a case in the last 14 days');
    const reference = withCase?.case?.reference ?? '';
    await page.goto(`/crm?q=${encodeURIComponent(reference.replace(/^CS-/, ''))}`);
    await expect(page.getByRole('table').getByText(reference, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  });

  test('queue page has no serious accessibility violations', async ({ page }) => {
    await loginViaApi(page, 'agent@cs.local');
    await page.goto('/crm');
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page.locator('tbody tr').first()).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });
});

test.describe('CRM workspace', () => {
  test('fits the viewport, takes over a waiting customer and replies', async ({ page }, info) => {
    // A customer asks for an agent (one new conversation).
    const customer = await apiLogin(page.request, 'budi@example.com');
    const auth = { ...TEST_HEADERS, authorization: `Bearer ${customer}` };
    const session = await page.request.post('/api/chat/session', { data: { new: true }, headers: auth });
    expect(session.ok()).toBeTruthy();
    const conversationId = ((await session.json()) as { conversation: { id: string } }).conversation.id;
    const sent = await page.request.post('/api/chat/message', {
      data: { conversation_id: conversationId, content: 'Saya mau bicara dengan CS, tolong.', client_message_id: `e2e-crm-${Date.now()}`, wait: true },
      headers: auth,
      timeout: 60_000,
    });
    expect(sent.ok()).toBeTruthy();

    await loginViaApi(page, 'agent@cs.local');
    await page.goto(`/crm/c/${conversationId}`);
    await expect(page.locator('main h1')).toContainText('Budi');
    await expectFillsViewport(page);

    const takeover = page.getByRole('button', { name: /^Ambil alih/ });
    await expectInViewport(page, takeover, 'take over button');
    await takeover.click();
    const composer = page.getByRole('textbox', { name: /^Balasan untuk/ });
    await expectInViewport(page, composer, 'composer');
    await expectFillsViewport(page);

    const reply = `Halo Kak Budi, saya bantu cek ya (${Date.now() % 10000}).`;
    await composer.fill(reply);
    await page.getByRole('button', { name: /^Kirim$/ }).click();
    await expect(page.getByText(reply).filter({ visible: true }).first()).toBeVisible();
    await expect(composer).toHaveValue('');

    // The case refreshes by itself after the first agent reply (no reload).
    if (info.project.name === 'mobile') await page.getByRole('tab', { name: /Kasus/ }).click();
    const firstReply = page.locator('dt', { hasText: 'Balasan pertama' }).locator('xpath=following-sibling::dd[1]');
    await expect(firstReply).not.toContainText('Belum ada balasan agen', { timeout: 15_000 });
    await shoot(page, info, AREA, 'workspace-replied');
    await expectNoHorizontalOverflow(page);
  });

  test('side panel sections are all visible and the order drawer opens', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop side panel');
    const token = await apiLogin(page.request, 'agent@cs.local');
    const queue = await staffQueue(page.request, token);
    const target = queue.items.find((i) => i.case) ?? queue.items[0];
    test.skip(!target, 'empty queue');
    await loginViaApi(page, 'agent@cs.local');
    await page.goto(`/crm/c/${target?.conversation_id ?? ''}`);
    const tabs = page.getByRole('tablist', { name: 'Bagian ruang kerja' });
    await expect(tabs).toBeVisible();
    for (const name of ['Kasus', 'Pelanggan', 'Saran AI', 'Tindakan', 'Riwayat']) {
      const tab = tabs.getByRole('tab', { name });
      await expect(tab).toBeVisible();
      await expectInViewport(page, tab, `tab ${name}`);
    }
    await expectNoSeriousA11yViolations(page);
    const order = page.getByRole('button', { name: /^Pesanan ORD-/ }).first();
    if (await order.isVisible()) {
      await order.click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
      await expect(drawer.getByRole('heading', { name: /^(Pengiriman|Pengantaran)$/ })).toBeVisible();
      await shoot(page, info, AREA, 'order-drawer');
      await expectNoSeriousA11yViolations(page);
    }
  });
});
