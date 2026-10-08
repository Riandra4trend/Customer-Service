import { describe, expect, it } from 'vitest';
import { buildClaimSummary, parseClaimSummary } from './claimSummary';

describe('claim summary (complaint wizard message text)', () => {
  it('round-trips order, reason, lines and a multi-line note', () => {
    const summary = {
      orderId: 'ORD-10008',
      reason: 'Barang rusak',
      lines: [
        { name: 'Mouse Wireless Lumo M2 (Hitam)', quantity: 1 },
        { name: 'Kabel Data USB-C 1m', quantity: 2 },
      ],
      note: 'Scroll wheel patah\nKotak penyok',
    };
    const text = buildClaimSummary(summary, 'id');
    expect(text.split('\n')[0]).toBe('Komplain ORD-10008 · Barang rusak');
    expect(parseClaimSummary(text)).toEqual(summary);
  });

  it('reads English and whole-order (not received) complaints', () => {
    const text = buildClaimSummary({ orderId: 'ORD-11002', reason: 'Order not received', lines: [], note: null }, 'en');
    expect(text).toBe('Complaint ORD-11002 · Order not received');
    expect(parseClaimSummary(text)).toEqual({ orderId: 'ORD-11002', reason: 'Order not received', lines: [], note: null });
  });

  it('ignores ordinary messages, including ones that merely mention an order', () => {
    expect(parseClaimSummary('Pesanan ORD-10008 belum datang')).toBeNull();
    expect(parseClaimSummary('Komplain ORD-10008 · Barang rusak\nTolong cepat ya')).toBeNull();
    expect(parseClaimSummary('')).toBeNull();
  });
});
