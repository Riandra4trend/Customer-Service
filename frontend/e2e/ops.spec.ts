import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations, expectTapTargets } from './support/a11y';
import { loginViaApi, openStaffNav } from './support/auth';
import { shoot } from './support/screens';

const AREA = 'ops';

interface Metrics {
  window_hours: number;
  conversations: { total: number; ai_resolved: number; human_escalated: number };
  cases: { open: number; sla_breached: number; resolved: number };
  ai: { turns: number; llm_calls: number; provider: string };
  refunds: { count: number; completed: number; amount_completed: number };
  rag: { queries: number };
  tools: { by_tool: { tool: string; calls: number }[] };
}

interface AuditBody {
  entries: { id: string; action: string; actor_type: string; order_id: string | null }[];
}

const idNumber = (n: number) => new Intl.NumberFormat('id-ID').format(n);
const rupiah = (n: number) => `Rp${idNumber(n)}`;

function isMetrics(res: Response, hours: number): boolean {
  const url = new URL(res.url());
  return url.pathname === '/api/ops/metrics' && url.searchParams.get('hours') === String(hours) && res.request().method() === 'GET';
}

function isAudit(res: Response, check: (params: URLSearchParams) => boolean = () => true): boolean {
  const url = new URL(res.url());
  return url.pathname === '/api/ops/audit' && res.ok() && check(url.searchParams);
}

/** Every /api/ops/metrics?hours=N body the page received, newest last (the dashboard polls and refetches). */
function collectMetrics(page: Page, hours: number): Metrics[] {
  const seen: Metrics[] = [];
  page.on('response', (res) => {
    if (isMetrics(res, hours) && res.ok()) {
      res
        .json()
        .then((body: Metrics) => seen.push(body))
        .catch(() => undefined);
    }
  });
  return seen;
}

/** The value (<dd>) of a figure labelled `label` in a <dl>. */
function figure(scope: Page | Locator, label: RegExp): Locator {
  return scope
    .locator('dl > div')
    .filter({ has: scope.locator('dt').filter({ hasText: label }) })
    .locator('dd')
    .first();
}

async function useEnglish(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem('cs.lang', 'en'));
}

