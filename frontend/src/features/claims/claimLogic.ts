import type { ClaimStatus, ShopClaim } from '../../lib/api/types';

export type ClaimStepState = 'done' | 'current' | 'todo' | 'rejected';

export interface ClaimStep {
  /** i18n key suffix: `step.<key>`. */
  key: 'submitted' | 'review' | 'approved' | 'refunded' | 'rejected' | 'closed';
  state: ClaimStepState;
}

/**
 * Claim progress (Tokopedia "Status Komplain"): Diajukan, Ditinjau, Disetujui, Dana dikembalikan. A rejected claim
 * ends in "Ditolak" after the review; a support case without a refund ends in "Selesai" (closed).
 */
export function claimSteps(status: ClaimStatus, kind: ShopClaim['kind'] = 'refund'): ClaimStep[] {
  if (status === 'REJECTED') {
    return [
      { key: 'submitted', state: 'done' },
      { key: 'review', state: 'done' },
      { key: 'rejected', state: 'rejected' },
    ];
  }
  if (kind === 'case' || status === 'CLOSED') {
    const closed = status === 'CLOSED' || status === 'REFUNDED';
    return [
      { key: 'submitted', state: 'done' },
      { key: 'review', state: closed ? 'done' : 'current' },
      { key: 'closed', state: closed ? 'done' : 'todo' },
    ];
  }
  const level = { SUBMITTED: 0, IN_REVIEW: 1, APPROVED: 2, REFUNDED: 4 }[status];
  const keys: ClaimStep['key'][] = ['submitted', 'review', 'approved', 'refunded'];
  return keys.map((key, i) => ({ key, state: i < level ? 'done' : i === level ? 'current' : 'todo' }));
}

/** Open claims first (they still need something), then newest. */
export function sortClaims(claims: readonly ShopClaim[]): ShopClaim[] {
  const open = (c: ShopClaim) => (c.status === 'SUBMITTED' || c.status === 'IN_REVIEW' || c.status === 'APPROVED' ? 0 : 1);
  return [...claims].sort((a, b) => open(a) - open(b) || Date.parse(b.created_at) - Date.parse(a.created_at));
}

export type ClaimStatusFilter = 'all' | 'open' | 'refunded' | 'rejected' | 'closed';

export function matchesStatusFilter(claim: ShopClaim, filter: ClaimStatusFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'open':
      return claim.status === 'SUBMITTED' || claim.status === 'IN_REVIEW' || claim.status === 'APPROVED';
    case 'refunded':
      return claim.status === 'REFUNDED';
    case 'rejected':
      return claim.status === 'REJECTED';
    case 'closed':
      return claim.status === 'CLOSED';
  }
}
