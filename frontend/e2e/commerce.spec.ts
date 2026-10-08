import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations } from './support/a11y';
import { loginViaApi } from './support/auth';
import { shoot } from './support/screens';

const AREA = 'commerce';
const CUSTOMER = 'budi@example.com';

/** The visible one of a control that exists twice (in-flow on desktop, sticky bar on phones). */
function visibleButton(page: Page, name: string | RegExp) {
  return page.getByRole('button', { name }).filter({ visible: true }).first();
}

test.describe('commerce: order from the catalog', () => {
  test('market: product variant -> cart -> checkout with e-wallet -> order detail', async ({ page }, info) => {
    await loginViaApi(page, CUSTOMER);
    await page.goto('/shop');
    await expect(page.getByRole('heading', { level: 1, name: /^(Belanja|Shop)$/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^(Produk terlaris|Best sellers)$/ })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Product page: the required variant blocks "add to cart" until it is picked.
    await page.goto('/shop/product/PRD-10102');
    await expect(page.getByRole('heading', { level: 1, name: 'Mouse Wireless Lumo M2' })).toBeVisible();
    await visibleButton(page, /^(Masukkan Keranjang|Add to cart)$/).click();
    await expect(page.getByText(/^(Pilih Warna dulu|Pick a Warna first)$/)).toBeVisible();
    await page.getByRole('group', { name: /Warna/ }).getByText('Hitam', { exact: true }).click();
    await visibleButton(page, /^(Masukkan Keranjang|Add to cart)$/).click();
    await expect(page.getByText(/^(Ditambahkan ke keranjang|Added to your cart)$/).first()).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await shoot(page, info, AREA, 'product');

    // Cart: grouped by store, the line is ticked, Checkout (1).
    await page.goto('/cart');
    await expect(page.getByRole('heading', { level: 1, name: /^(Keranjang|Cart)$/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Lumo Gadget Official/ })).toBeVisible();
    await expect(page.getByText(/^(Varian|Variant): Hitam$/)).toBeVisible();
    await visibleButton(page, /^Checkout \(1\)$/).click();

    // Checkout: live quote, e-wallet is the default, place the order.
    await expect(page).toHaveURL(/\/checkout$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Checkout' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^(Dompet digital|E-wallet)/ })).toBeChecked();
    const place = visibleButton(page, /^(Buat Pesanan|Place order)$/);
    await expect(place).toBeEnabled({ timeout: 20_000 });
    await expectNoSeriousA11yViolations(page);
    await shoot(page, info, AREA, 'checkout');
    await place.click();

    // One store = one order: straight to its detail page; the cart is empty again.
    await expect(page).toHaveURL(/\/orders\/ORD-\d+$/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Mouse Wireless Lumo M2').first()).toBeVisible();
    await expect(page.getByText(/^(Dompet digital|E-wallet)$/).first()).toBeVisible();
    await page.goto('/cart');
    await expect(page.getByRole('heading', { name: /^(Keranjang masih kosong|Your cart is empty)$/ })).toBeVisible();
  });

  test('food: dish with options -> checkout -> order advances to "Pesanan tiba" -> complaint available', async ({ page }, info) => {
    test.setTimeout(120_000);
    await loginViaApi(page, CUSTOMER);
    await page.goto('/food/restaurant/MER-21');
    await expect(page.getByRole('heading', { level: 1, name: 'Ayam Geprek Juara' })).toBeVisible();

    // Option sheet: the required spice level, an add-on, a note for the restaurant and the quantity.
    await page.getByRole('button', { name: /^(Tambah|Add) Ayam Geprek Original$/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Ayam Geprek Original' });
    await expect(sheet.getByText('Level pedas').first()).toBeVisible();
    await sheet.getByRole('button', { name: /^(Tambah ke keranjang|Add to cart)/ }).click();
    await expect(sheet.getByText(/^(Pilih Level pedas dulu|Pick a Level pedas first)$/)).toBeVisible();
    await sheet.getByText('Level 3', { exact: true }).click();
    await sheet.getByText('Telur ceplok', { exact: true }).click();
    await sheet.getByRole('textbox', { name: /^(Catatan untuk restoran|Note for the restaurant)$/ }).fill('tanpa sambal');
    await expectNoSeriousA11yViolations(page);
    await shoot(page, info, AREA, 'option-sheet');
    await sheet.getByRole('button', { name: /^(Tambah ke keranjang|Add to cart) · Rp26\.000$/ }).click();
    await expect(sheet).toBeHidden();

    // Sticky cart bar -> food checkout.
    await page.getByRole('link', { name: /^(Keranjang makanan|Food cart)/ }).click();
    await expect(page).toHaveURL(/\/food\/checkout$/);
    await expect(page.getByText('Level 3, + Telur ceplok')).toBeVisible();
    await expect(page.getByText(/tanpa sambal/)).toBeVisible();
    await expect(page.getByRole('radio', { name: /^(Tunai|Cash)/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Virtual Account|virtual account/ })).toHaveCount(0);
    const place = visibleButton(page, /^(Pesan Sekarang|Order now)$/);
    await expect(place).toBeEnabled({ timeout: 20_000 });
    await expectNoHorizontalOverflow(page);
    await shoot(page, info, AREA, 'food-checkout');
    await place.click();

    // Order detail: the demo control moves it (the simulator may move it too) until it arrived.
    await expect(page).toHaveURL(/\/orders\/ORD-\d+$/, { timeout: 20_000 });
    await expect(page.getByText('Ayam Geprek Original').first()).toBeVisible();
    const arrived = page.getByText(/^(Pesanan tiba|Delivered)$/).first();
    for (let i = 0; i < 8 && !(await arrived.isVisible()); i += 1) {
      const advance = page.getByRole('button', { name: /^(Lanjutkan status \(demo\)|Advance status \(demo\))$/ });
      if (await advance.isVisible()) await advance.click();
      await page.waitForTimeout(1500);
    }
    await expect(arrived).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /^(Ajukan Komplain|File a complaint)$/ }).first()).toBeVisible();
    await shoot(page, info, AREA, 'food-delivered');
  });
});
