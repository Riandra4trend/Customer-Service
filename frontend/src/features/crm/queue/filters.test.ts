import { describe, expect, it } from 'vitest';
import {
  activeChips,
  baseTotal,
  canonicalQueueSearch,
  clearRefinements,
  countRefinements,
  DEFAULT_FILTERS,
  MORE_KEYS,
  overviewQuery,
  parseQueueParams,
  PRIORITY_FILTERS,
  queueQueryKey,
  refinementOfParam,
  removeRefinement,
  toggleValue,
  toQueueParams,
  toQueueQuery,
  type QueueFilters,
} from './filters';

const parse = (search: string) => parseQueueParams(new URLSearchParams(search));

describe('parseQueueParams', () => {
  it('returns the defaults for an empty URL', () => {
    expect(parse('')).toEqual(DEFAULT_FILTERS);
  });

  it('reads every refinement, CSV values and case-insensitive codes', () => {
    const f = parse(
      'view=escalated&vertical=food,market&queue=Refund,delivery&priority=high,URGENT&assignee=unassigned&sla=breached' +
        '&case_status=open,pending_customer&intent=wrong_item&days=7&q=%20dewi%20&sort=recent',
    );
    expect(f).toEqual<QueueFilters>({
      view: 'escalated',
      q: 'dewi',
      sort: 'recent',
      // canonical order of the allowed lists, not the URL order
      queue: ['refund', 'delivery'],
      priority: ['urgent', 'high'],
      assignee: 'unassigned',
      sla: ['breached'],
      caseStatus: ['OPEN', 'PENDING_CUSTOMER'],
      intent: ['WRONG_ITEM'],
      vertical: ['MARKET', 'FOOD'],
      days: 7,
    });
  });

  it('drops unknown values instead of failing', () => {
    const f = parse('view=bogus&queue=nope,voucher&priority=critical&assignee=bob&sla=later&case_status=DONE&vertical=TRAVEL&days=500&sort=x');
    expect(f.view).toBe('all');
    expect(f.queue).toEqual(['voucher']);
    expect(f.priority).toEqual([]);
    expect(f.assignee).toBe('');
    expect(f.sla).toEqual([]);
    expect(f.caseStatus).toEqual([]);
    expect(f.vertical).toEqual([]);
    expect(f.days).toBe(14);
    expect(f.sort).toBe('urgency');
  });

  it('accepts agent ids and the me / unassigned keywords as assignee', () => {
    expect(parse('assignee=usr_76be155edd40a426b71f').assignee).toBe('usr_76be155edd40a426b71f');
    expect(parse('assignee=ME').assignee).toBe('me');
    expect(parse('assignee=usr_bad-id!').assignee).toBe('');
  });

  it('deduplicates values and ignores empty CSV parts', () => {
    const f = parse('priority=high,,high,%20low&intent=wrong_item,WRONG_ITEM,bad code');
    expect(f.priority).toEqual(['high', 'low']);
    expect(f.intent).toEqual(['WRONG_ITEM']);
  });

  it('cuts the search at 80 characters', () => {
    expect(parse(`q=${'a'.repeat(120)}`).q).toHaveLength(80);
  });

  it('maps legacy queue views to the queue refinement', () => {
    for (const queue of ['payment', 'refund', 'delivery', 'fraud_review']) {
      const f = parse(`view=${queue}&q=budi`);
      expect(f.view).toBe('all');
      expect(f.queue).toEqual([queue]);
      expect(f.q).toBe('budi');
    }
  });

  it('maps the legacy high-priority view to active cases with urgent + high', () => {
    const f = parse('view=high_priority');
    expect(f.view).toBe('escalated');
    expect(f.priority).toEqual(['urgent', 'high']);
  });
});

