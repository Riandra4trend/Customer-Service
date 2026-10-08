import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations } from './support/a11y';
import { loginViaApi } from './support/auth';
import { shoot } from './support/screens';

const AREA = 'cms';

/**
 * The knowledge base for a knowledge manager: the library, a document with its versions, its chunks, and every
 * section of the CMS navigation. Read-only (nothing is uploaded or published), so it is safe on a shared backend.
 */

function sections(page: Page) {
  return page.getByRole('navigation', { name: /^(Bagian basis pengetahuan|Knowledge base sections)$/ });
}

const SECTION_PAGES: { link: RegExp; h1: RegExp; path: RegExp }[] = [
  { link: /^(Tinjauan|Review)/, h1: /^(Antrean tinjauan|Review queue)$/, path: /\/cms\/review$/ },
  { link: /^(Pemrosesan|Processing)$/, h1: /^(Pemrosesan dokumen|Document processing)$/, path: /\/cms\/jobs$/ },
  { link: /^(Uji pencarian|Search test)$/, h1: /^(Uji pencarian|Search test)$/, path: /\/cms\/search$/ },
  { link: /^(Aturan kebijakan|Policy rules)$/, h1: /^(Aturan kebijakan|Policy rules)$/, path: /\/cms\/policies$/ },
  { link: /^(Kategori|Categories)$/, h1: /^(Kategori|Categories)$/, path: /\/cms\/categories$/ },
];

test.describe('knowledge base (CMS)', () => {
  test('library, a document, its chunks and the retrieval test', async ({ page }, info) => {
    await loginViaApi(page, 'km@cs.local');
    await page.goto('/cms');
    await expect(page.getByRole('heading', { level: 1, name: /^(Dokumen pengetahuan|Knowledge documents)$/ })).toBeVisible();
    const firstDoc = page.getByRole('table').getByRole('link').first();
    await expect(firstDoc).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await shoot(page, info, AREA, 'library');
    await expectNoSeriousA11yViolations(page);

    const title = ((await firstDoc.textContent()) ?? '').trim();
    await firstDoc.click();
    await expect(page).toHaveURL(/\/cms\/d\//);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /^(Versi|Versions)$/ })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await shoot(page, info, AREA, 'document');

    const chunks = page.getByRole('link', { name: /^(Lihat potongan|View chunks)$/ }).first();
    if (await chunks.isVisible()) {
      await chunks.click();
      await expect(page).toHaveURL(/\/cms\/v\/[^/]+\/chunks$/);
      await expect(page.getByRole('heading', { level: 1, name: /^(Potongan teks|Chunks)/ })).toBeVisible();
      await expect(page.getByRole('list', { name: /^(Daftar potongan|Chunk list)$/ })).toBeVisible();
      await shoot(page, info, AREA, 'chunks');
    }

    await sections(page).getByRole('link', { name: /^(Uji pencarian|Search test)$/ }).click();
    await page.getByRole('button', { name: /refund/i }).first().click();
    await expect(page.getByRole('heading', { level: 2, name: /^(Hasil untuk|Results for)/ })).toBeVisible();
    await expect(page.locator('ol li').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await shoot(page, info, AREA, 'search');
  });

  test('every section of the CMS navigation is a working page', async ({ page }, info) => {
    await loginViaApi(page, 'km@cs.local');
    await page.goto('/cms');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const s of SECTION_PAGES) {
      await sections(page).getByRole('link', { name: s.link }).click();
      await expect(page).toHaveURL(s.path);
      await expect(page.getByRole('heading', { level: 1, name: s.h1 })).toBeVisible();
      await expect(sections(page).getByRole('link', { name: s.link })).toHaveAttribute('aria-current', 'page');
      await expectNoHorizontalOverflow(page);
    }
    await shoot(page, info, AREA, 'categories');
  });

  test('policy rules show the three policies; only someone else can activate a new set', async ({ page }, info) => {
    await loginViaApi(page, 'km@cs.local');
    await page.goto('/cms/policies');
    for (const name of [/^(Refund)$/, /^(Pembatalan|Cancellation)$/, /^(Pembayaran ganda|Double payment)$/]) {
      await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    }
    // A knowledge manager drafts rule sets; activating them is for a supervisor or admin.
    await expect(page.getByRole('button', { name: /^(Buat set aturan|Create rule set)$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Aktifkan|Activate)/ })).toHaveCount(0);
    await shoot(page, info, AREA, 'policies', { fullPage: true });
    await expectNoSeriousA11yViolations(page);
  });
});
