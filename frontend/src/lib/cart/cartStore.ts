/**
 * Client-side carts of one customer (SPEC v2 sections 1 and 10): a MARKET cart grouped by store (checkout
 * creates one order per store, like Shopee) and a FOOD cart that holds ONE restaurant (adding from another
 * restaurant asks to replace the cart, like GoFood).
 *
 * Everything here is pure (state in, state out) so the rules are unit tested; `useCart` (./useCart) wires it
 * to React and localStorage. The server is the source of truth for prices: the checkout page re-quotes on
 * every change, the cart only remembers what the customer picked.
 */
import type { IDR, MerchantBadge, Vertical } from '../api/types';

/** Chosen options exactly as the catalog labels them: `{ "Warna": "Hitam", "Tambahan": ["Telur ceplok"] }`. */
export type CartOptions = Readonly<Record<string, string | readonly string[]>>;

export interface CartStore {
  /** Merchant id ("MER-21"). */
  id: string;
  name: string;
  badge?: MerchantBadge | null;
  city?: string | null;
}

export interface CartLine {
  /** Stable identity of the line: product + chosen options (+ food note). See `cartLineKey`. */
  key: string;
  productId: string;
  merchantId: string;
  name: string;
  /** Price per unit including the chosen add-ons (display only; the quote decides). */
  unitPrice: IDR;
  quantity: number;
  options?: CartOptions;
  /** Human summary of the options ("Hitam, 42" / "Level 3, + Telur ceplok"). */
  variant?: string | null;
  /** Note for the restaurant (FOOD). */
  notes?: string | null;
  /** Item category / dish slug for the thumbnail tile. */
  category?: string | null;
  /** Upper bound for the quantity stepper (stock); default MAX_QUANTITY. */
  maxQuantity?: number | null;
  /** MARKET: ticked for checkout (Shopee-style select). FOOD lines are always ordered. */
  selected: boolean;
  /** ISO time the line was added (newest store first in the cart page). */
  addedAt: string;
}

export interface MarketCartGroup {
  store: CartStore;
  lines: CartLine[];
}

export interface CartState {
  version: 1;
  /** Store groups, most recently touched first. */
  market: MarketCartGroup[];
  food: { restaurant: CartStore | null; lines: CartLine[] };
}

export const MAX_QUANTITY = 99;

export const EMPTY_CART: CartState = { version: 1, market: [], food: { restaurant: null, lines: [] } };

export interface CartCounts {
  /** Sum of quantities in the MARKET cart. */
  market: number;
  /** Sum of quantities in the FOOD cart. */
  food: number;
  /** Both carts (the shell badge). */
  total: number;
}

export type NewCartLine = Omit<CartLine, 'key' | 'selected' | 'addedAt' | 'merchantId'> & { selected?: boolean };

/** Same product with the same options (and the same note for food) is one line; anything else is a new line. */
export function cartLineKey(productId: string, options?: CartOptions, notes?: string | null): string {
  const opts = options
    ? Object.keys(options)
        .sort()
        .map((group) => {
          const v = options[group];
          const values = typeof v === 'string' ? [v] : [...(v ?? [])].sort();
          return `${group}=${values.join('+')}`;
        })
        .join('|')
    : '';
  const note = (notes ?? '').trim().toLowerCase();
  return [productId, opts, note].join('#');
}

function clampQuantity(quantity: number, max?: number | null): number {
  const upper = Math.max(1, Math.min(MAX_QUANTITY, max ?? MAX_QUANTITY));
  if (!Number.isFinite(quantity)) return 1;
  return Math.max(1, Math.min(upper, Math.floor(quantity)));
}

function sum(lines: readonly CartLine[]): number {
  return lines.reduce((n, l) => n + l.quantity, 0);
}

export function cartCounts(state: CartState): CartCounts {
  const market = state.market.reduce((n, g) => n + sum(g.lines), 0);
  const food = sum(state.food.lines);
  return { market, food, total: market + food };
}

/** Display subtotal of the lines (selected MARKET lines when `selectedOnly`). */
export function linesSubtotal(lines: readonly CartLine[], selectedOnly = false): IDR {
  return lines.reduce((n, l) => (selectedOnly && !l.selected ? n : n + l.unitPrice * l.quantity), 0);
}

