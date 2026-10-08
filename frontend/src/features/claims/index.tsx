import { ClaimsPage } from './ClaimsPage';

/** Customer complaints at /claims (inside <CustomerShell>, page layout). */
export function ClaimsRoute() {
  return <ClaimsPage />;
}

export { ClaimCard, ClaimSteps, claimStatusTone, useClaimReason } from './ClaimCard';
