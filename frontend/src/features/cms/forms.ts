/**
 * Form helpers for the CMS dialogs: upload pre-checks (contract 4.6), tags, the category slug rule
 * (contract 1.1 #2), WIB date inputs and server message parsing. Pure functions (unit tested).
 */
import { ACCEPTED_EXTENSIONS, MAX_UPLOAD_MB } from './types';

export const ACCEPT_ATTRIBUTE = ACCEPTED_EXTENSIONS.join(',');
export const MAX_TAGS = 20;
export const MAX_TITLE = 255;
export const MAX_SOURCE_URL = 500;
export const MAX_VERSION_LABEL = 20;
export const MAX_ARCHIVE_REASON = 255;
export const MAX_NOTE = 2000;
export const MAX_QUERY = 120;
export const CATEGORY_SLUG_MAX = 60;

/** ".pdf" (lower-cased last suffix) or "" when the name has none. */
export function fileExtension(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export type FileProblem = 'empty' | 'tooLarge' | 'unsupported';

export function checkUploadFile(file: Pick<File, 'name' | 'size'>, maxMb = MAX_UPLOAD_MB): FileProblem | null {
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(fileExtension(file.name))) return 'unsupported';
  if (file.size <= 0) return 'empty';
  if (file.size > maxMb * 1024 * 1024) return 'tooLarge';
  return null;
}

/** Title prefill: file name without extension, separators turned into spaces, first letter capitalised. */
export function titleFromFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : '';
}

/** Adds tags typed into the chip input: split on commas, trimmed, de-duplicated, capped at 20. */
export function addTags(current: readonly string[], input: string, max = MAX_TAGS): string[] {
  const next = [...current];
  for (const raw of input.split(',')) {
    const tag = raw.trim();
    if (!tag || next.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
    if (next.length >= max) break;
    next.push(tag);
  }
  return next;
}

/** Server slug rule for categories and documents (app/services/knowledge.py slugify). */
export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, 100) || 'document';
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * `<input type="datetime-local">` value ("2026-10-01T08:00") read as Asia/Jakarta time (the app shows every
 * time in WIB) and returned as an ISO UTC string for the API. Empty or invalid -> null.
 */
export function wibInputToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)) - WIB_OFFSET_MS;
  return Number.isNaN(utc) ? null : new Date(utc).toISOString();
}

/** ISO instant -> "YYYY-MM-DDTHH:mm" in WIB, for prefilling a datetime-local input. */
export function isoToWibInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));
  if (Number.isNaN(t)) return '';
  return new Date(t + WIB_OFFSET_MS).toISOString().slice(0, 16);
}

/** Next default version label: "{n}.0" where n is the next version_number. */
export function nextVersionLabel(versionCount: number, maxNumber: number): string {
  return `${Math.max(versionCount, maxNumber) + 1}.0`;
}

/** Known ingestion warnings (contract 4.7), parsed so they can be shown in the reader's language. */
export type WarningInfo =
  | { kind: 'injection'; fragments: string[] }
  | { kind: 'blankPage'; page: number }
  | { kind: 'ocrMissing'; page: number }
  | { kind: 'ocrFailed'; page: number; reason: string }
  | { kind: 'other'; text: string };

export function parseWarning(text: string): WarningInfo {
  const injection = /^Instruction-like text detected \(possible prompt injection\):\s*(.*)$/s.exec(text);
  if (injection) {
    const fragments = (injection[1] ?? '')
      .split(';')
      .map((f) => f.trim())
      .filter(Boolean);
    return { kind: 'injection', fragments };
  }
  const page = /^Page (\d+): (.*)$/s.exec(text);
  if (page) {
    const n = Number(page[1]);
    const rest = page[2] ?? '';
    if (rest.startsWith('no text found')) return { kind: 'blankPage', page: n };
    if (rest.startsWith('scanned page but OCR is not configured')) return { kind: 'ocrMissing', page: n };
    const failed = /^OCR failed \((.*)\)$/.exec(rest);
    if (failed) return { kind: 'ocrFailed', page: n, reason: failed[1] ?? '' };
  }
  return { kind: 'other', text };
}

/** Known processing errors (contract 4.7); the raw server text is always shown next to the explanation. */
export type ErrorKind =
  | 'noText'
  | 'noChunks'
  | 'malware'
  | 'embedding'
  | 'csvColumns'
  | 'csvHeader'
  | 'internal'
  | 'reindexFailed'
  | 'other';

export function classifyProcessingError(text: string): ErrorKind {
  if (text.startsWith('Re-index failed')) return 'reindexFailed';
  if (text.startsWith('No extractable text')) return 'noText';
  if (text.startsWith('Document produced no chunks')) return 'noChunks';
  if (text.startsWith('Malware detected')) return 'malware';
  if (text.startsWith('Embedding failed')) return 'embedding';
  if (text.startsWith('FAQ CSV needs')) return 'csvColumns';
  if (text.startsWith('CSV has no header')) return 'csvHeader';
  if (text.startsWith('Internal error')) return 'internal';
  return 'other';
}
