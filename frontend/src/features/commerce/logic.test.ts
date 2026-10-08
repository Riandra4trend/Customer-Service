import { describe, expect, it } from 'vitest';
import type { ProductOptionGroup, QuoteVoucher, ShopVoucher } from '../../lib/api/types';
import { addFoodLine, addMarketLine, EMPTY_CART, setSelected, type CartState } from '../../lib/cart';
import {
  buildFoodCheckout,
  buildMarketCheckout,
  cartSelection,
  checkoutLimitIssue,
  discountPercent,
  openAllDay,
  opensAt,
  optionsExtra,
  optionsPayload,
  parseMinRating,
  parsePrice,
  parseProductSort,
  requestIdFor,
  selectionFromOptions,
  sortVouchers,
  toggleOption,
  validateOptions,
  variantSummary,
  voucherShortfall,
  type OptionSelection,
} from './logic';
import { nextVoucherState } from './vouchers';

const NOW = '2026-10-09T08:00:00+00:00';
const LUMO = { id: 'MER-01', name: 'Lumo Gadget Official', badge: 'OFFICIAL' as const, city: 'Jakarta' };
const ARKA = { id: 'MER-03', name: 'Arka Sport', badge: 'OFFICIAL' as const, city: 'Surabaya' };
const GEPREK = { id: 'MER-21', name: 'Ayam Geprek Juara' };

const GEPREK_OPTIONS: ProductOptionGroup[] = [
  {
    name: 'Level pedas',
    required: true,
    multi: false,
    max: null,
    values: [
      { label: 'Level 0', price: 0 },
      { label: 'Level 3', price: 0 },
      { label: 'Level 5', price: 0 },
    ],
  },
  {
    name: 'Tambahan',
    required: false,
    multi: true,
    max: 2,
    values: [
      { label: 'Telur ceplok', price: 4000 },
      { label: 'Keju mozarela', price: 6000 },
      { label: 'Sambal bawang ekstra', price: 2000 },
    ],
  },
];

const SHOE_OPTIONS: ProductOptionGroup[] = [
  { name: 'Warna', required: true, multi: false, max: null, values: [{ label: 'Hitam', price: 0 }, { label: 'Putih', price: 0 }] },
  { name: 'Ukuran', required: true, multi: false, max: null, values: ['40', '41', '42'].map((label) => ({ label, price: 0 })) },
];

const ES_OPTIONS: ProductOptionGroup[] = [
  { name: 'Es', required: false, multi: false, max: null, values: [{ label: 'Normal', price: 0 }, { label: 'Sedikit es', price: 0 }] },
];

function pick(groups: ProductOptionGroup[], taps: [string, string][]): OptionSelection {
  return taps.reduce<OptionSelection>((s, [g, v]) => toggleOption(groups, s, g, v), {});
}

