import { describe, expect, it } from 'vitest';
import { compactDuration, rowVertical, verticalOf } from './logic';

const MIN = 60_000;

describe('compactDuration', () => {
  it('ticks as mm:ss under an hour, or minutes when asked', () => {
    expect(compactDuration(12 * MIN + 4_000, 'id')).toBe('12:04');
    expect(compactDuration(-(12 * MIN + 33_000), 'id', { clock: false })).toBe('12m');
    expect(compactDuration(-20_000, 'en', { clock: false })).toBe('1m');
  });

  it('uses hours and minutes under a day, days and hours beyond', () => {
    expect(compactDuration(231 * MIN, 'id')).toBe('3j 51m');
    expect(compactDuration(231 * MIN, 'en')).toBe('3h 51m');
    expect(compactDuration(-120 * MIN, 'id')).toBe('2j');
    expect(compactDuration(-(10 * 1440 + 125) * MIN, 'id')).toBe('10h 2j');
    expect(compactDuration((2 * 1440) * MIN, 'en')).toBe('2d');
  });
});

describe('verticals', () => {
  it('reads the row vertical, treating an order without one as MARKET', () => {
    expect(rowVertical({ vertical: 'FOOD', order_id: 'ORD-1', case: null })).toBe('FOOD');
    expect(rowVertical({ vertical: 'MARKET', order_id: null, case: null })).toBe('MARKET');
    expect(rowVertical({ vertical: 'NONE', order_id: null, case: null })).toBeNull();
    expect(rowVertical({ vertical: undefined, order_id: 'ORD-1', case: null })).toBe('MARKET');
    expect(rowVertical({ vertical: null, order_id: null, case: null })).toBeNull();
  });

  it('defaults any other value to MARKET', () => {
    expect(verticalOf('food')).toBe('FOOD');
    expect(verticalOf(undefined)).toBe('MARKET');
    expect(verticalOf('TRAVEL')).toBe('MARKET');
  });
});
