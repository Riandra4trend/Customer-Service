/**
 * Shared formatters. Times are always shown in Asia/Jakarta (WIB, UTC+7 all year, no DST), money as
 * "Rp38.000" (id-ID grouping in both languages). All functions accept an API ISO string, a Date or epoch ms.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { Lang } from './i18n/types';

export type DateInput = string | number | Date;

const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;

const MONTHS_SHORT: Record<Lang, readonly string[]> = {
  id: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};
const MONTHS_LONG: Record<Lang, readonly string[]> = {
  id: ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
const WEEKDAYS: Record<Lang, readonly string[]> = {
  id: ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

/**
 * Parses backend timestamps safely: Python's isoformat has up to 6 fractional digits, which some engines
 * reject, so the fraction is trimmed to milliseconds first.
 */
export function parseApiDate(input: DateInput): Date {
  if (input instanceof Date) return input;
  if (typeof input === 'number') return new Date(input);
  const normalized = input.trim().replace(/(\.\d{3})\d+/, '$1').replace(' ', 'T');
  return new Date(normalized);
}

function isValid(d: Date): boolean {
  return !Number.isNaN(d.getTime());
}

interface JakartaParts {
  year: number;
  month: number; // 0-11
  day: number;
  weekday: number; // 0 = Sunday
  hour: number;
  minute: number;
}

function jakartaParts(d: Date): JakartaParts {
  const s = new Date(d.getTime() + JAKARTA_OFFSET_MS);
  return {
    year: s.getUTCFullYear(),
    month: s.getUTCMonth(),
    day: s.getUTCDate(),
    weekday: s.getUTCDay(),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
  };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" of the Jakarta calendar day (for grouping messages by day). */
export function jakartaDayKey(input: DateInput): string {
  const d = parseApiDate(input);
  if (!isValid(d)) return '';
  const p = jakartaParts(d);
  return `${p.year}-${pad2(p.month + 1)}-${pad2(p.day)}`;
}

export interface TimeOptions {
  /** Append " WIB". */
  withZone?: boolean;
}

/** "14.30" (id) / "14:30" (en), optionally with " WIB". */
export function formatTime(input: DateInput, lang: Lang, options: TimeOptions = {}): string {
  const d = parseApiDate(input);
  if (!isValid(d)) return '';
  const p = jakartaParts(d);
  const sep = lang === 'id' ? '.' : ':';
  const time = `${pad2(p.hour)}${sep}${pad2(p.minute)}`;
  return options.withZone ? `${time} WIB` : time;
}

export type DateStyle = 'medium' | 'long';

/** medium: "27 Sep 2026"; long: "Minggu, 27 September 2026" / "Sunday, 27 September 2026". */
export function formatDate(input: DateInput, lang: Lang, style: DateStyle = 'medium'): string {
  const d = parseApiDate(input);
  if (!isValid(d)) return '';
  const p = jakartaParts(d);
  if (style === 'long') {
    return `${WEEKDAYS[lang][p.weekday]}, ${p.day} ${MONTHS_LONG[lang][p.month]} ${p.year}`;
  }
  return `${p.day} ${MONTHS_SHORT[lang][p.month]} ${p.year}`;
}

/** "27 Sep 2026, 14.30 WIB" (id) / "27 Sep 2026, 14:30 WIB" (en). */
export function formatDateTime(input: DateInput, lang: Lang, options: TimeOptions = { withZone: true }): string {
  const d = parseApiDate(input);
  if (!isValid(d)) return '';
  return `${formatDate(d, lang)}, ${formatTime(d, lang, { withZone: options.withZone ?? true })}`;
}

/** "Hari ini" / "Kemarin" / "Minggu, 27 September 2026" for transcript day separators. */
export function formatDayLabel(input: DateInput, lang: Lang, now: DateInput = Date.now()): string {
  const key = jakartaDayKey(input);
  const today = jakartaDayKey(now);
  const yesterday = jakartaDayKey(parseApiDate(now).getTime() - 24 * 60 * 60 * 1000);
  if (key === today) return lang === 'id' ? 'Hari ini' : 'Today';
  if (key === yesterday) return lang === 'id' ? 'Kemarin' : 'Yesterday';
  return formatDate(input, lang, 'long');
}

/**
 * Relative time: "baru saja" / "just now", "5 menit lalu" / "5 min ago", "dalam 2 jam" / "in 2 hours".
 * Older than 7 days falls back to the medium date.
 */
export function formatRelative(input: DateInput, lang: Lang, now: DateInput = Date.now()): string {
  const d = parseApiDate(input);
  if (!isValid(d)) return '';
  const diffMs = parseApiDate(now).getTime() - d.getTime();
  const future = diffMs < 0;
  const abs = Math.abs(diffMs);
  const minutes = Math.floor(abs / 60_000);
  if (abs < 45_000) return lang === 'id' ? 'baru saja' : 'just now';

  let amount: string;
  if (minutes < 60) {
    const m = Math.max(1, minutes);
    amount = lang === 'id' ? `${m} menit` : `${m} min`;
  } else if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    amount = lang === 'id' ? `${h} jam` : `${h} ${h === 1 ? 'hour' : 'hours'}`;
  } else if (minutes < 7 * 24 * 60) {
    const days = Math.floor(minutes / (24 * 60));
    amount = lang === 'id' ? `${days} hari` : `${days} ${days === 1 ? 'day' : 'days'}`;
  } else {
    return formatDate(d, lang);
  }
  if (lang === 'id') return future ? `dalam ${amount}` : `${amount} lalu`;
  return future ? `in ${amount}` : `${amount} ago`;
}