describe('option picking and validation', () => {
  it('needs every required group and accepts optional ones empty', () => {
    expect(validateOptions(GEPREK_OPTIONS, {})).toEqual([{ group: 'Level pedas', kind: 'required' }]);
    expect(validateOptions(SHOE_OPTIONS, pick(SHOE_OPTIONS, [['Warna', 'Hitam']]))).toEqual([{ group: 'Ukuran', kind: 'required' }]);
    expect(validateOptions(GEPREK_OPTIONS, pick(GEPREK_OPTIONS, [['Level pedas', 'Level 3']]))).toEqual([]);
    expect(validateOptions(ES_OPTIONS, {})).toEqual([]);
  });

  it('single choice replaces the value; a required one cannot be cleared, an optional one can', () => {
    let s = pick(GEPREK_OPTIONS, [['Level pedas', 'Level 0'], ['Level pedas', 'Level 5']]);
    expect(s['Level pedas']).toEqual(['Level 5']);
    s = toggleOption(GEPREK_OPTIONS, s, 'Level pedas', 'Level 5');
    expect(s['Level pedas']).toEqual(['Level 5']);
    const es = pick(ES_OPTIONS, [['Es', 'Normal'], ['Es', 'Normal']]);
    expect(es.Es).toEqual([]);
  });

  it('multi choice toggles, keeps catalog order and stops at max', () => {
    let s = pick(GEPREK_OPTIONS, [['Tambahan', 'Keju mozarela'], ['Tambahan', 'Telur ceplok']]);
    expect(s.Tambahan).toEqual(['Telur ceplok', 'Keju mozarela']);
    s = toggleOption(GEPREK_OPTIONS, s, 'Tambahan', 'Sambal bawang ekstra');
    expect(s.Tambahan).toEqual(['Telur ceplok', 'Keju mozarela']);
    s = toggleOption(GEPREK_OPTIONS, s, 'Tambahan', 'Telur ceplok');
    expect(s.Tambahan).toEqual(['Keju mozarela']);
  });

  it('ignores unknown groups and values when tapping, flags them when validating', () => {
    expect(toggleOption(GEPREK_OPTIONS, {}, 'Saus', 'BBQ')).toEqual({});
    expect(toggleOption(GEPREK_OPTIONS, {}, 'Level pedas', 'Level 9')).toEqual({});
    expect(validateOptions(GEPREK_OPTIONS, { 'Level pedas': ['Level 9'] })).toEqual([{ group: 'Level pedas', kind: 'unknown' }]);
    expect(validateOptions(GEPREK_OPTIONS, { 'Level pedas': ['Level 3'], Saus: ['BBQ'] })).toEqual([{ group: 'Saus', kind: 'unknown' }]);
    expect(validateOptions(GEPREK_OPTIONS, { 'Level pedas': ['Level 0', 'Level 3'] })).toEqual([{ group: 'Level pedas', kind: 'single' }]);
    expect(validateOptions(GEPREK_OPTIONS, { 'Level pedas': ['Level 3'], Tambahan: ['Telur ceplok', 'Keju mozarela', 'Sambal bawang ekstra'] })).toEqual([
      { group: 'Tambahan', kind: 'max' },
    ]);
  });

  it('turns a selection into the API options payload (label for single, labels for multi), price and summary', () => {
    const s = pick(GEPREK_OPTIONS, [['Level pedas', 'Level 3'], ['Tambahan', 'Keju mozarela'], ['Tambahan', 'Telur ceplok']]);
    expect(optionsPayload(GEPREK_OPTIONS, s)).toEqual({ 'Level pedas': 'Level 3', Tambahan: ['Telur ceplok', 'Keju mozarela'] });
    expect(optionsExtra(GEPREK_OPTIONS, s)).toBe(10000);
    expect(variantSummary(GEPREK_OPTIONS, s)).toBe('Level 3, + Telur ceplok, + Keju mozarela');
    const shoe = pick(SHOE_OPTIONS, [['Ukuran', '42'], ['Warna', 'Hitam']]);
    expect(optionsPayload(SHOE_OPTIONS, shoe)).toEqual({ Warna: 'Hitam', Ukuran: '42' });
    expect(variantSummary(SHOE_OPTIONS, shoe)).toBe('Hitam, 42');
    expect(optionsPayload(ES_OPTIONS, {})).toBeUndefined();
    expect(variantSummary(ES_OPTIONS, {})).toBeNull();
  });

  it('round-trips a cart line back into the picker', () => {
    const payload = optionsPayload(GEPREK_OPTIONS, pick(GEPREK_OPTIONS, [['Level pedas', 'Level 5'], ['Tambahan', 'Telur ceplok']]));
    expect(selectionFromOptions(payload)).toEqual({ 'Level pedas': ['Level 5'], Tambahan: ['Telur ceplok'] });
    expect(selectionFromOptions(undefined)).toEqual({});
  });
});

function marketCart(): CartState {
  let s = addMarketLine(EMPTY_CART, LUMO, { productId: 'PRD-10102', name: 'Mouse', unitPrice: 119000, quantity: 1, options: { Warna: 'Hitam' } }, NOW);
  s = addMarketLine(s, LUMO, { productId: 'PRD-10103', name: 'Kabel', unitPrice: 39000, quantity: 2 }, NOW);
  s = addMarketLine(s, ARKA, { productId: 'PRD-10305', name: 'Sepatu', unitPrice: 459000, quantity: 1, options: { Warna: 'Hitam', Ukuran: '42' } }, NOW);
  return s;
}