test.describe('ops as admin', () => {
  test('dashboard shows every metric group with the numbers the API returned', async ({ page }) => {
    await loginViaApi(page, 'admin@cs.local');
    const bodies = collectMetrics(page, 24);
    await page.goto('/ops');

    await expect(page.getByRole('heading', { level: 1, name: 'Dasbor operasional' })).toBeVisible();
    await expect(page).toHaveTitle('Dasbor operasional - Customer Service Platform');
    for (const name of [
      'Saat ini',
      '24 jam terakhir',
      'Percakapan',
      'Kinerja AI',
      'Kasus',
      'Refund',
      'Pencarian pengetahuan',
      'Bantuan AI untuk agen',
      'Yang ditanyakan pelanggan',
      'Akhir tiap giliran AI',
      'Pemakaian alat',
    ]) {
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    }

    // Values match the latest response the page itself received (the backend is shared and keeps changing).
    await expect.poll(() => bodies.length).toBeGreaterThan(0);
    const check = async (label: RegExp, pick: (m: Metrics) => string) => {
      await expect
        .poll(async () => {
          const latest = bodies[bodies.length - 1];
          return latest ? (await figure(page, label).innerText()).trim() === pick(latest) : false;
        })
        .toBe(true);
    };
    await check(/^Percakapan baru$/, (m) => idNumber(m.conversations.total));
    await check(/^Tuntas di AI$/, (m) => idNumber(m.conversations.ai_resolved));
    await check(/^Mendapat kasus$/, (m) => idNumber(m.conversations.human_escalated));
    await check(/^Kasus terbuka$/, (m) => idNumber(m.cases.open));
    await check(/^Giliran AI$/, (m) => idNumber(m.ai.turns));
    await check(/^Panggilan LLM$/, (m) => idNumber(m.ai.llm_calls));
    await check(/^Diselesaikan$/, (m) => idNumber(m.cases.resolved));
    await check(/^Dibuat$/, (m) => idNumber(m.refunds.count));
    await check(/^Nilai refund selesai$/, (m) => rupiah(m.refunds.amount_completed));
    await check(/^Pencarian$/, (m) => idNumber(m.rag.queries));

    // The focal point: cases past their SLA right now (amber) or the calm state.
    const latest = bodies[bodies.length - 1] as Metrics;
    const hero = page.getByTestId('sla-hero');
    if (latest.cases.sla_breached > 0) {
      await expect(hero).toContainText('melewati batas SLA');
      await expect(hero.getByRole('link', { name: 'Buka antrean percakapan' })).toHaveAttribute('href', '/crm');
    } else {
      await expect(hero).toContainText('Semua kasus aktif masih dalam SLA');
    }
    if (latest.ai.provider === 'local') await expect(page.getByText('Mode deterministik, tanpa LLM')).toBeVisible();

    // Tool usage table: one row per tool, each linking to its catalog entry.
    const usage = page.getByRole('table', { name: /Pemakaian alat/ });
    if (latest.tools.by_tool.length > 0) {
      const first = latest.tools.by_tool[0];
      await expect(usage.getByRole('link', { name: new RegExp(`^Lihat ${first?.tool} di katalog alat$`) })).toBeVisible();
    }

    // The activity chart has a table view with the same slots.
    const chartToggle = page.getByRole('button', { name: 'Tampilkan sebagai tabel' });
    if (await chartToggle.isVisible()) {
      await chartToggle.click();
      await expect(page.getByRole('table', { name: /Giliran AI per slot waktu/ })).toBeVisible();
      await page.getByRole('button', { name: 'Tampilkan sebagai grafik' }).click();
      await expect(page.getByRole('slider', { name: /Giliran AI per/ })).toBeVisible();
    }

    await expect(page.getByText(/Diperbarui \d+ detik lalu|Diperbarui baru saja/)).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectNoSeriousA11yViolations(page);
  });

  test('switching the window refetches and keeps it in the URL', async ({ page }) => {
    await loginViaApi(page, 'admin@cs.local');
    const first = page.waitForResponse((r) => isMetrics(r, 24));
    await page.goto('/ops');
    await first;

    const week = page.waitForResponse((r) => isMetrics(r, 168));
    await page.locator('label').filter({ hasText: /^7 hari$/ }).click();
    expect((await week).ok()).toBe(true);
    await expect(page).toHaveURL(/[?&]hours=168/);
    await expect(page.getByRole('heading', { level: 2, name: '7 hari terakhir' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Giliran AI per hari' })).toBeVisible();

    const hour = page.waitForResponse((r) => isMetrics(r, 1));
    await page.locator('label').filter({ hasText: /^1 jam$/ }).click();
    await hour;
    await expect(page.getByRole('heading', { level: 2, name: '1 jam terakhir' })).toBeVisible();

    // A hand-edited, invalid window falls back to 24 hours.
    const fallback = page.waitForResponse((r) => isMetrics(r, 24));
    await page.goto('/ops?hours=999');
    await fallback;
    await expect(page.getByRole('heading', { level: 2, name: '24 jam terakhir' })).toBeVisible();

    // Manual refresh fetches again.
    const again = page.waitForResponse((r) => isMetrics(r, 24));
    await page.getByRole('button', { name: 'Perbarui sekarang' }).click();
    await again;
  });

  test('audit log filters on the server, refines loaded rows and expands an entry', async ({ page }) => {
    await loginViaApi(page, 'admin@cs.local');
    const initial = page.waitForResponse((r) => isAudit(r, (p) => p.get('limit') === '100' && !p.has('action')));
    await page.goto('/ops/audit');
    await initial;
    await expect(page.getByRole('heading', { level: 1, name: 'Log audit' })).toBeVisible();
    const rows = page.locator('table tbody tr[data-row-id]');
    await expect(rows.first()).toBeVisible();

    // Quick pick: tool calls only (server-side prefix filter).
    const tools = page.waitForResponse((r) => isAudit(r, (p) => p.get('action') === 'tool.'));
    await page.getByRole('button', { name: /^Alat\s*tool\.$/ }).click();
    const toolBody = (await (await tools).json()) as AuditBody;
    expect(toolBody.entries.length).toBeGreaterThan(0);
    expect(toolBody.entries.every((e) => e.action.startsWith('tool.'))).toBe(true);
    await expect(page).toHaveURL(/action=tool\./);
    await expect(page.getByRole('button', { name: /^Alat\s*tool\.$/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(rows.first()).toContainText('tool.');

    // Actor filter.
    const aiOnly = page.waitForResponse((r) => isAudit(r, (p) => p.get('actor_type') === 'ai' && p.get('action') === 'tool.'));
    await page.getByLabel('Pelaku', { exact: true }).selectOption('ai');
    const aiBody = (await (await aiOnly).json()) as AuditBody;
    expect(aiBody.entries.every((e) => e.actor_type === 'ai')).toBe(true);
    await page.getByLabel('Pelaku', { exact: true }).selectOption('');

    // Expand the first tool row: reason/authorization/details and copyable identifiers.
    const first = rows.first();
    await first.getByRole('button', { name: /^Tampilkan detail Alat:/ }).click();
    const detail = page.locator('tr[id*="-expanded-"]').first();
    await expect(detail).toBeVisible();
    await expect(detail.getByText('Otorisasi', { exact: true })).toBeVisible();
    await expect(detail.getByText('Isi detail (data pribadi disamarkan)')).toBeVisible();
    await expect(detail.getByText('ID entri', { exact: true })).toBeVisible();
    await expect(detail.getByRole('button', { name: /^Salin aud_/ })).toBeVisible();
    await expect(first.getByRole('button', { name: /^Sembunyikan detail/ })).toHaveAttribute('aria-expanded', 'true');

    // Order: open the order drawer, then filter the log to that order.
    const withOrder = toolBody.entries.find((e) => e.order_id);
    if (withOrder?.order_id) {
      const orderRow = rows.filter({ hasText: withOrder.order_id }).first();
      const toggle = orderRow.getByRole('button', { name: /^Tampilkan detail/ });
      if (await toggle.isVisible()) await toggle.click();
      const orderDetail = page.locator(`tr[id$="-expanded-${withOrder.id}"]`);
      await orderDetail.getByRole('button', { name: 'Lihat pesanan' }).click();
      const drawer = page.getByRole('dialog', { name: `Pesanan ${withOrder.order_id}` });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole('heading', { name: 'Item' })).toBeVisible();
      await expectNoSeriousA11yViolations(page);
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();

      const byOrder = page.waitForResponse((r) => isAudit(r, (p) => p.get('order_id') === withOrder.order_id));
      await orderDetail.getByRole('button', { name: 'Saring log ke pesanan ini' }).click();
      const orderBody = (await (await byOrder).json()) as AuditBody;
      expect(orderBody.entries.every((e) => e.order_id === withOrder.order_id)).toBe(true);
      await expect(page.getByLabel('ID pesanan', { exact: true })).toHaveValue(withOrder.order_id);
    }

    // Typed prefix (debounced), then a client-side refinement that matches nothing.
    const typed = page.waitForResponse((r) => isAudit(r, (p) => p.get('action') === 'knowledge.'));
    await page.getByRole('button', { name: 'Hapus semua filter' }).click();
    // Type once the filters are cleared (as a person would): the order filter must not come back.
    await expect(page.getByLabel('ID pesanan', { exact: true })).toHaveValue('');
    // Exact: the quick-pick chip group is labelled "Pilih cepat awalan tindakan".
    await page.getByLabel('Awalan tindakan', { exact: true }).fill('knowledge.');
    await typed;
    await expect(rows.first()).toContainText('knowledge.');
    await page.getByLabel('Cari di baris ini').fill('tidak-ada-yang-cocok-xyz');
    await expect(page.getByRole('heading', { name: 'Tidak ada yang cocok di baris yang dimuat' })).toBeVisible();
    await page.getByRole('button', { name: 'Hapus semua filter' }).first().click();
    await expect(page).toHaveURL(/\/ops\/audit$/);

    await expectNoHorizontalOverflow(page);
    await expectNoSeriousA11yViolations(page);
  });

  test('tool catalog lists every tool with its schema and deep links from the dashboard', async ({ page }) => {
    await loginViaApi(page, 'admin@cs.local');
    const catalog = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/ops/tools');
    await page.goto('/ops/tools');
    const body = (await (await catalog).json()) as { tools: { name: string; risk_level: string }[] };
    await expect(page.getByRole('heading', { level: 1, name: 'Katalog alat' })).toBeVisible();
    await expect(page.locator('article')).toHaveCount(body.tools.length);
    await expect(page.getByRole('heading', { level: 2 }).first()).toContainText('Finansial');
    await expect(page.getByRole('heading', { name: 'Batas refund bawaan' })).toBeVisible();

    const refund = page.locator('article#tool-create_refund_request');
    await expect(refund).toContainText('refund:create');
    await expect(refund).toContainText('Tersedia di CRM');
    await refund.getByText('Argumen dan hasil').click();
    const args = refund.getByRole('table', { name: 'Argumen create_refund_request' });
    await expect(args).toBeVisible();
    await expect(args).toContainText('WRONG_ITEM');
    await expect(args.getByRole('rowheader', { name: 'order_id' })).toBeVisible();

    await page.getByLabel('Cari alat').fill('voucher');
    await expect(page.locator('article')).toHaveCount(body.tools.filter((t) => t.name.includes('voucher')).length || 1);
    await page.getByLabel('Cari alat').fill('zzz-tidak-ada');
    await expect(page.getByRole('heading', { name: 'Tidak ada alat yang cocok' })).toBeVisible();
    await page.getByRole('button', { name: 'Tampilkan semua alat' }).click();
    await expect(page.locator('article')).toHaveCount(body.tools.length);

    await expectNoHorizontalOverflow(page);
    await expectNoSeriousA11yViolations(page);

    // From the dashboard's tool table to the catalog entry.
    await page.goto('/ops');
    const link = page.getByRole('table', { name: /Pemakaian alat/ }).getByRole('link').first();
    if (await link.isVisible()) {
      const name = (await link.innerText()).trim();
      await link.click();
      await expect(page).toHaveURL(new RegExp(`/ops/tools#${name}$`));
      const article = page.locator(`article#tool-${name}`);
      await expect(article).toBeInViewport();
      await expect(article.locator('details')).toHaveAttribute('open', '');
    }
  });

  test('system page shows the server configuration', async ({ page }) => {
    const login = await loginViaApi(page, 'admin@cs.local');
    const api = await page.request.get('/api/ops/system', { headers: { Authorization: `Bearer ${login.access_token}` } });
    const info = (await api.json()) as { llm: { provider: string; model: string; available: boolean }; embeddings: string; knowledge_revision: number };
    await page.goto('/ops/system');
    await expect(page.getByRole('heading', { level: 1, name: 'Sistem' })).toBeVisible();
    await expect(figure(page, /^Model$/)).toHaveText(info.llm.model);
    await expect(figure(page, /^Model embedding$/)).toHaveText(info.embeddings);
    await expect(figure(page, /^LLM terkonfigurasi$/)).toHaveText(info.llm.available ? 'Ya' : 'Tidak');
    await expect(figure(page, /^Revisi indeks pengetahuan$/)).toContainText(idNumber(info.knowledge_revision));
    await expect(page.getByRole('heading', { name: 'Yang perlu diketahui' })).toBeVisible();
    if (!info.llm.available) await expect(page.getByText(/mode deterministik/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Lihat galat LLM di dasbor' })).toHaveAttribute('href', '/ops');

    const again = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/ops/system');
    await page.getByRole('button', { name: 'Muat ulang' }).click();
    await again;

    await expectNoHorizontalOverflow(page);
    await expectNoSeriousA11yViolations(page);
  });

  test('ops section links move between the four pages', async ({ page }) => {
    await loginViaApi(page, 'admin@cs.local');
    await page.goto('/ops');
    const sections = page.getByRole('navigation', { name: 'Bagian operasional' });
    await sections.getByRole('link', { name: 'Log audit' }).click();
    await expect(page).toHaveURL(/\/ops\/audit$/);
    await expect(sections.getByRole('link', { name: 'Log audit' })).toHaveAttribute('aria-current', 'page');
    await sections.getByRole('link', { name: 'Katalog alat' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Katalog alat' })).toBeVisible();
    await sections.getByRole('link', { name: 'Sistem' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sistem' })).toBeVisible();
    await sections.getByRole('link', { name: 'Dasbor' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Dasbor operasional' })).toBeVisible();
    if (test.info().project.name === 'mobile') await expectTapTargets(page, 'nav[aria-label="Bagian operasional"] a');
  });
});

test.describe('ops access by role', () => {
  test('an agent has no Ops navigation and gets a 403 page on direct URLs', async ({ page }) => {
    await loginViaApi(page, 'agent@cs.local');
    await page.goto('/crm');
    const nav = await openStaffNav(page);
    await expect(nav.getByRole('link', { name: /^(Percakapan|Conversations)/ })).toBeVisible();
    await expect(nav.getByRole('link', { name: /^(Operasional|Operations)/ })).toHaveCount(0);
    await page.keyboard.press('Escape');

    for (const path of ['/ops', '/ops/audit']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: 'Anda tidak memiliki akses ke halaman ini' })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
    }
    await expectNoHorizontalOverflow(page);
  });

  test('a supervisor sees Operations and its dashboard', async ({ page }) => {
    await loginViaApi(page, 'supervisor@cs.local');
    await page.goto('/crm');
    const nav = await openStaffNav(page);
    await nav.getByRole('link', { name: /^(Operasional|Operations)/ }).click();
    await expect(page).toHaveURL(/\/ops$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Dasbor operasional' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Bagian operasional' }).getByRole('link')).toHaveCount(4);
  });
});

test.describe('ops in English', () => {
  test('dashboard and audit log read naturally in English', async ({ page }) => {
    await useEnglish(page);
    await loginViaApi(page, 'admin@cs.local');
    await page.goto('/ops?hours=720');
    await expect(page.getByRole('heading', { level: 1, name: 'Operations dashboard' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Last 30 days' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What customers asked about' })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await page.goto('/ops/audit');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Tools\s*tool\.$/ })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

/** Screenshots of every screen for the visual review: light and dark, Indonesian and English. */
test.describe('ops screenshots', () => {
  for (const lang of ['id', 'en'] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`screens ${lang} ${scheme}`, async ({ page }, info) => {
        test.setTimeout(120_000);
        if (lang === 'en') await useEnglish(page);
        await page.emulateMedia({ colorScheme: scheme });
        await loginViaApi(page, 'admin@cs.local');
        const suffix = lang === 'en' ? '-en' : '';

        const loaded = page.waitForResponse((r) => isMetrics(r, 24));
        await page.goto('/ops');
        await loaded;
        await expect(page.getByTestId('sla-hero')).toBeVisible();
        await shoot(page, info, AREA, `dashboard${suffix}`);
        await shoot(page, info, AREA, `dashboard-full${suffix}`, { fullPage: true });

        const slider = page.getByRole('slider').first();
        if (await slider.isVisible()) {
          await slider.focus();
          await page.keyboard.press('End');
          await shoot(page, info, AREA, `dashboard-chart-tooltip${suffix}`);
        }

        const week = page.waitForResponse((r) => isMetrics(r, 720));
        await page.goto('/ops?hours=720');
        await week;
        await expect(page.getByTestId('sla-hero')).toBeVisible();
        await shoot(page, info, AREA, `dashboard-30d${suffix}`, { fullPage: true });

        await page.goto('/ops/audit');
        await expect(page.locator('table tbody tr[data-row-id]').first()).toBeVisible();
        await shoot(page, info, AREA, `audit${suffix}`);
        const tools = page.waitForResponse((r) => isAudit(r, (p) => p.get('action') === 'tool.'));
        await page.getByRole('button', { name: /tool\.$/ }).click();
        await tools;
        await page.locator('table tbody tr[data-row-id]').first().getByRole('button').first().click();
        await expect(page.locator('tr[id*="-expanded-"]').first()).toBeVisible();
        await shoot(page, info, AREA, `audit-expanded${suffix}`, { fullPage: true });
        const view = page.getByRole('button', { name: /^(Lihat pesanan|View order)$/ }).first();
        if (await view.isVisible()) {
          await view.click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await expect(page.getByRole('dialog').getByRole('heading', { level: 3 }).first()).toBeVisible();
          await shoot(page, info, AREA, `audit-order${suffix}`);
          await page.keyboard.press('Escape');
        }

        await page.goto('/ops/tools');
        await expect(page.locator('article').first()).toBeVisible();
        await page.locator('article#tool-create_refund_request summary').click();
        await shoot(page, info, AREA, `tools${suffix}`);
        await shoot(page, info, AREA, `tools-full${suffix}`, { fullPage: true });

        await page.goto('/ops/system');
        await expect(page.locator('dl').first()).toBeVisible();
        await shoot(page, info, AREA, `system${suffix}`, { fullPage: true });
      });
    }
  }

  test('forbidden screen for an agent', async ({ page }, info) => {
    await loginViaApi(page, 'agent@cs.local');
    await page.goto('/ops');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await shoot(page, info, AREA, 'forbidden-agent');
  });
});
