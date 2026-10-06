import { describe, expect, it, vi } from 'vitest';
import { SeqTracker, type SeqEvent } from './seq';

const ev = (seq: number | undefined, type = 'message'): SeqEvent => (seq === undefined ? { type } : { type, seq });

describe('SeqTracker', () => {
  it('holds live events until the baseline is known, then applies them once and in order', async () => {
    const applied: (number | string)[] = [];
    const tracker = new SeqTracker<SeqEvent>({ mode: 'staff', apply: (e) => applied.push(e.seq ?? e.type), fetchAfter: async () => [] });
    tracker.push(ev(12));
    tracker.push(ev(11));
    tracker.push(ev(undefined, 'message.delta')); // ephemeral: applied at once
    await tracker.start(10);
    tracker.push(ev(12)); // duplicate
    tracker.push(ev(13));
    expect(applied).toEqual(['message.delta', 11, 12, 13]);
    expect(tracker.lastSeq).toBe(13);
  });

  it('staff mode: a gap fetches the missing events before applying the live one', async () => {
    const applied: number[] = [];
    const fetchAfter = vi.fn(async (after: number) => [6, 7, 8].filter((s) => s > after).map((s) => ev(s)));
    const tracker = new SeqTracker<SeqEvent>({ mode: 'staff', apply: (e) => applied.push(e.seq ?? -1), fetchAfter }, 5);
    tracker.push(ev(6));
    tracker.push(ev(9));
    await tracker.catchUp();
    expect(fetchAfter).toHaveBeenCalledWith(6, expect.any(AbortSignal));
    expect(applied).toEqual([6, 7, 8, 9]);
  });

  it('customer mode applies across holes without fetching', () => {
    const applied: number[] = [];
    const fetchAfter = vi.fn(async () => []);
    const tracker = new SeqTracker<SeqEvent>({ mode: 'customer', apply: (e) => applied.push(e.seq ?? -1), fetchAfter }, 5);
    tracker.push(ev(8));
    tracker.push(ev(7));
    expect(applied).toEqual([8]);
    expect(fetchAfter).not.toHaveBeenCalled();
  });

  it('pages through full pages and keeps live events flowing when a catch-up fails', async () => {
    const applied: number[] = [];
    const pages = [[ev(1), ev(2)], [ev(3)]];
    const tracker = new SeqTracker<SeqEvent>(
      { mode: 'staff', pageSize: 2, apply: (e) => applied.push(e.seq ?? -1), fetchAfter: async () => pages.shift() ?? [] },
      0,
    );
    await tracker.catchUp();
    expect(applied).toEqual([1, 2, 3]);

    const onError = vi.fn();
    const failing = new SeqTracker<SeqEvent>(
      { mode: 'staff', apply: (e) => applied.push(e.seq ?? -1), fetchAfter: () => Promise.reject(new Error('offline')), onError },
      10,
    );
    failing.push(ev(12));
    await failing.catchUp();
    expect(onError).toHaveBeenCalled();
    expect(applied.at(-1)).toBe(12);
  });
});