describe('cart selection math', () => {
  it('counts selected lines, quantities and subtotal per store and overall', () => {
    const sel = cartSelection(marketCart().market);
    expect(sel.totalLines).toBe(3);
    expect(sel.selectedLines).toBe(3);
    expect(sel.selectedQuantity).toBe(4);
    expect(sel.selectedSubtotal).toBe(656000);
    expect(sel.selectedStores).toBe(2);
    expect(sel.allSelected).toBe(true);
    expect(sel.someSelected).toBe(false);
  });

  it('reports partly selected stores and the mixed overall state', () => {
    let s = marketCart();
    const kabelKey = s.market.find((g) => g.store.id === 'MER-01')?.lines.find((l) => l.productId === 'PRD-10103')?.key ?? '';
    s = setSelected(s, false, { key: kabelKey });
    let sel = cartSelection(s.market);
    const lumo = sel.groups.find((g) => g.store.id === 'MER-01');
    expect(lumo?.someSelected).toBe(true);
    expect(lumo?.allSelected).toBe(false);
    expect(lumo?.selectedSubtotal).toBe(119000);
    expect(sel.someSelected).toBe(true);
    expect(sel.selectedLines).toBe(2);
    s = setSelected(s, false, { merchantId: 'MER-03' });
    sel = cartSelection(s.market);
    expect(sel.selectedStores).toBe(1);
    expect(sel.selectedSubtotal).toBe(119000);
    s = setSelected(s, false);
    sel = cartSelection(s.market);
    expect(sel.selectedLines).toBe(0);
    expect(sel.allSelected).toBe(false);
    expect(sel.someSelected).toBe(false);
  });

  it('is empty for an empty cart', () => {
    expect(cartSelection([])).toMatchObject({ totalLines: 0, selectedLines: 0, allSelected: false, someSelected: false });
  });
});

describe('quote / checkout request building', () => {
  it('builds one group per store with only the ticked lines, courier choices and checkout choices', () => {
    let s = marketCart();
    const kabelKey = s.market.find((g) => g.store.id === 'MER-01')?.lines.find((l) => l.productId === 'PRD-10103')?.key ?? '';
    s = setSelected(s, false, { key: kabelKey });
    const body = buildMarketCheckout(s.market, {
      shipping: { 'MER-01': 'CRR-ENX' },
      voucherCode: ' hemat50 ',
      paymentMethod: 'EWALLET',
      address: '  ',
      notes: 'Tolong dibungkus rapi',
    });
    expect(body).toEqual({
      vertical: 'MARKET',
      groups: [
        { merchant_id: 'MER-03', items: [{ product_id: 'PRD-10305', quantity: 1, options: { Warna: 'Hitam', Ukuran: '42' } }] },
        { merchant_id: 'MER-01', items: [{ product_id: 'PRD-10102', quantity: 1, options: { Warna: 'Hitam' } }], shipping_option: 'CRR-ENX' },
      ],
      voucher_code: 'HEMAT50',
      payment_method: 'EWALLET',
      notes: 'Tolong dibungkus rapi',
    });
  });

  it('returns null when nothing is ticked', () => {
    expect(buildMarketCheckout(setSelected(marketCart(), false).market)).toBeNull();
    expect(buildMarketCheckout([])).toBeNull();
  });

  it('builds the food body with notes per item and no courier', () => {
    const added = addFoodLine(
      EMPTY_CART,
      GEPREK,
      { productId: 'PRD-22101', name: 'Ayam Geprek Original', unitPrice: 26000, quantity: 2, options: { 'Level pedas': 'Level 3', Tambahan: ['Telur ceplok'] }, notes: ' tanpa sambal ' },
      { now: NOW },
    );
    const withDrink = addFoodLine(added.state, GEPREK, { productId: 'PRD-22109', name: 'Es Jeruk', unitPrice: 9000, quantity: 1 }, { now: NOW });
    const body = buildFoodCheckout('MER-21', withDrink.state.food.lines, { paymentMethod: 'COD', voucherCode: 'MAKANHEMAT', address: 'Jl. Kemang Raya No. 12' });
    expect(body).toEqual({
      vertical: 'FOOD',
      groups: [
        {
          merchant_id: 'MER-21',
          items: [
            { product_id: 'PRD-22101', quantity: 2, options: { 'Level pedas': 'Level 3', Tambahan: ['Telur ceplok'] }, notes: 'tanpa sambal' },
            { product_id: 'PRD-22109', quantity: 1 },
          ],
        },
      ],
      voucher_code: 'MAKANHEMAT',
      payment_method: 'COD',
      address: 'Jl. Kemang Raya No. 12',
    });
    expect(buildFoodCheckout(null, withDrink.state.food.lines)).toBeNull();
    expect(buildFoodCheckout('MER-21', [])).toBeNull();
  });

  it('checks the server limits before quoting', () => {
    expect(checkoutLimitIssue(null)).toBeNull();
    const many = { vertical: 'MARKET' as const, groups: Array.from({ length: 11 }, (_, i) => ({ merchant_id: `MER-${i}`, items: [{ product_id: 'P', quantity: 1 }] })) };
    expect(checkoutLimitIssue(many)).toBe('too_many_stores');
    const long = { vertical: 'MARKET' as const, groups: [{ merchant_id: 'MER-1', items: Array.from({ length: 31 }, (_, i) => ({ product_id: `P${i}`, quantity: 1 })) }] };
    expect(checkoutLimitIssue(long)).toBe('too_many_lines');
  });

  it('reuses the client_request_id while the body is unchanged (retries) and makes a new one otherwise', () => {
    let n = 0;
    const make = () => `id-${(n += 1)}`;
    const body = buildMarketCheckout(marketCart().market, { paymentMethod: 'EWALLET' });
    if (!body) throw new Error('no body');
    const first = requestIdFor(null, body, make);
    expect(first.id).toBe('id-1');
    expect(requestIdFor(first, { ...body }, make)).toBe(first);
    const changed = requestIdFor(first, { ...body, payment_method: 'COD' }, make);
    expect(changed.id).toBe('id-2');
  });
});

