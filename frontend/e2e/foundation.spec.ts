import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations, expectTapTargets } from './support/a11y';
import { LOGIN_TIMEOUT, loginViaApi, loginViaUi, openSettings, openStaffNav, TEST_HEADERS } from './support/auth';
import { devHarnessAvailable, newProjectPage, shoot } from './support/screens';

const AREA = 'foundation';

/** The feature page has rendered: the lazy chunk is in. */
async function waitForStaffPage(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test.describe('sign-in and landing pages', () => {
  test('a customer signs in through the form and lands on Beranda at /', async ({ page }) => {
    await loginViaUi(page, 'budi@example.com');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Budi');
    await expect(page).toHaveTitle(/^(Beranda|Home) - Customer Service Platform$/);
    await expect(page.getByRole('navigation', { name: /^(Navigasi utama|Main navigation)$/ }).first().getByRole('link', { name: /^(Bantuan|Help)\b/ })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('an agent signs in through the form and lands on /crm', async ({ page }) => {
    await loginViaUi(page, 'agent@cs.local');
    await expect(page).toHaveURL(/\/crm$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Percakapan|Conversations/);
    await expect(page).toHaveTitle(/^(Percakapan|Conversations) - Customer Service Platform$/);
  });

  test('wrong password shows one generic error', async ({ page }) => {
    await page.setExtraHTTPHeaders(TEST_HEADERS);
    await page.goto('/login');
    await expect(page).toHaveTitle('Masuk - Customer Service Platform');
    await page.getByLabel(/^Email$/).fill('maya@example.com');
    await page.getByLabel(/^(Kata sandi|Password)$/).fill('not-the-password');
    await page.getByRole('button', { name: /^(Masuk|Sign in)$/ }).click();
    await expect(page.getByRole('alert')).toHaveText(/Email atau kata sandi salah|Invalid email or password/, { timeout: LOGIN_TIMEOUT });
    await expect(page).toHaveURL(/\/login/);
  });

  test('picking a demo account fills the form without submitting', async ({ page }) => {
    await page.goto('/login');
    const account = page.getByRole('button', { name: /Dimas Pratama/ });
    // The whole card is the accessible name: who it is, the role and the email.
    await expect(account).toHaveAccessibleName(/agent@cs\.local/);
    await account.click();
    await expect(page.getByLabel(/^Email$/)).toHaveValue('agent@cs.local');
    await expect(page.getByLabel(/^(Kata sandi|Password)$/)).toHaveValue('Demo123!');
    await expect(page).toHaveURL(/\/login/);
  });

  test('a signed-out deep link returns to it after sign-in', async ({ page }) => {
    await page.setExtraHTTPHeaders(TEST_HEADERS);
    await page.goto('/cms');
    await expect(page).toHaveURL(/\/login\?next=%2Fcms/);
    await page.getByLabel(/^Email$/).fill('viewer@cs.local');
    await page.getByLabel(/^(Kata sandi|Password)$/).fill('Demo123!');
    await page.getByRole('button', { name: /^(Masuk|Sign in)$/ }).click();
    await expect(page).toHaveURL(/\/cms$/, { timeout: LOGIN_TIMEOUT });
  });
});

test.describe('role-based navigation', () => {
  // Nav links may carry a live badge in their name ("Percakapan 1 pelanggan menunggu agen"): match the label only.
  test('a viewer sees only CRM and CMS in the navigation, and gets a 403 page on /ops', async ({ page }) => {
    await loginViaApi(page, 'viewer@cs.local');
    await page.goto('/crm');
    const nav = await openStaffNav(page);
    await expect(nav.getByRole('link', { name: /^(Percakapan|Conversations)\b/ })).toBeVisible();
    await expect(nav.getByRole('link', { name: /^(Basis pengetahuan|Knowledge base)\b/ })).toBeVisible();
    await expect(nav.getByRole('link', { name: /^(Operasional|Operations)\b/ })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.goto('/ops');
    await expect(page.getByRole('heading', { level: 1, name: /tidak memiliki akses|don't have access/ })).toBeVisible();
    await expect(page).toHaveURL(/\/ops$/);
  });

  test('a supervisor also sees Operations', async ({ page }) => {
    await loginViaApi(page, 'supervisor@cs.local');
    await page.goto('/crm');
    const nav = await openStaffNav(page);
    await expect(nav.getByRole('link', { name: /^(Operasional|Operations)\b/ })).toBeVisible();
    await nav.getByRole('link', { name: /^(Operasional|Operations)\b/ }).click();
    await expect(page).toHaveURL(/\/ops$/);
  });

  test('staff opening / go to their landing page; customers opening /crm go to /', async ({ page, browser }, info) => {
    await loginViaApi(page, 'km@cs.local');
    await page.goto('/');
    await expect(page).toHaveURL(/\/cms$/);

    const other = await newProjectPage(browser, info);
    await loginViaApi(other, 'siti@example.com');
    await other.goto('/crm');
    await expect(other).toHaveURL(/\/$/);
    await other.context().close();
  });
});

test.describe('session', () => {
  test('sign-out clears the session and protects pages again', async ({ page }) => {
    await loginViaApi(page, 'andi@example.com');
    // Akun has a sign-out button on every screen size (desktop also has one in the sidebar).
    await page.goto('/account');
    await page.getByRole('button', { name: /^(Keluar|Sign out)$/ }).last().click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('status').filter({ hasText: /Anda sudah keluar|You have signed out/ })).toBeVisible();
    expect(await page.evaluate(() => window.sessionStorage.getItem('cs.session'))).toBeNull();
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);
  });

  test('staff sign-out from the navigation', async ({ page }) => {
    await loginViaApi(page, 'agent2@cs.local');
    await page.goto('/crm');
    await openStaffNav(page);
    await page.getByRole('button', { name: /^(Keluar|Sign out)$/ }).last().click();
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe('realtime gateways', () => {
  test('staff and customer sockets authenticate over /ws through the dev proxy', async ({ page, browser }, info) => {
    const staff = await loginViaApi(page, 'viewer@cs.local');
    await page.goto('/login');
    const staffResult = await page.evaluate(async (token) => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/staff`;
      return new Promise<string[]>((resolve) => {
        const frames: string[] = [];
        const ws = new WebSocket(url);
        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
        ws.onmessage = (e) => {
          const f = JSON.parse(String(e.data)) as { type: string; topic?: string };
          frames.push(f.topic ? `${f.type}:${f.topic}` : f.type);
          if (f.type === 'auth.ok') ws.send(JSON.stringify({ type: 'subscribe', topic: 'crm' }));
          if (f.type === 'subscribed') {
            ws.close();
            resolve(frames);
          }
        };
        ws.onerror = () => resolve([...frames, 'error']);
        setTimeout(() => resolve([...frames, 'timeout']), 10_000);
      });
    }, staff.access_token);
    expect(staffResult).toEqual(['auth.ok', 'subscribed:crm']);

    const other = await newProjectPage(browser, info);
    const customer = await loginViaApi(other, 'putri@example.com');
    await other.goto('/login');
    const customerResult = await other.evaluate(async (token) => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/customer-service`;
      return new Promise<string>((resolve) => {
        const ws = new WebSocket(url);
        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
        ws.onmessage = (e) => {
          const f = JSON.parse(String(e.data)) as { type: string };
          ws.close();
          resolve(f.type);
        };
        ws.onerror = () => resolve('error');
        setTimeout(() => resolve('timeout'), 10_000);
      });
    }, customer.access_token);
    expect(customerResult).toBe('auth.ok');
    await other.context().close();
  });

  test("the app's own staff socket (provider + useStaffSocket) authenticates and subscribes", async ({ page, browser }, info) => {
    await loginViaApi(page, 'viewer@cs.local');
    test.skip(!(await devHarnessAvailable(page)), 'development server only');
    await expect(page.getByTestId('socket-state')).toHaveText(/open$/);
    await expect(page.getByTestId('socket-frames')).toContainText('subscribed:crm');

    const other = await newProjectPage(browser, info);
    await loginViaApi(other, 'putri@example.com');
    expect(await devHarnessAvailable(other)).toBe(true);
    await expect(other.getByTestId('socket-state')).toHaveText(/open$/);
    await other.context().close();
  });
});

test.describe('language and theme', () => {
  test('the language switch changes UI text and <html lang>', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('lang', 'id');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Masuk ke akun Anda');
    const menu = await openSettings(page);
    // Each language names itself in its own language.
    await expect(menu.getByRole('menuitemradio', { name: 'English' }).locator('[lang="en"]')).toHaveCount(1);
    await menu.getByRole('menuitemradio', { name: 'English' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to your account');
    await expect(page).toHaveTitle('Sign in - Customer Service Platform');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('the theme toggle switches data-theme and persists', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    let menu = await openSettings(page);
    await menu.getByRole('menuitemradio', { name: /^(Gelap|Dark)$/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    menu = await openSettings(page);
    await menu.getByRole('menuitemradio', { name: /^(Ikuti perangkat|Match device)$/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
});

test.describe('error pages', () => {
  test('unknown paths show a friendly 404 (h1, tab title) with a way back', async ({ page }) => {
    await page.goto('/halaman-yang-tidak-ada');
    await expect(page.getByRole('heading', { level: 1, name: /^(Halaman tidak ditemukan|Page not found)$/ })).toBeVisible();
    await expect(page).toHaveTitle(/^(Halaman tidak ditemukan|Page not found) - Customer Service Platform$/);
    await page.getByRole('link', { name: /Kembali ke halaman utama|Back to the main page/ }).click();
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('shared overlays (development component page)', () => {
  test('dialogs open centred; a toast raised on top of a dialog is inside it, readable and dismissable', async ({ page }) => {
    test.skip(!(await devHarnessAvailable(page)), 'development server only');
    await page.getByRole('button', { name: /^(Buka dialog|Open dialog)$/ }).click();
    const dialog = page.getByRole('dialog', { name: /Ubah catatan kasus|Edit case note/ });
    await expect(dialog).toBeVisible();
    // Measure after the opening animation (it slides up 8px): mid-animation boxes made this flaky on slow machines.
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = await dialog.boundingBox();
    const viewport = page.viewportSize();
    expect(box && viewport).toBeTruthy();
    if (box && viewport) {
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
      expect(Math.abs(box.y + box.height / 2 - viewport.height / 2)).toBeLessThanOrEqual(2);
    }
    await dialog.getByRole('button', { name: /^(Simpan catatan|Save note)$/ }).click();
    const toast = dialog.getByText(/Catatan gagal disimpan|The note could not be saved/);
    await expect(toast).toBeVisible();
    // On top of the backdrop (not inert): the point in the toast's middle hits the toast.
    const hit = await toast.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!top && el.contains(top);
    });
    expect(hit).toBe(true);
    await shoot(page, test.info(), AREA, 'dialog-with-toast');
    await dialog.getByRole('button', { name: /^(Tutup pemberitahuan|Dismiss notification)$/ }).click();
    await expect(toast).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('a failed confirmation stays open and says why, inside the dialog', async ({ page }) => {
    test.skip(!(await devHarnessAvailable(page)), 'development server only');
    await page.getByRole('button', { name: /^(Buka konfirmasi|Open confirmation)$/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^(Setujui refund|Approve refund)$/ }).click();
    await expect(dialog.getByRole('alert')).toHaveText(/Refund already approved/);
    await expect(dialog).toBeVisible();
    await shoot(page, test.info(), AREA, 'confirm-error');
  });

  test('row menus open outside their scroll container and stay in the viewport', async ({ page }) => {
    test.skip(!(await devHarnessAvailable(page)), 'development server only');
    const trigger = page.getByRole('button', { name: /(Opsi untuk|Options for) ORD-50015/ });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const menu = page.getByRole('menu', { name: /(Opsi untuk|Options for) ORD-50015/ });
    await expect(menu).toBeVisible();
    const item = menu.getByRole('menuitem').last();
    const hit = await item.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { visible: !!top && el.contains(top), inViewport: r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth };
    });
    expect(hit).toEqual({ visible: true, inViewport: true });
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test.describe('staff shell layout', () => {
  test('sidebar brand and top bar share one header height; collapsed links fill the rail with unclipped tooltips', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'the sidebar is a drawer on mobile');
    await loginViaApi(page, 'supervisor@cs.local');
    await page.goto('/crm');
    await waitForStaffPage(page);
    const edges = await page.evaluate(() => ({
      brand: document.querySelector('aside > div')?.getBoundingClientRect().bottom,
      topbar: document.querySelector('header')?.getBoundingClientRect().bottom,
    }));
    expect(edges.brand).toBe(edges.topbar);

    await page.getByRole('button', { name: /^(Ciutkan panel samping|Collapse sidebar)$/ }).click();
    const link = page.getByRole('navigation').first().getByRole('link', { name: /Basis pengetahuan|Knowledge base/ });
    const linkBox = await link.boundingBox();
    expect(linkBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    await link.hover();
    const tip = page.locator('[data-trigger="hover"]');
    await expect(tip).toBeVisible();
    const tipBox = await tip.boundingBox();
    expect((tipBox?.x ?? 0) + (tipBox?.width ?? 0)).toBeGreaterThan(80); // outside the 68px rail, not clipped
    const navScroll = await page.evaluate(() => {
      const nav = document.querySelector('aside nav');
      return nav ? nav.scrollWidth - nav.clientWidth : -1;
    });
    expect(navScroll).toBe(0);
    await shoot(page, test.info(), AREA, 'staff-collapsed-tooltip');
    await page.getByRole('button', { name: /^(Lebarkan panel samping|Expand sidebar)$/ }).click();
  });

  test('customer header controls are 44px tap targets on touch screens', async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile', 'touch layout');
    await loginViaApi(page, 'dewi@example.com');
    await page.goto('/');
    await expect(page.getByRole('banner')).toContainText('Dewi');
    await expectTapTargets(page, 'header a[href], header button');
    // The bottom navigation too.
    await expectTapTargets(page, 'nav a[href]');
  });
});

test.describe('accessibility', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`login page has no serious axe violations (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/login');
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      await expect(page.getByRole('heading', { name: /Akun demo|Demo accounts/ })).toBeVisible();
      await expectNoSeriousA11yViolations(page);
      await expectNoHorizontalOverflow(page);
    });
  }

  test('staff and customer shells have no serious axe violations', async ({ page, browser }, info) => {
    await loginViaApi(page, 'admin@cs.local');
    await page.goto('/crm');
    await waitForStaffPage(page);
    await expectNoSeriousA11yViolations(page);
    await expectNoHorizontalOverflow(page);

    const customer = await newProjectPage(browser, info);
    await loginViaApi(customer, 'maya@example.com');
    await customer.goto('/');
    await expect(customer.getByRole('heading', { level: 1 })).toContainText('Maya');
    await expect(customer.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expectNoSeriousA11yViolations(customer);
    await customer.goto('/orders');
    await expect(customer.getByRole('heading', { level: 1 })).toHaveText(/Pesanan Saya|My Orders/);
    await expectNoSeriousA11yViolations(customer);
    await customer.context().close();
  });
});

test.describe('screenshots', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`login, both shells, 404 and the knowledge viewer (${scheme})`, async ({ page, browser }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: /Akun demo|Demo accounts/ })).toBeVisible();
      await shoot(page, info, AREA, 'login', { fullPage: true });
      await page.goto('/halaman-yang-tidak-ada');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await shoot(page, info, AREA, 'not-found');

      const staff = await newProjectPage(browser, info, scheme);
      await loginViaApi(staff, 'supervisor@cs.local');
      await staff.goto('/crm');
      await waitForStaffPage(staff);
      await expect(staff.getByRole('heading', { level: 1 })).toHaveText(/Percakapan|Conversations/);
      await shoot(staff, info, AREA, 'staff-shell');
      if (info.project.name === 'mobile') {
        await openStaffNav(staff);
        await staff.waitForTimeout(400);
        await shoot(staff, info, AREA, 'staff-nav');
        await staff.keyboard.press('Escape');
      }
      await openSettings(staff);
      await shoot(staff, info, AREA, 'settings-menu');
      await staff.keyboard.press('Escape');

      // A published public document with at least two sections, cited at its second section.
      const docs = (await (await staff.request.get('/api/cms/documents', { headers: await authHeader(staff) })).json()) as {
        documents: { audience: string; published_version: { id: string } | null }[];
      };
      let viewerPath: string | null = null;
      for (const d of docs.documents.filter((x) => x.audience === 'PUBLIC' && x.published_version)) {
        const id = d.published_version?.id ?? '';
        const v = (await (await staff.request.get(`/api/knowledge/versions/${id}`, { headers: await authHeader(staff) })).json()) as {
          sections: { chunk_id: string }[];
        };
        if (v.sections.length >= 2) {
          viewerPath = `/knowledge/${id}#${v.sections[1]?.chunk_id ?? ''}`;
          break;
        }
      }
      await staff.context().close();

      const customer = await newProjectPage(browser, info, scheme);
      await loginViaApi(customer, 'budi@example.com');
      await customer.goto('/');
      await expect(customer.getByRole('heading', { level: 1 })).toContainText('Budi');
      await shoot(customer, info, AREA, 'customer-home');
      await customer.goto('/help');
      await expect(customer.getByRole('region', { name: /^(Percakapan dengan|Conversation with)/ })).toBeVisible();
      await shoot(customer, info, AREA, 'customer-shell');
      if (viewerPath) {
        await customer.goto(viewerPath);
        await expect(customer.getByText(/Bagian yang dikutip|Cited section/)).toBeVisible();
        await customer.waitForTimeout(500); // smooth scroll to the cited section
        await shoot(customer, info, AREA, 'knowledge-cited');
      }
      await customer.context().close();
    });
  }
});

/** Bearer header of the session a page was seeded with by loginViaApi. */
async function authHeader(page: Page): Promise<Record<string, string>> {
  const token = await page.evaluate(() => {
    const raw = window.sessionStorage.getItem('cs.session');
    return raw ? (JSON.parse(raw) as { token: string }).token : '';
  });
  return { Authorization: `Bearer ${token}` };
}
