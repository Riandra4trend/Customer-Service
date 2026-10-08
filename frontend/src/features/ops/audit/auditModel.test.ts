import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, cleanDraft, draftKey, parseAuditParams, pendingDrafts, settleDrafts, showValues, toAuditParams, type AuditFilters } from './auditModel';

const withFilters = (patch: Partial<AuditFilters>): AuditFilters => ({ ...EMPTY_FILTERS, ...patch });

describe('audit filter drafts', () => {
  it('cleans a draft exactly like the URL does', () => {
    expect(cleanDraft('order', ' ord-10001 ')).toBe('ORD-10001');
    expect(cleanDraft('action', ' tool.% ')).toBe('tool.');
    expect(cleanDraft('q', '  refund  ')).toBe('refund');
    const typed = withFilters({ order: cleanDraft('order', 'ord-1'), action: cleanDraft('action', 'knowledge.') });
    expect(parseAuditParams(toAuditParams(typed))).toEqual(typed);
  });

  it('only the drafts that differ from the URL are pending', () => {
    const url = withFilters({ action: 'tool.', order: 'ORD-10001' });
    expect(pendingDrafts({ action: 'tool.', order: 'ord-10001' }, url)).toEqual({});
    expect(pendingDrafts({ action: 'knowledge.', q: ' abc ' }, url)).toEqual({ action: 'knowledge.', q: 'abc' });
    // An emptied field is pending too: it removes the filter.
    expect(pendingDrafts({ order: '' }, url)).toEqual({ order: '' });
  });

  it('settles the drafts the URL now holds and keeps newer typing', () => {
    const drafts = { action: 'knowledge.', order: '', q: 'ab' };
    const url = withFilters({ action: 'knowledge.', q: 'a' });
    expect(settleDrafts(drafts, url)).toEqual({ q: 'ab' });
    const unchanged = { q: 'ab' };
    expect(settleDrafts(unchanged, url)).toBe(unchanged);
  });

  it('"clear all" right after typing: the cleared order never comes back', () => {
    // The URL still shows the old filters (the navigation is pending) when the person types again.
    const stale = withFilters({ action: 'tool.', order: 'ORD-10001' });
    const cleared = showValues({}, { action: '', order: '', q: '' }, stale);
    const typed = { ...cleared, action: 'knowledge.' };
    const next = { ...EMPTY_FILTERS, ...pendingDrafts(typed, stale) };
    expect(next).toEqual(withFilters({ action: 'knowledge.' }));
    // A field already empty in the URL needs no draft.
    expect(showValues({ q: 'x' }, { q: '' }, EMPTY_FILTERS)).toEqual({});
  });

  it('keys only the text filters', () => {
    expect(draftKey(withFilters({ actor: 'ai', limit: 500 }))).toBe(draftKey(EMPTY_FILTERS));
    expect(draftKey(withFilters({ order: 'ORD-1' }))).not.toBe(draftKey(withFilters({ q: 'ORD-1' })));
  });
});
