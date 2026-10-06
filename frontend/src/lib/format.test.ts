import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatDayLabel,
  formatDuration,
  formatRelative,
  formatRupiah,
  formatTime,
  jakartaDayKey,
  parseApiDate,
} from './format';

describe('formatRupiah', () => {
  it('uses id-ID grouping with an Rp prefix and no decimals', () => {
    expect(formatRupiah(38000)).toBe('Rp38.000');
    expect(formatRupiah(5_000_000)).toBe('Rp5.000.000');
    expect(formatRupiah(0)).toBe('Rp0');
    expect(formatRupiah(999)).toBe('Rp999');
    expect(formatRupiah(-25000)).toBe('-Rp25.000');
    expect(formatRupiah(12500.6)).toBe('Rp12.501');
  });
});

describe('parseApiDate', () => {
  it('accepts Python isoformat with microseconds', () => {
    const d = parseApiDate('2026-09-27T03:15:42.123456+00:00');
    expect(d.toISOString()).toBe('2026-09-27T03:15:42.123Z');
  });
  it('accepts values without a fraction', () => {
    expect(parseApiDate('2026-09-27T03:15:42+00:00').toISOString()).toBe('2026-09-27T03:15:42.000Z');
  });
});

describe('Jakarta (WIB) formatting', () => {
  const iso = '2026-09-27T07:30:00+00:00'; // 14:30 WIB

  it('formats time per language', () => {
    expect(formatTime(iso, 'id')).toBe('14.30');
    expect(formatTime(iso, 'en')).toBe('14:30');
    expect(formatTime(iso, 'id', { withZone: true })).toBe('14.30 WIB');
  });

  it('formats dates', () => {
    expect(formatDate(iso, 'id')).toBe('27 Sep 2026');
    expect(formatDate('2026-08-17T01:00:00+00:00', 'id')).toBe('17 Agu 2026');
    expect(formatDate(iso, 'id', 'long')).toBe('Minggu, 27 September 2026');
    expect(formatDate(iso, 'en', 'long')).toBe('Sunday, 27 September 2026');
  });

  it('formats date-time with WIB', () => {
    expect(formatDateTime(iso, 'id')).toBe('27 Sep 2026, 14.30 WIB');
    expect(formatDateTime(iso, 'en')).toBe('27 Sep 2026, 14:30 WIB');
  });

  it('rolls over to the next Jakarta day after 17:00 UTC', () => {
    expect(jakartaDayKey('2026-09-27T16:59:00+00:00')).toBe('2026-09-27');
    expect(jakartaDayKey('2026-09-27T17:00:00+00:00')).toBe('2026-09-28');
  });

  it('labels today and yesterday', () => {
    const now = '2026-09-27T05:00:00+00:00';
    expect(formatDayLabel('2026-09-27T01:00:00+00:00', 'id', now)).toBe('Hari ini');
    expect(formatDayLabel('2026-09-26T01:00:00+00:00', 'en', now)).toBe('Yesterday');
    expect(formatDayLabel('2026-09-20T01:00:00+00:00', 'id', now)).toBe('Minggu, 20 September 2026');
  });
});

describe('formatRelative', () => {
  const now = Date.parse('2026-09-27T10:00:00Z');
  it('describes the recent past', () => {
    expect(formatRelative(now - 10_000, 'id', now)).toBe('baru saja');
    expect(formatRelative(now - 5 * 60_000, 'id', now)).toBe('5 menit lalu');
    expect(formatRelative(now - 5 * 60_000, 'en', now)).toBe('5 min ago');
    expect(formatRelative(now - 3 * 3_600_000, 'id', now)).toBe('3 jam lalu');
    expect(formatRelative(now - 3_600_000, 'en', now)).toBe('1 hour ago');
    expect(formatRelative(now - 2 * 86_400_000, 'en', now)).toBe('2 days ago');
  });
  it('describes the future', () => {
    expect(formatRelative(now + 30 * 60_000, 'id', now)).toBe('dalam 30 menit');
    expect(formatRelative(now + 2 * 3_600_000, 'en', now)).toBe('in 2 hours');
  });
  it('falls back to a date after a week', () => {
    expect(formatRelative(now - 10 * 86_400_000, 'id', now)).toBe('17 Sep 2026');
  });
});

describe('formatDuration', () => {
  it('formats minutes, hours and days', () => {
    expect(formatDuration(45, 'id')).toBe('45 menit');
    expect(formatDuration(90, 'id')).toBe('1 jam 30 menit');
    expect(formatDuration(120, 'en')).toBe('2 h');
    expect(formatDuration(1500, 'en')).toBe('1 d 1 h');
    expect(formatDuration(-30, 'en')).toBe('30 min');
  });
});

describe('formatBytes', () => {
  it('uses locale decimals', () => {
    expect(formatBytes(512, 'en')).toBe('512 B');
    expect(formatBytes(2.4 * 1024 * 1024, 'id')).toBe('2,4 MB');
    expect(formatBytes(2.4 * 1024 * 1024, 'en')).toBe('2.4 MB');
  });
});

describe('useNow', () => {
  it('shares one timer per interval and stops it when the last user unmounts', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { vi } = await import('vitest');
    const { useNow } = await import('./format');
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const a = renderHook(() => useNow(1000));
    const b = renderHook(() => useNow(1000));
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const before = a.result.current;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(a.result.current).toBeGreaterThan(before);
    expect(a.result.current).toBe(b.result.current);
    const disabled = renderHook(() => useNow(1000, { enabled: false }));
    expect(disabled.result.current).toBe(0);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    a.unmount();
    expect(clearSpy).not.toHaveBeenCalled();
    b.unmount();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });
});