describe('voucher helpers', () => {
  const voucher = (over: Partial<ShopVoucher>): ShopVoucher => ({
    code: 'X',
    title: 'X',
    vertical: 'MARKET',
    discount_type: 'FIXED',
    discount_value: 1000,
    max_discount: null,
    min_spend: 0,
    valid_until: null,
    conditions_hint: null,
    ...over,
  });

  it('computes the minimum-spend shortfall and sorts usable, fitting vouchers first', () => {
    expect(voucherShortfall(voucher({ min_spend: 300000 }), 197000)).toBe(103000);
    expect(voucherShortfall(voucher({ min_spend: 300000 }), 656000)).toBe(0);
    const list = [
      voucher({ code: 'QUOTA', usable: false, failed_condition: 'QUOTA' }),
      voucher({ code: 'OTHERSTORE', merchant_ids: ['MER-09'] }),
      voucher({ code: 'BIG', min_spend: 300000 }),
      voucher({ code: 'SMALL', min_spend: 50000 }),
    ];
    expect(sortVouchers(list, 100000, ['MER-01']).map((v) => v.code)).toEqual(['SMALL', 'BIG', 'OTHERSTORE', 'QUOTA']);
  });

  it('follows the quote: pending -> applied or rejected; an applied voucher that stops qualifying is dropped', () => {
    const q = (over: Partial<QuoteVoucher>): QuoteVoucher => ({ code: 'HEMAT50', valid: true, failed_condition: null, discount: 50000, shipping_discount: 0, message: 'ok', ...over });
    const applied = nextVoucherState({ code: 'HEMAT50', status: 'pending' }, q({ message: 'Voucher HEMAT50 dipakai: hemat Rp50.000' }));
    expect(applied).toEqual({ code: 'HEMAT50', status: 'applied', message: 'Voucher HEMAT50 dipakai: hemat Rp50.000', discount: 50000 });
    expect(nextVoucherState(applied, q({ message: 'Voucher HEMAT50 dipakai: hemat Rp50.000' }))).toBeNull();
    const rejected = nextVoucherState({ code: 'HEMAT50', status: 'pending' }, q({ valid: false, failed_condition: 'MIN_SPEND', discount: 0, message: 'Minimal belanja Rp300.000' }));
    expect(rejected).toMatchObject({ status: 'rejected', dropped: false, message: 'Minimal belanja Rp300.000' });
    expect(nextVoucherState(applied, q({ valid: false, failed_condition: 'MIN_SPEND', discount: 0 }))).toMatchObject({ status: 'rejected', dropped: true });
    expect(nextVoucherState(rejected, q({}))).toBeNull();
    expect(nextVoucherState({ code: 'HEMAT50', status: 'pending' }, null)).toBeNull();
    expect(nextVoucherState({ code: 'HEMAT50', status: 'pending' }, q({ code: 'OTHER' }))).toBeNull();
  });
});

describe('catalog helpers', () => {
  it('parses URL filters defensively', () => {
    expect(parseProductSort('price_asc')).toBe('price_asc');
    expect(parseProductSort('cheapest')).toBe('popular');
    expect(parsePrice('100.000')).toBe(100000);
    expect(parsePrice('abc')).toBeNull();
    expect(parseMinRating('4.5')).toBe(4.5);
    expect(parseMinRating('3')).toBeNull();
  });

  it('derives discounts and opening times', () => {
    expect(discountPercent(289000, 349000)).toBe(17);
    expect(discountPercent(289000, 349000, 20)).toBe(20);
    expect(discountPercent(100, null)).toBeNull();
    expect(discountPercent(100, 90)).toBeNull();
    expect(opensAt('09.00–22.00')).toBe('09.00');
    expect(opensAt(null)).toBeNull();
    expect(openAllDay('00.00–24.00')).toBe(true);
    expect(openAllDay('08.00–08.00')).toBe(true);
    expect(openAllDay('15.00–23.30')).toBe(false);
    expect(openAllDay(null)).toBe(false);
  });
});