function mergeLine(lines: readonly CartLine[], incoming: CartLine): CartLine[] {
  const existing = lines.find((l) => l.key === incoming.key);
  if (!existing) return [...lines, incoming];
  return lines.map((l) =>
    l.key === incoming.key
      ? { ...l, ...incoming, quantity: clampQuantity(l.quantity + incoming.quantity, incoming.maxQuantity ?? l.maxQuantity), addedAt: l.addedAt }
      : l,
  );
}

function makeLine(merchantId: string, input: NewCartLine, now: string): CartLine {
  return {
    ...input,
    merchantId,
    key: cartLineKey(input.productId, input.options, input.notes),
    quantity: clampQuantity(input.quantity, input.maxQuantity),
    selected: input.selected ?? true,
    addedAt: now,
  };
}

/** Adds to the MARKET cart (same line = quantities add up); the store group moves to the top. */
export function addMarketLine(state: CartState, store: CartStore, input: NewCartLine, now = new Date().toISOString()): CartState {
  const line = makeLine(store.id, input, now);
  const current = state.market.find((g) => g.store.id === store.id);
  const group: MarketCartGroup = current ? { store: { ...current.store, ...store }, lines: mergeLine(current.lines, line) } : { store, lines: [line] };
  return { ...state, market: [group, ...state.market.filter((g) => g.store.id !== store.id)] };
}

export type AddFoodResult =
  | { ok: true; state: CartState }
  /** The FOOD cart holds another restaurant: ask "Ganti keranjang?" and call again with `replace: true`. */
  | { ok: false; conflict: 'other_restaurant'; current: CartStore; state: CartState };

/** Adds to the FOOD cart. Another restaurant's cart is only replaced with `replace: true`. */
export function addFoodLine(
  state: CartState,
  restaurant: CartStore,
  input: NewCartLine,
  options: { replace?: boolean; now?: string } = {},
): AddFoodResult {
  const now = options.now ?? new Date().toISOString();
  const current = state.food.restaurant;
  const sameRestaurant = !current || current.id === restaurant.id || state.food.lines.length === 0;
  if (!sameRestaurant && !options.replace) return { ok: false, conflict: 'other_restaurant', current, state };
  const base = sameRestaurant ? state.food.lines : [];
  const line = makeLine(restaurant.id, { ...input, selected: true }, now);
  return { ok: true, state: { ...state, food: { restaurant, lines: mergeLine(base, line) } } };
}

export function setLineQuantity(state: CartState, vertical: Vertical, key: string, quantity: number): CartState {
  if (quantity <= 0) return removeLine(state, vertical, key);
  if (vertical === 'FOOD') {
    return { ...state, food: { ...state.food, lines: state.food.lines.map((l) => (l.key === key ? { ...l, quantity: clampQuantity(quantity, l.maxQuantity) } : l)) } };
  }
  return {
    ...state,
    market: state.market.map((g) => ({ ...g, lines: g.lines.map((l) => (l.key === key ? { ...l, quantity: clampQuantity(quantity, l.maxQuantity) } : l)) })),
  };
}

export function removeLine(state: CartState, vertical: Vertical, key: string): CartState {
  if (vertical === 'FOOD') {
    const lines = state.food.lines.filter((l) => l.key !== key);
    return { ...state, food: { restaurant: lines.length > 0 ? state.food.restaurant : null, lines } };
  }
  return {
    ...state,
    market: state.market.map((g) => ({ ...g, lines: g.lines.filter((l) => l.key !== key) })).filter((g) => g.lines.length > 0),
  };
}

/** MARKET select toggles: one line (`key`), a whole store (`merchantId`), or everything. */
export function setSelected(state: CartState, selected: boolean, target: { key?: string; merchantId?: string } = {}): CartState {
  return {
    ...state,
    market: state.market.map((g) =>
      target.merchantId && g.store.id !== target.merchantId
        ? g
        : { ...g, lines: g.lines.map((l) => (target.key && l.key !== target.key ? l : { ...l, selected })) },
    ),
  };
}

/** "Beli Sekarang": tick only this MARKET line (the checkout then orders just it; the rest stays in the cart). */
export function selectOnly(state: CartState, key: string): CartState {
  return {
    ...state,
    market: state.market.map((g) => ({ ...g, lines: g.lines.map((l) => (l.selected === (l.key === key) ? l : { ...l, selected: l.key === key })) })),
  };
}

/** What an edit may change on a line (the option sheet "Simpan perubahan", a note edited at checkout). */
export type CartLinePatch = Partial<Pick<CartLine, 'quantity' | 'options' | 'variant' | 'notes' | 'unitPrice'>>;

