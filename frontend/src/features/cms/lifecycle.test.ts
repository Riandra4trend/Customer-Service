import { describe, expect, it } from 'vitest';
import { liveState, nextStep, servingVersion } from './lifecycle';
import type { DocumentVersion } from './types';

const NOW = Date.parse('2026-10-09T02:57:00+07:00');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function version(patch: Partial<DocumentVersion>): DocumentVersion {
  return {
    id: 'dv_x',
    version_number: 1,
    version_label: '1.0',
    lifecycle_status: 'PUBLISHED',
    processing_status: 'READY',
    effective_from: null,
    effective_until: null,
    ...patch,
  } as DocumentVersion;
}

describe('live state of a version', () => {
  it('a version published a moment ago is live although the page clock lags behind', () => {
    // "Publish now" stamps the server time; the shared page clock may still be up to a minute old.
    const v41 = version({ id: 'dv_41', version_number: 2, version_label: '4.1', effective_from: iso(20_000) });
    const v40 = version({ id: 'dv_40', version_label: '4.0', lifecycle_status: 'SUPERSEDED', effective_from: iso(-86_400_000), effective_until: iso(20_000) });
    expect(liveState(v41, NOW)).toEqual({ kind: 'live' });
    expect(liveState(v40, NOW)).toEqual({ kind: 'history' });
    expect(servingVersion([v41, v40], NOW)?.version_label).toBe('4.1');
    expect(nextStep({ status: 'ACTIVE', requires_approval: true } as never, [v41, v40], NOW)).toEqual({ kind: 'settled' });
  });

  it('a version that starts later is scheduled', () => {
    const later = version({ effective_from: iso(3_600_000) });
    expect(liveState(later, NOW)).toEqual({ kind: 'scheduled', from: later.effective_from });
  });
});
