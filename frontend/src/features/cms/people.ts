/**
 * Who did something (contract/cms.md 6 Q5). Most CMS payloads carry raw user ids and no endpoint lets a
 * knowledge manager look them up, so ids resolve as: me -> "You", "seed" -> system, then names learnt from
 * GET /documents/{id} (the only payload with both `created_by_id` and the uploader's name), else a short
 * neutral label. Four-eyes gating always compares ids, never names.
 */
import type { DocumentDetailResponse } from './types';

const names = new Map<string, string>();

/** Learns id -> name pairs from a document detail response (called by its query). */
export function rememberPeople(detail: DocumentDetailResponse): void {
  for (const v of detail.versions) {
    if (v.created_by_id && v.created_by && v.created_by !== v.created_by_id) names.set(v.created_by_id, v.created_by);
  }
}

export function knownName(id: string): string | null {
  return names.get(id) ?? null;
}

export type PersonRef =
  | { kind: 'none' }
  | { kind: 'you' }
  | { kind: 'seed' }
  | { kind: 'name'; name: string }
  | { kind: 'unknown'; id: string; short: string };

/**
 * `value` may already be a display name (document detail) or a raw id (everything else). Ids look like
 * "usr_<hex>"; anything else is taken as a name.
 */
export function resolvePerson(value: string | null | undefined, meId: string | null, meName?: string | null): PersonRef {
  if (!value) return { kind: 'none' };
  if (meId && value === meId) return { kind: 'you' };
  // Display only (never for gating): document detail already sends names.
  if (meName && value === meName) return { kind: 'you' };
  if (value === 'seed') return { kind: 'seed' };
  if (!/^usr_[0-9a-f]+$/i.test(value)) return { kind: 'name', name: value };
  const name = knownName(value);
  if (name) return { kind: 'name', name };
  return { kind: 'unknown', id: value, short: value.slice(-6) };
}

/** Test helper. */
export function forgetPeople(): void {
  names.clear();
}