/**
 * Duration from minutes (sign ignored; callers phrase "overdue" themselves):
 * 45 -> "45 menit" / "45 min"; 90 -> "1 jam 30 menit" / "1 h 30 min"; 1500 -> "1 hari 1 jam" / "1 d 1 h".
 */
export function formatDuration(minutes: number, lang: Lang): string {
  const total = Math.round(Math.abs(minutes));
  const u =
    lang === 'id'
      ? { d: 'hari', h: 'jam', m: 'menit' }
      : { d: 'd', h: 'h', m: 'min' };
  if (total < 60) return `${total} ${u.m}`;
  if (total < 24 * 60) {
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m ? `${h} ${u.h} ${m} ${u.m}` : `${h} ${u.h}`;
  }
  const days = Math.floor(total / (24 * 60));
  const h = Math.floor((total % (24 * 60)) / 60);
  return h ? `${days} ${u.d} ${h} ${u.h}` : `${days} ${u.d}`;
}

function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** "Rp38.000" in both languages (integer IDR, id-ID grouping); negatives as "-Rp38.000". */
export function formatRupiah(amount: number): string {
  const rounded = Math.round(amount);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}Rp${groupThousands(Math.abs(rounded))}`;
}

/** Plain number with locale grouping: 12.345 (id) / 12,345 (en). */
export function formatNumber(n: number, lang: Lang, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(lang === 'id' ? 'id-ID' : 'en-US', options).format(n);
}

/** "2,4 MB" / "2.4 MB", "830 KB". */
export function formatBytes(bytes: number, lang: Lang): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${formatNumber(Number(value.toFixed(digits)), lang, { maximumFractionDigits: digits })} ${units[unit]}`;
}

interface Clock {
  now: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

/** One shared interval per distinct period: every subscriber ticks in the same render. */
const clocks = new Map<number, Clock>();

function clockFor(intervalMs: number): Clock {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = { now: Date.now(), listeners: new Set(), timer: null };
    clocks.set(intervalMs, clock);
  }
  return clock;
}

function subscribeClock(intervalMs: number, listener: () => void): () => void {
  const clock = clockFor(intervalMs);
  clock.listeners.add(listener);
  if (!clock.timer) {
    clock.now = Date.now();
    clock.timer = setInterval(() => {
      clock.now = Date.now();
      for (const l of [...clock.listeners]) l();
    }, intervalMs);
  }
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0) {
      if (clock.timer) clearInterval(clock.timer);
      clock.timer = null;
      clocks.delete(intervalMs);
    }
  };
}

const noopSubscribe = () => () => undefined;
const zero = () => 0;

/**
 * Current time (epoch ms) that re-renders the component every `intervalMs` (default 30 s). Use it with
 * `formatRelative` so "5 menit lalu" stays fresh, or `useNow(1000)` for a live SLA countdown. Components that
 * use the same interval share one timer and update in the same render. With `enabled: false` it neither
 * subscribes nor re-renders and returns 0.
 */
export function useNow(intervalMs = 30_000, options: { enabled?: boolean } = {}): number {
  const enabled = options.enabled ?? true;
  const subscribe = useCallback((listener: () => void) => subscribeClock(intervalMs, listener), [intervalMs]);
  const read = useCallback(() => clockFor(intervalMs).now, [intervalMs]);
  return useSyncExternalStore(enabled ? subscribe : noopSubscribe, enabled ? read : zero, enabled ? read : zero);
}
