import { afterEach, describe, expect, it } from 'vitest';
import {
  addFoodLine,
  addMarketLine,
  cartCounts,
  cartLineKey,
  cartStorageKey,
  clearMarket,
  EMPTY_CART,
  linesSubtotal,
  parseCart,
  readCart,
  removeLine,
  setLineQuantity,
  selectOnly,
  setSelected,
  updateLine,
  writeCart,
  type CartState,
} from './cartStore';

const LUMO = { id: 'MER-01', name: 'Lumo Gadget Official', badge: 'OFFICIAL' as const };
const ARKA = { id: 'MER-03', name: 'Arka Sport' };
const GEPREK = { id: 'MER-21', name: 'Ayam Geprek Juara' };
const PADANG = { id: 'MER-22', name: 'Nasi Padang Uni Rasa' };
const NOW = '2026-10-09T08:00:00+00:00';

const mouse = { productId: 'PRD-10102', name: 'Mouse Wireless Lumo M2', unitPrice: 119000, quantity: 1, options: { Warna: 'Hitam' }, category: 'komputer' };
const geprek = {
  productId: 'PRD-22101',
  name: 'Ayam Geprek Original',
  unitPrice: 26000,
  quantity: 1,
  options: { 'Level pedas': 'Level 3', Tambahan: ['Telur ceplok'] },
  notes: 'Sambal dipisah',
};

afterEach(() => window.localStorage.clear());

describe('cart line identity', () => {
  it('ignores option order but not values or the food note', () => {
    expect(cartLineKey('P1', { b: '2', a: ['y', 'x'] })).toBe(cartLineKey('P1', { a: ['x', 'y'], b: '2' }));
    expect(cartLineKey('P1', { a: '1' })).not.toBe(cartLineKey('P1', { a: '2' }));
    expect(cartLineKey('P1', undefined, 'Tanpa sambal')).toBe(cartLineKey('P1', undefined, ' tanpa sambal '));
    expect(cartLineKey('P1', undefined, 'pedas')).not.toBe(cartLineKey('P1'));
  });
});

describe('MARKET cart (grouped by store)', () => {
  it('groups lines per store, merges the same line and puts the last touched store first', () => {
    let s: CartState = addMarketLine(EMPTY_CART, LUMO, mouse, NOW);
    s = addMarketLine(s, ARKA, { productId: 'PRD-10305', name: 'Sepatu Lari', unitPrice: 459000, quantity: 1 }, NOW);
    s = addMarketLine(s, LUMO, { ...mouse, quantity: 2 }, NOW);
    expect(s.market.map((g) => g.store.id)).toEqual(['MER-01', 'MER-03']);
    expect(s.market[0]?.lines).toHaveLength(1);
    expect(s.market[0]?.lines[0]?.quantity).toBe(3);
    expect(cartCounts(s)).toEqual({ market: 4, food: 0, total: 4 });
  });

  it('keeps another variant as its own line and clamps quantities to stock and 99', () => {
    let s = addMarketLine(EMPTY_CART, LUMO, { ...mouse, maxQuantity: 5 }, NOW);
    s = addMarketLine(s, LUMO, { ...mouse, options: { Warna: 'Putih' } }, NOW);
    expect(s.market[0]?.lines).toHaveLength(2);
    const key = s.market[0]?.lines[0]?.key ?? '';
    expect(setLineQuantity(s, 'MARKET', key, 40).market[0]?.lines[0]?.quantity).toBe(5);
    expect(addMarketLine(EMPTY_CART, LUMO, { ...mouse, quantity: 500 }, NOW).market[0]?.lines[0]?.quantity).toBe(99);
  });

  it('removes empty store groups and a quantity of 0 removes the line', () => {
    const s = addMarketLine(EMPTY_CART, LUMO, mouse, NOW);
    const key = s.market[0]?.lines[0]?.key ?? '';
    expect(setLineQuantity(s, 'MARKET', key, 0).market).toEqual([]);
    expect(removeLine(s, 'MARKET', key).market).toEqual([]);
  });

  it('selects per line or store and clears only the ordered lines after checkout', () => {
    let s = addMarketLine(EMPTY_CART, LUMO, mouse, NOW);
    s = addMarketLine(s, ARKA, { productId: 'PRD-10305', name: 'Sepatu Lari', unitPrice: 459000, quantity: 1 }, NOW);
    s = setSelected(s, false, { merchantId: 'MER-03' });
    expect(linesSubtotal(s.market.flatMap((g) => g.lines), true)).toBe(119000);
    const left = clearMarket(s, { selectedOnly: true });
    expect(left.market.map((g) => g.store.id)).toEqual(['MER-03']);
    expect(clearMarket(s).market).toEqual([]);
  });
});

