import { classifySeq } from './sockets';

/** Anything with a `type`; persisted conversation events also carry `seq` (ephemeral ones do not). */
export interface SeqEvent {
  type: string;
  seq?: number;
}

export interface SeqTrackerOptions<E extends SeqEvent> {
  /**
   * `staff`: the staff socket has no server gap repair, so a jump (seq > last + 1) triggers `fetchAfter` first.
   * `customer`: the server refills real gaps itself and staff-only events leave harmless holes: apply seq > last.
   */
  mode: 'customer' | 'staff';
  /** Applies one event. Persisted events arrive once each, in seq order; ephemeral ones immediately. */
  apply: (event: E) => void;
  /**
   * Persisted events with seq > afterSeq, ascending (staff: `GET /api/crm/conversations/{id}/events?after_seq=`,
   * customer: `GET /api/chat/conversations/{id}/history?after_seq=`). Called in pages while a page is full.
   */
  fetchAfter?: (afterSeq: number, signal: AbortSignal) => Promise<readonly E[]>;
  /** A catch-up fetch failed. Live events keep flowing; refetch your REST snapshot to fill the hole. */
  onError?: (error: unknown) => void;
  /** Page size of `fetchAfter` (default 500, the backend cap). */
  pageSize?: number;
}

/**
 * Applies conversation events exactly once and in order, from both the live socket and REST catch-ups.
 *
 * ```ts
 * const tracker = new SeqTracker<ConversationEvent>({ mode: 'staff', apply: onEvent, fetchAfter });
 * tracker.start(detail.conversation.last_seq); // baseline from REST, then catch up
 * socket.subscribe((frame) => tracker.push(frame)); // live frames (held until the baseline is known)
 * // after a reconnect / re-subscribe:
 * tracker.catchUp();
 * ```
 */
export class SeqTracker<E extends SeqEvent> {
  private last: number | null;
  private buffer: E[] = [];
  private running: Promise<void> | null = null;
  private again = false;
  private controller = new AbortController();
  private disposed = false;

  constructor(
    private readonly options: SeqTrackerOptions<E>,
    lastSeq: number | null = null,
  ) {
    this.last = lastSeq;
  }

  /** The last applied persisted seq (null until a baseline is known). */
  get lastSeq(): number | null {
    return this.last;
  }

  /** Sets the baseline (e.g. `conversation.last_seq` from REST; never moves backwards), then catches up. */
  start(lastSeq: number): Promise<void> {
    this.last = this.last === null ? lastSeq : Math.max(this.last, lastSeq);
    return this.catchUp();
  }

  /** Forget everything (e.g. another conversation). A running catch-up is abandoned. */
  reset(lastSeq: number | null = null): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.buffer = [];
    this.running = null;
    this.again = false;
    this.last = lastSeq;
  }

  dispose(): void {
    this.disposed = true;
    this.controller.abort();
    this.buffer = [];
  }

  /** Feed a live event. Ephemeral events apply at once; persisted ones are deduped, ordered and gap-checked. */
  push(event: E): void {
    if (this.disposed) return;
    if (typeof event.seq !== 'number') {
      this.options.apply(event);
      return;
    }
    if (this.last === null || this.running) {
      this.buffer.push(event);
      return;
    }
    const decision = classifySeq(this.last, event.seq, this.options.mode);
    if (decision === 'duplicate') return;
    if (decision === 'gap' && this.options.fetchAfter) {
      this.buffer.push(event);
      void this.catchUp();
      return;
    }
    this.last = event.seq;
    this.options.apply(event);
  }

  /** Fetches everything after `lastSeq` (when `fetchAfter` is set), applies it, then the held live events. */
  catchUp(): Promise<void> {
    if (this.disposed || this.last === null) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const run = this.run(this.controller.signal).finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  private async run(signal: AbortSignal): Promise<void> {
    const { fetchAfter, pageSize = 500 } = this.options;
    do {
      this.again = false;
      if (fetchAfter) {
        try {
          for (;;) {
            const page = await fetchAfter(this.last ?? 0, signal);
            if (signal.aborted || this.disposed) return;
            for (const event of [...page].sort(bySeq)) this.applyPersisted(event);
            if (page.length < pageSize) break;
          }
        } catch (error) {
          if (signal.aborted || this.disposed) return;
          this.options.onError?.(error);
        }
      }
      if (signal.aborted || this.disposed) return;
      // The REST list was complete when fetched: whatever is still missing is not visible to us.
      const held = this.buffer.sort(bySeq);
      this.buffer = [];
      for (const event of held) this.applyPersisted(event);
    } while (this.again && !this.disposed && !signal.aborted);
  }

  private applyPersisted(event: E): void {
    if (typeof event.seq !== 'number') {
      this.options.apply(event);
      return;
    }
    if (this.last !== null && event.seq <= this.last) return;
    this.last = event.seq;
    this.options.apply(event);
  }
}

function bySeq(a: SeqEvent, b: SeqEvent): number {
  return (a.seq ?? 0) - (b.seq ?? 0);
}
