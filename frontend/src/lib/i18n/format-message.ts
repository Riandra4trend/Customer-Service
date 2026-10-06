import type { Lang } from './types';

export type MessageVars = Record<string, string | number | null | undefined>;

const numberFormatters: Partial<Record<Lang, Intl.NumberFormat>> = {};
const pluralRules: Partial<Record<Lang, Intl.PluralRules>> = {};

function localeOf(lang: Lang): string {
  return lang === 'id' ? 'id-ID' : 'en-US';
}

function formatNumber(n: number, lang: Lang): string {
  const f = (numberFormatters[lang] ??= new Intl.NumberFormat(localeOf(lang)));
  return f.format(n);
}

function pluralCategory(n: number, lang: Lang): Intl.LDMLPluralRule {
  const r = (pluralRules[lang] ??= new Intl.PluralRules(localeOf(lang)));
  return r.select(n);
}

/** Index of the "}" matching the "{" at `open`, or -1. */
function findClosing(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Parses `=0 {none} one {# item} other {# items}` into [selector, text] pairs. */
function parseOptions(src: string): Map<string, string> {
  const options = new Map<string, string>();
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i] ?? '')) i += 1;
    const start = i;
    while (i < src.length && src[i] !== '{' && !/\s/.test(src[i] ?? '')) i += 1;
    const selector = src.slice(start, i);
    while (i < src.length && /\s/.test(src[i] ?? '')) i += 1;
    if (src[i] !== '{') break;
    const close = findClosing(src, i);
    if (close === -1) break;
    options.set(selector, src.slice(i + 1, close));
    i = close + 1;
  }
  return options;
}

/** Replaces top-level "#" (not inside nested {...}) with the formatted count. */
function replaceHash(branch: string, count: string): string {
  let depth = 0;
  let out = '';
  for (const ch of branch) {
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
    out += ch === '#' && depth === 0 ? count : ch;
  }
  return out;
}

function formatArgument(inner: string, vars: MessageVars | undefined, lang: Lang): string {
  const firstComma = inner.indexOf(',');
  const name = (firstComma === -1 ? inner : inner.slice(0, firstComma)).trim();
  const value = vars?.[name];
  if (firstComma === -1) {
    if (value === undefined || value === null) return `{${name}}`;
    return typeof value === 'number' ? formatNumber(value, lang) : value;
  }
  const rest = inner.slice(firstComma + 1);
  const secondComma = rest.indexOf(',');
  const kind = (secondComma === -1 ? rest : rest.slice(0, secondComma)).trim();
  const options = parseOptions(secondComma === -1 ? '' : rest.slice(secondComma + 1));

  if (kind === 'plural') {
    const n = typeof value === 'number' ? value : Number(value ?? 0);
    const branch = options.get(`=${n}`) ?? options.get(pluralCategory(n, lang)) ?? options.get('other') ?? '';
    return formatMessage(replaceHash(branch, formatNumber(n, lang)), vars, lang);
  }
  if (kind === 'select') {
    const key = value === undefined || value === null ? 'other' : String(value);
    const branch = options.get(key) ?? options.get('other') ?? '';
    return formatMessage(branch, vars, lang);
  }
  return value === undefined || value === null ? `{${name}}` : String(value);
}

/**
 * Formats a message template:
 * - `{name}` interpolation (numbers get locale grouping),
 * - `{count, plural, =0 {...} one {# item} other {# items}}` (Intl.PluralRules; "#" is the count),
 * - `{kind, select, a {...} other {...}}`.
 * Unknown variables are left as `{name}` so missing data is visible in development.
 */
export function formatMessage(template: string, vars: MessageVars | undefined, lang: Lang): string {
  if (!template.includes('{')) return template;
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch === '{') {
      const close = findClosing(template, i);
      if (close === -1) {
        out += template.slice(i);
        break;
      }
      out += formatArgument(template.slice(i + 1, close), vars, lang);
      i = close + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}