function patchLines(lines: readonly CartLine[], key: string, patch: CartLinePatch): CartLine[] {
  const current = lines.find((l) => l.key === key);
  if (!current) return [...lines];
  const next: CartLine = { ...current, ...patch };
  next.quantity = clampQuantity(next.quantity, next.maxQuantity);
  next.key = cartLineKey(next.productId, next.options, next.notes);
  const twin = next.key !== key ? lines.find((l) => l.key === next.key) : undefined;
  if (!twin) return lines.map((l) => (l.key === key ? next : l));
  // The edit made it identical to another line: one line with both quantities (where the other one was).
  return lines
    .filter((l) => l.key !== key)
    .map((l) => (l.key === twin.key ? { ...l, ...patch, key: twin.key, quantity: clampQuantity(l.quantity + next.quantity, l.maxQuantity) } : l));
}

/**
 * Edits one line in place (options, note, quantity, price). The line key follows the new options/note; when the
 * edit makes it equal to another line of the same cart, the two merge.
 */
export function updateLine(state: CartState, vertical: Vertical, key: string, patch: CartLinePatch): CartState {
  if (vertical === 'FOOD') return { ...state, food: { ...state.food, lines: patchLines(state.food.lines, key, patch) } };
  return { ...state, market: state.market.map((g) => (g.lines.some((l) => l.key === key) ? { ...g, lines: patchLines(g.lines, key, patch) } : g)) };
}

/** After a successful MARKET checkout: drop the ordered (selected) lines, keep the rest. */
export function clearMarket(state: CartState, options: { selectedOnly?: boolean } = {}): CartState {
  if (!options.selectedOnly) return { ...state, market: [] };
  return {
    ...state,
    market: state.market.map((g) => ({ ...g, lines: g.lines.filter((l) => !l.selected) })).filter((g) => g.lines.length > 0),
  };
}

export function clearFood(state: CartState): CartState {
  return { ...state, food: { restaurant: null, lines: [] } };
}

// ------------------------------------------------------------------------------------------ persistence

export const CART_STORAGE_PREFIX = 'cs.cart:';

export function cartStorageKey(customerId: string): string {
  return `${CART_STORAGE_PREFIX}${customerId}`;
}

function isLine(value: unknown): value is CartLine {
  if (!value || typeof value !== 'object') return false;
  const l = value as Partial<CartLine>;
  return (
    typeof l.key === 'string' &&
    typeof l.productId === 'string' &&
    typeof l.merchantId === 'string' &&
    typeof l.name === 'string' &&
    typeof l.unitPrice === 'number' &&
    typeof l.quantity === 'number' &&
    l.quantity > 0
  );
}

function isStore(value: unknown): value is CartStore {
  return !!value && typeof value === 'object' && typeof (value as CartStore).id === 'string' && typeof (value as CartStore).name === 'string';
}

/** Parses stored JSON defensively: anything unexpected (old shape, manual edits) becomes an empty cart part. */
export function parseCart(raw: string | null): CartState {
  if (!raw) return EMPTY_CART;
  try {
    const data = JSON.parse(raw) as Partial<CartState> | null;
    if (!data || data.version !== 1) return EMPTY_CART;
    const market = Array.isArray(data.market)
      ? data.market
          .filter((g): g is MarketCartGroup => !!g && isStore(g.store) && Array.isArray(g.lines))
          .map((g) => ({ store: g.store, lines: g.lines.filter(isLine).map((l) => ({ ...l, selected: l.selected !== false })) }))
          .filter((g) => g.lines.length > 0)
      : [];
    const foodLines = data.food && Array.isArray(data.food.lines) ? data.food.lines.filter(isLine) : [];
    const restaurant = data.food && isStore(data.food.restaurant) && foodLines.length > 0 ? data.food.restaurant : null;
    return { version: 1, market, food: { restaurant, lines: restaurant ? foodLines : [] } };
  } catch {
    return EMPTY_CART;
  }
}

export function readCart(customerId: string): CartState {
  try {
    return parseCart(window.localStorage.getItem(cartStorageKey(customerId)));
  } catch {
    return EMPTY_CART;
  }
}

export function writeCart(customerId: string, state: CartState): void {
  try {
    const empty = state.market.length === 0 && state.food.lines.length === 0;
    if (empty) window.localStorage.removeItem(cartStorageKey(customerId));
    else window.localStorage.setItem(cartStorageKey(customerId), JSON.stringify(state));
  } catch {
    // storage full or blocked: the cart still works for this page view
  }
}
