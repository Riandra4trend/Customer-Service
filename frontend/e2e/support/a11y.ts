/**
 * Shared e2e checks (any area's spec may import them; only the foundation edits this file).
 *
 *   import { expectNoSeriousA11yViolations, expectNoHorizontalOverflow } from './support/a11y';
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** axe (WCAG 2.0/2.1 A + AA) with no serious or critical violations. `exclude`: CSS selectors to skip. */
export async function expectNoSeriousA11yViolations(page: Page, options: { exclude?: string[] } = {}): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  for (const selector of options.exclude ?? []) builder = builder.exclude(selector);
  const results = await builder.analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`),
    'serious/critical axe violations',
  ).toEqual([]);
}

/** The page never scrolls sideways (conventions: no horizontal overflow at 360px and up). */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'horizontal page overflow (px)').toBeLessThanOrEqual(0);
}

/** Every visible interactive element is at least `min` px tall and wide (touch layouts: 44). */
export async function expectTapTargets(page: Page, selector = 'a[href], button, input, select, textarea, [role="button"]', min = 44): Promise<void> {
  const small = await page.evaluate(
    ([sel, size]) =>
      Array.from(document.querySelectorAll<HTMLElement>(sel as string))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const hidden = r.width === 0 || r.height === 0 || style.visibility === 'hidden' || el.closest('.visually-hidden');
          return !hidden && (r.width < (size as number) || r.height < (size as number));
        })
        .map((el) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`),
    [selector, min] as const,
  );
  expect(small, `tap targets smaller than ${min}px`).toEqual([]);
}
