/**
 * Pure rules of the commerce pages (unit tested in logic.test.ts): option picking and validation, the options
 * payload the checkout API takes, cart selection math, the CheckoutIn body for quotes and orders, and the
 * client_request_id reuse that makes "Buat Pesanan" safe to retry.
 */
import type { CartLine, CartOptions, CartStore, MarketCartGroup } from '../../lib/cart';
import type {
  CheckoutIn,
  CheckoutItemIn,
  CheckoutOptions,
  IDR,
  PaymentMethod,
  ProductOptionGroup,
  ProductSort,
  ShopVoucher,
  StoreCard,
  StoreSort,
  Vertical,
} from '../../lib/api/types';
import { PRODUCT_SORTS, STORE_SORTS } from '../../lib/api/types';

// ------------------------------------------------------------------------------------------ options

/** UI state of an option picker: chosen labels per group (single choice groups hold at most one). */
export type OptionSelection = Readonly<Record<string, readonly string[]>>;

export type OptionIssueKind = 'required' | 'single' | 'max' | 'unknown';

export interface OptionIssue {
  group: string;
  kind: OptionIssueKind;
}

/** Selection of a cart line's options (to edit the line in the option sheet). */
export function selectionFromOptions(options: CartOptions | null | undefined): OptionSelection {
  const out: Record<string, readonly string[]> = {};
  for (const [group, value] of Object.entries(options ?? {})) out[group] = typeof value === 'string' ? [value] : [...value];
  return out;
}

/** Most values a group takes: 1 for a single choice, `max` (or every value) for a multi choice. */
export function groupLimit(group: ProductOptionGroup): number {
  if (!group.multi) return 1;
  return group.max && group.max > 0 ? group.max : group.values.length;
}

/**
 * Taps a value. Single choice: picks it (tapping the chosen value of an optional group clears it). Multi choice:
 * toggles it; a value over the group's `max` is ignored (the picker disables the rest).
 */
export function toggleOption(groups: readonly ProductOptionGroup[], selection: OptionSelection, groupName: string, label: string): OptionSelection {
  const group = groups.find((g) => g.name === groupName);
  if (!group || !group.values.some((v) => v.label === label)) return selection;
  const current = selection[groupName] ?? [];
  let next: readonly string[];
  if (!group.multi) {
    next = current.includes(label) && !group.required ? [] : [label];
  } else if (current.includes(label)) {
    next = current.filter((l) => l !== label);
  } else {
    if (current.length >= groupLimit(group)) return selection;
    // Keep the catalog order so the summary and the payload never depend on the tap order.
    next = group.values.map((v) => v.label).filter((l) => l === label || current.includes(l));
  }
  return { ...selection, [groupName]: next };
}

/** Problems that block "Masukkan Keranjang": a required group without a value, too many values, unknown values. */
export function validateOptions(groups: readonly ProductOptionGroup[], selection: OptionSelection): OptionIssue[] {
  const issues: OptionIssue[] = [];
  for (const group of groups) {
    const chosen = selection[group.name] ?? [];
    if (chosen.some((label) => !group.values.some((v) => v.label === label))) issues.push({ group: group.name, kind: 'unknown' });
    else if (group.required && chosen.length === 0) issues.push({ group: group.name, kind: 'required' });
    else if (!group.multi && chosen.length > 1) issues.push({ group: group.name, kind: 'single' });
    else if (group.multi && chosen.length > groupLimit(group)) issues.push({ group: group.name, kind: 'max' });
  }
  for (const name of Object.keys(selection)) {
    if ((selection[name]?.length ?? 0) > 0 && !groups.some((g) => g.name === name)) issues.push({ group: name, kind: 'unknown' });
  }
  return issues;
}

/**
 * The `options` the cart keeps and the checkout API takes: `{ "Warna": "Hitam", "Tambahan": ["Telur ceplok"] }`
 * (single choice = the label, multi = labels in catalog order). Empty groups are left out; undefined when
 * nothing is chosen.
 */