describe('toQueueParams / canonicalQueueSearch', () => {
  it('leaves defaults out so a clean queue has a clean URL', () => {
    expect(toQueueParams(DEFAULT_FILTERS).toString()).toBe('');
  });

  it('round-trips through parse in a stable order', () => {
    const search = 'view=mine&vertical=FOOD&queue=refund&priority=urgent%2Chigh&assignee=me&sla=due_soon&case_status=OPEN&intent=WRONG_ITEM&days=30&q=ORD-11002&sort=recent';
    const f = parse(search);
    expect(toQueueParams(f).toString()).toBe(search);
    expect(parse(toQueueParams(f).toString())).toEqual(f);
  });

  it('returns the canonical search only when it differs', () => {
    expect(canonicalQueueSearch('')).toBeNull();
    expect(canonicalQueueSearch('view=waiting')).toBeNull();
    expect(canonicalQueueSearch('view=refund')).toBe('queue=refund');
    expect(canonicalQueueSearch('view=high_priority&sort=recent')).toBe('view=escalated&priority=urgent%2Chigh&sort=recent');
    expect(canonicalQueueSearch('priority=high,urgent&view=all')).toBe('priority=urgent%2Chigh');
  });
});

describe('toQueueQuery', () => {
  it('sends the legacy view filter and CSV refinements, defaults left out', () => {
    expect(toQueueQuery(DEFAULT_FILTERS)).toEqual({ filter: 'all' });
    const f = parse('view=waiting&vertical=FOOD&queue=refund,delivery&priority=urgent,high&assignee=unassigned&days=7&q=dewi');
    expect(toQueueQuery(f)).toEqual({
      filter: 'waiting',
      q: 'dewi',
      vertical: 'FOOD',
      queue: 'refund,delivery',
      priority: 'urgent,high',
      assignee: 'unassigned',
      days: '7',
    });
  });

  it('turns the Past SLA view into filter=all + sla=breached (overriding another SLA choice)', () => {
    expect(toQueueQuery(parse('view=sla_breached'))).toEqual({ filter: 'all', sla: 'breached' });
    expect(toQueueQuery(parse('view=sla_breached&sla=on_track'))).toEqual({ filter: 'all', sla: 'breached' });
  });

  it('builds stable query keys whatever the key order', () => {
    expect(queueQueryKey({ q: 'x', filter: 'all' })).toBe(queueQueryKey({ filter: 'all', q: 'x' }));
    expect(queueQueryKey({ filter: 'all', q: '' })).toBe('filter=all');
    expect(overviewQuery()).toEqual({ filter: 'all' });
    expect(overviewQuery(30)).toEqual({ filter: 'all', days: '30' });
  });
});

describe('chips and clearing', () => {
  const f = parse('view=escalated&vertical=FOOD&priority=urgent,high&assignee=me&case_status=OPEN&days=7&q=budi&sort=recent');

  it('lists one chip per active refinement in display order', () => {
    expect(activeChips(f)).toEqual([
      { key: 'vertical', values: ['FOOD'] },
      { key: 'priority', values: ['urgent', 'high'] },
      { key: 'assignee', values: ['me'] },
      { key: 'caseStatus', values: ['OPEN'] },
      { key: 'days', values: ['7'] },
    ]);
    expect(countRefinements(f)).toBe(5);
    expect(countRefinements(f, MORE_KEYS)).toBe(2);
  });

  it('removes one refinement at a time', () => {
    const next = removeRefinement(f, 'priority');
    expect(next.priority).toEqual([]);
    expect(next.vertical).toEqual(['FOOD']);
    expect(removeRefinement(f, 'days').days).toBe(14);
    expect(removeRefinement(f, 'assignee').assignee).toBe('');
  });

  it('clears every refinement but keeps the view, search and sort', () => {
    expect(clearRefinements(f)).toEqual({ ...DEFAULT_FILTERS, view: 'escalated', q: 'budi', sort: 'recent' });
  });

  it('does not count the SLA refinement inside the Past SLA view', () => {
    expect(countRefinements(parse('view=sla_breached&sla=on_track'))).toBe(0);
  });

  it('toggles values in canonical order', () => {
    expect(toggleValue(['low'], 'urgent', PRIORITY_FILTERS)).toEqual(['urgent', 'low']);
    expect(toggleValue(['urgent', 'low'], 'urgent', PRIORITY_FILTERS)).toEqual(['low']);
  });

  it('maps API parameter names back to refinements', () => {
    expect(refinementOfParam('case_status')).toBe('caseStatus');
    expect(refinementOfParam('queue')).toBe('queue');
    expect(refinementOfParam('filter')).toBeNull();
  });

  it('derives the base-set size from the priority facet', () => {
    expect(baseTotal({ priority: { high: 2, medium: 3 } })).toBe(5);
    expect(baseTotal(undefined)).toBeNull();
  });
});