describe('FOOD cart (one restaurant)', () => {
  it('adds from one restaurant and merges the same dish with the same note', () => {
    let r = addFoodLine(EMPTY_CART, GEPREK, geprek, { now: NOW });
    expect(r.ok).toBe(true);
    r = addFoodLine(r.state, GEPREK, geprek, { now: NOW });
    expect(r.state.food.lines).toHaveLength(1);
    expect(r.state.food.lines[0]?.quantity).toBe(2);
    expect(cartCounts(r.state).food).toBe(2);
  });

  it('asks before replacing another restaurant, then replaces on request', () => {
    const first = addFoodLine(EMPTY_CART, GEPREK, geprek, { now: NOW });
    const conflict = addFoodLine(first.state, PADANG, { productId: 'PRD-22201', name: 'Nasi Rendang', unitPrice: 32000, quantity: 1 }, { now: NOW });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.current.id).toBe('MER-21');
    expect(conflict.state).toBe(first.state);
    const replaced = addFoodLine(first.state, PADANG, { productId: 'PRD-22201', name: 'Nasi Rendang', unitPrice: 32000, quantity: 1 }, { replace: true, now: NOW });
    expect(replaced.ok).toBe(true);
    expect(replaced.state.food.restaurant?.id).toBe('MER-22');
    expect(replaced.state.food.lines.map((l) => l.productId)).toEqual(['PRD-22201']);
  });

  it('forgets the restaurant when the last dish is removed', () => {
    const r = addFoodLine(EMPTY_CART, GEPREK, geprek, { now: NOW });
    const key = r.state.food.lines[0]?.key ?? '';
    expect(removeLine(r.state, 'FOOD', key).food).toEqual({ restaurant: null, lines: [] });
  });
});

describe('persistence', () => {
  it('round-trips through localStorage per customer and drops the key when empty', () => {
    const s = addMarketLine(EMPTY_CART, LUMO, mouse, NOW);
    writeCart('CUS-1001', s);
    expect(readCart('CUS-1001')).toEqual(s);
    expect(readCart('CUS-2002')).toEqual(EMPTY_CART);
    writeCart('CUS-1001', EMPTY_CART);
    expect(window.localStorage.getItem(cartStorageKey('CUS-1001'))).toBeNull();
  });

  it('treats corrupt or foreign data as an empty cart', () => {
    expect(parseCart('{not json')).toEqual(EMPTY_CART);
    expect(parseCart(JSON.stringify({ version: 2, market: [] }))).toEqual(EMPTY_CART);
    const odd = parseCart(JSON.stringify({ version: 1, market: [{ store: LUMO, lines: [{ key: 'x' }] }], food: { restaurant: GEPREK, lines: [] } }));
    expect(odd).toEqual(EMPTY_CART);
  });
});

describe('edits (option sheet, Beli Sekarang)', () => {
  it('re-keys a food line when its options or note change, and merges into an identical line', () => {
    let r = addFoodLine(EMPTY_CART, GEPREK, geprek, { now: NOW });
    r = addFoodLine(r.state, GEPREK, { ...geprek, options: { 'Level pedas': 'Level 5' }, notes: null, quantity: 2 }, { now: NOW });
    const [first, second] = r.state.food.lines;
    if (!first || !second) throw new Error('two lines expected');
    const edited = updateLine(r.state, 'FOOD', first.key, { options: { 'Level pedas': 'Level 0' }, variant: 'Level 0', notes: '', unitPrice: 22000 });
    expect(edited.food.lines).toHaveLength(2);
    expect(edited.food.lines[0]).toMatchObject({ variant: 'Level 0', unitPrice: 22000, quantity: 1 });
    expect(edited.food.lines[0]?.key).not.toBe(first.key);
    // Same options and note as the second line: one line with both quantities.
    const merged = updateLine(r.state, 'FOOD', first.key, { options: { 'Level pedas': 'Level 5' }, notes: null });
    expect(merged.food.lines).toHaveLength(1);
    expect(merged.food.lines[0]?.quantity).toBe(3);
    expect(updateLine(r.state, 'FOOD', 'missing', { quantity: 5 }).food.lines).toEqual(r.state.food.lines);
  });

  it('clamps an edited quantity and edits market lines in their store', () => {
    const s = addMarketLine(EMPTY_CART, LUMO, { ...mouse, maxQuantity: 3 }, NOW);
    const key = s.market[0]?.lines[0]?.key ?? '';
    expect(updateLine(s, 'MARKET', key, { quantity: 10 }).market[0]?.lines[0]?.quantity).toBe(3);
  });

  it('Beli Sekarang ticks only the bought line', () => {
    let s = addMarketLine(EMPTY_CART, LUMO, mouse, NOW);
    s = addMarketLine(s, ARKA, { productId: 'PRD-10305', name: 'Sepatu Lari', unitPrice: 459000, quantity: 1 }, NOW);
    const shoe = s.market.find((g) => g.store.id === 'MER-03')?.lines[0]?.key ?? '';
    const only = selectOnly(s, shoe);
    expect(only.market.flatMap((g) => g.lines).filter((l) => l.selected).map((l) => l.productId)).toEqual(['PRD-10305']);
  });
});