export function optionsPayload(groups: readonly ProductOptionGroup[], selection: OptionSelection): CheckoutOptions | undefined {
  const out: CheckoutOptions = {};
  for (const group of groups) {
    const chosen = group.values.map((v) => v.label).filter((l) => (selection[group.name] ?? []).includes(l));
    if (chosen.length === 0) continue;
    out[group.name] = group.multi ? chosen : chosen[0];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Sum of the chosen add-on prices (added to the product price per unit). */
export function optionsExtra(groups: readonly ProductOptionGroup[], selection: OptionSelection): IDR {
  let extra = 0;
  for (const group of groups) {
    for (const value of group.values) if ((selection[group.name] ?? []).includes(value.label)) extra += value.price;
  }
  return extra;
}

/** Human summary like the server's `variant`: "Hitam, 42" / "Level 3, + Telur ceplok"; null when nothing chosen. */
export function variantSummary(groups: readonly ProductOptionGroup[], selection: OptionSelection): string | null {
  const parts: string[] = [];
  for (const group of groups) {
    for (const value of group.values) {
      if ((selection[group.name] ?? []).includes(value.label)) parts.push(group.multi ? `+ ${value.label}` : value.label);
    }
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

// ------------------------------------------------------------------------------------------ cart math

export interface CartGroupView {
  store: CartStore;
  lines: CartLine[];
  selectedLines: CartLine[];
  allSelected: boolean;
  someSelected: boolean;
  /** Sum of selected quantities. */
  selectedQuantity: number;
  selectedSubtotal: IDR;
}

export interface CartSelection {
  groups: CartGroupView[];
  /** Number of ticked lines ("Checkout (n)" counts lines like Shopee). */
  selectedLines: number;
  selectedQuantity: number;
  selectedSubtotal: IDR;
  /** Stores with at least one ticked line (= orders the checkout creates). */
  selectedStores: number;
  totalLines: number;
  allSelected: boolean;
  someSelected: boolean;
}

/** Shopee-style selection state of the MARKET cart: per store and overall. */
export function cartSelection(market: readonly MarketCartGroup[]): CartSelection {
  const groups = market.map((g): CartGroupView => {
    const selectedLines = g.lines.filter((l) => l.selected);
    return {
      store: g.store,
      lines: g.lines,
      selectedLines,
      allSelected: g.lines.length > 0 && selectedLines.length === g.lines.length,
      someSelected: selectedLines.length > 0 && selectedLines.length < g.lines.length,
      selectedQuantity: selectedLines.reduce((n, l) => n + l.quantity, 0),
      selectedSubtotal: selectedLines.reduce((n, l) => n + l.unitPrice * l.quantity, 0),
    };
  });
  const totalLines = groups.reduce((n, g) => n + g.lines.length, 0);
  const selectedLines = groups.reduce((n, g) => n + g.selectedLines.length, 0);
  return {
    groups,
    selectedLines,
    selectedQuantity: groups.reduce((n, g) => n + g.selectedQuantity, 0),
    selectedSubtotal: groups.reduce((n, g) => n + g.selectedSubtotal, 0),
    selectedStores: groups.filter((g) => g.selectedLines.length > 0).length,
    totalLines,
    allSelected: totalLines > 0 && selectedLines === totalLines,
    someSelected: selectedLines > 0 && selectedLines < totalLines,
  };
}

/** Only the ticked lines, store groups without any dropped (what the market checkout orders). */
export function selectedGroups(market: readonly MarketCartGroup[]): MarketCartGroup[] {
  return market.map((g) => ({ store: g.store, lines: g.lines.filter((l) => l.selected) })).filter((g) => g.lines.length > 0);
}

// ------------------------------------------------------------------------------------------ checkout body

/** Server limits (api-commerce handoff section 4). */
export const MAX_CHECKOUT_GROUPS = 10;
export const MAX_LINES_PER_GROUP = 30;
export const ADDRESS_MAX = 255;
export const ORDER_NOTES_MAX = 500;
export const ITEM_NOTES_MAX = 255;

function clean(value: string | null | undefined, max: number): string | undefined {
  const v = (value ?? '').trim();
  return v ? v.slice(0, max) : undefined;
}

/** A cart line as a checkout item (options exactly as labelled; FOOD keeps the note for the restaurant). */
export function lineToItem(line: CartLine, vertical: Vertical): CheckoutItemIn {
  const item: CheckoutItemIn = { product_id: line.productId, quantity: line.quantity };
  if (line.options && Object.keys(line.options).length > 0) {
    const options: CheckoutOptions = {};
    for (const [group, value] of Object.entries(line.options)) options[group] = typeof value === 'string' ? value : [...value];
    item.options = options;
  }
  const notes = vertical === 'FOOD' ? clean(line.notes, ITEM_NOTES_MAX) : undefined;
  if (notes) item.notes = notes;
  return item;
}

export interface CheckoutChoices {
  voucherCode?: string | null;
  paymentMethod?: PaymentMethod | null;
  /** Only when the customer changed it (omitted = the default address on the server). */
  address?: string | null;
  notes?: string | null;
}

function withChoices(body: CheckoutIn, choices: CheckoutChoices): CheckoutIn {
  const voucher = clean(choices.voucherCode, 40)?.toUpperCase();
  if (voucher) body.voucher_code = voucher;
  if (choices.paymentMethod) body.payment_method = choices.paymentMethod;
  const address = clean(choices.address, ADDRESS_MAX);
  if (address) body.address = address;
  const notes = clean(choices.notes, ORDER_NOTES_MAX);
  if (notes) body.notes = notes;
  return body;
}

/** Quote / checkout body of the MARKET cart: ticked lines, one group per store, the chosen courier per store. */
export function buildMarketCheckout(
  market: readonly MarketCartGroup[],
  choices: CheckoutChoices & { shipping?: Readonly<Record<string, string | undefined>> } = {},
): CheckoutIn | null {
  const groups = selectedGroups(market);
  if (groups.length === 0) return null;
  return withChoices(
    {
      vertical: 'MARKET',
      groups: groups.map((g) => {
        const courier = choices.shipping?.[g.store.id];
        return { merchant_id: g.store.id, items: g.lines.map((l) => lineToItem(l, 'MARKET')), ...(courier ? { shipping_option: courier } : {}) };
      }),
    },
    choices,
  );
}

/** Quote / checkout body of the FOOD cart (one restaurant, notes per item, no courier choice). */
export function buildFoodCheckout(restaurantId: string | null | undefined, lines: readonly CartLine[], choices: CheckoutChoices = {}): CheckoutIn | null {
  if (!restaurantId || lines.length === 0) return null;
  return withChoices({ vertical: 'FOOD', groups: [{ merchant_id: restaurantId, items: lines.map((l) => lineToItem(l, 'FOOD')) }] }, choices);
}

export type CheckoutLimitIssue = 'too_many_stores' | 'too_many_lines';

/** Client-side check of the server limits before quoting (a clear message instead of a 400). */
export function checkoutLimitIssue(body: CheckoutIn | null): CheckoutLimitIssue | null {
  if (!body) return null;
  if (body.groups.length > MAX_CHECKOUT_GROUPS) return 'too_many_stores';
  if (body.groups.some((g) => g.items.length > MAX_LINES_PER_GROUP)) return 'too_many_lines';
  return null;
}

// ------------------------------------------------------------------------------------------ idempotency

export interface RequestAttempt {
  id: string;
  /** Serialised body the id belongs to. */
  key: string;
}

export function newRequestId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * One client_request_id per checkout attempt: the same body (a retry after a network error or a 409
 * `checkout_in_progress`) reuses the id so the server answers with the orders it already created; a changed
 * cart, voucher, payment or address is a new attempt with a new id.
 */
export function requestIdFor(previous: RequestAttempt | null, body: CheckoutIn, make: () => string = newRequestId): RequestAttempt {
  const key = JSON.stringify(body);
  if (previous && previous.key === key) return previous;
  return { id: make(), key };
}

// ------------------------------------------------------------------------------------------ vouchers

/** How much more the customer must spend for a voucher's minimum (0 = reached). */
export function voucherShortfall(voucher: Pick<ShopVoucher, 'min_spend'>, subtotal: IDR): IDR {
  return Math.max(0, (voucher.min_spend ?? 0) - subtotal);
}

/** Vouchers that fit this checkout first (usable, then by smallest shortfall), unusable last. */
export function sortVouchers(vouchers: readonly ShopVoucher[], subtotal: IDR, merchantIds: readonly string[] = []): ShopVoucher[] {
  const fits = (v: ShopVoucher) => !v.merchant_ids?.length || v.merchant_ids.some((id) => merchantIds.includes(id));
  const rank = (v: ShopVoucher) => (v.usable === false ? 2 : fits(v) ? 0 : 1);
  return [...vouchers].sort((a, b) => rank(a) - rank(b) || voucherShortfall(a, subtotal) - voucherShortfall(b, subtotal));
}

// ------------------------------------------------------------------------------------------ catalog helpers

export function parseProductSort(value: string | null | undefined): ProductSort {
  return (PRODUCT_SORTS as readonly string[]).includes(value ?? '') ? (value as ProductSort) : 'popular';
}

export function parseStoreSort(value: string | null | undefined): StoreSort {
  return (STORE_SORTS as readonly string[]).includes(value ?? '') ? (value as StoreSort) : 'popular';
}

/** Non-negative whole rupiah from a URL / input value, else null. */
export function parsePrice(value: string | null | undefined): number | null {
  const digits = (value ?? '').replace(/[^\d]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Minimum rating filter (client-side: the catalog API has no rating filter): 4 or 4.5, else null. */
export function parseMinRating(value: string | null | undefined): 4 | 4.5 | null {
  return value === '4' ? 4 : value === '4.5' ? 4.5 : null;
}

/** Discount for a strike-through price (the server's `discount_percent` when present). */
export function discountPercent(price: IDR, original: IDR | null | undefined, given?: number | null): number | null {
  if (typeof given === 'number' && given > 0) return given;
  if (!original || original <= price) return null;
  return Math.round(((original - price) / original) * 100);
}

/** "09.00" from "09.00–22.00" (en dash or hyphen). */
export function opensAt(openHours: string | null | undefined): string | null {
  const first = (openHours ?? '').split(/[–-]/)[0]?.trim();
  return first ? first : null;
}

/** "00.00–24.00" (or the same start and end): open around the clock, shown as "24 jam" instead of the range. */
export function openAllDay(openHours: string | null | undefined): boolean {
  const m = /^\s*(\d{1,2})[.:](\d{2})\s*[–—-]\s*(\d{1,2})[.:](\d{2})\s*$/.exec(openHours ?? '');
  if (!m) return false;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  return start === end || (start === 0 && end === 24 * 60);
}

/** First cuisine word ("Ayam, Indonesia" -> "ayam"): the restaurant's tile. */
export function cuisineSlug(store: Pick<StoreCard, 'cuisine'>): string {
  return (store.cuisine ?? '').split(',')[0]?.trim().toLowerCase() ?? '';
}

/** Store reference kept in the cart (what the cart page and the shell need). */
export function cartStoreOf(store: Pick<StoreCard, 'id' | 'name' | 'badge' | 'city'>): CartStore {
  return { id: store.id, name: store.name, badge: store.badge, city: store.city };
}
