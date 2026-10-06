import type {
  CustomerAuthOk,
  CustomerClientFrame,
  CustomerServerFrame,
  StaffAuthOk,
  StaffClientFrame,
  StaffServerFrame,
  StaffTopic,
} from './events';
import { RealtimeSocket, type AuthenticatedInfo, type RealtimeSocketOptions } from './RealtimeSocket';

export const CUSTOMER_WS_PATH = '/ws/customer-service';
export const STAFF_WS_PATH = '/ws/staff';

export interface FollowConversationOptions {
  /** Conversation to join; null/undefined = open-or-create (the server picks the latest open one). */
  conversationId: () => string | null | undefined;
  /**
   * Last persisted `seq` applied locally. A number resumes (`conversation.joined {resumed:true}`, then every
   * event with seq > last_seq is replayed); null/undefined is a fresh join (`conversation.joined.messages`).
   */
  lastSeq: () => number | null | undefined;
  /** Runs right after the join frame went out: resend unacked outbox messages here (original client_message_id). */
  afterJoin?: (info: AuthenticatedInfo<CustomerAuthOk['user']>) => void;
}

/** Customer gateway (contract/chat.md 4.7). The socket follows one conversation at a time. */
export class CustomerSocket extends RealtimeSocket<CustomerServerFrame, CustomerClientFrame, CustomerAuthOk['user']> {
  constructor(options: Omit<RealtimeSocketOptions, 'path'>) {
    super({ ...options, path: CUSTOMER_WS_PATH });
  }

  /** Sends `conversation.join` (fresh when `lastSeq` is null/undefined, a resume otherwise). False when not connected. */
  join(conversationId?: string | null, lastSeq?: number | null): boolean {
    return this.send({
      type: 'conversation.join',
      ...(conversationId ? { conversation_id: conversationId } : {}),
      ...(typeof lastSeq === 'number' && Number.isFinite(lastSeq) ? { last_seq: Math.max(0, Math.floor(lastSeq)) } : {}),
    });
  }

  /**
   * Keeps the socket joined: joins after every `auth.ok` (and at once when already authenticated), resuming
   * from `lastSeq()` when it is known, then calls `afterJoin`. Returns the unsubscribe function. Registering a
   * new follower (e.g. after "start a new conversation") joins the new conversation immediately.
   */
  follow(options: FollowConversationOptions): () => void {
    return this.onAuthenticated((info) => {
      this.join(options.conversationId(), options.lastSeq());
      options.afterJoin?.(info);
    });
  }
}

export interface StaffSocketOptions extends Omit<RealtimeSocketOptions, 'path'> {
  /** Topics the user may subscribe to (the provider checks permissions). Others are never sent. */
  canSubscribe?: (topic: StaffTopic) => boolean;
}

const FORBIDDEN_TOPIC = /^Cannot subscribe to '(.+)'$/;

/**
 * Staff gateway with ref-counted topic subscriptions. Subscriptions are per connection on the server, so they
 * are re-sent after every auth.ok. Two components asking for the same topic share one subscription. A topic
 * the user may not use (checked locally, or refused by the server with `error forbidden`) is kept in the
 * ref-count but never sent again.
 */
export class StaffSocket extends RealtimeSocket<StaffServerFrame, StaffClientFrame, StaffAuthOk['user']> {
  private topics = new Map<StaffTopic, number>();
  private rejected = new Set<StaffTopic>();
  private readonly canSubscribe: (topic: StaffTopic) => boolean;

  constructor(options: StaffSocketOptions) {
    const { canSubscribe, ...rest } = options;
    super({ ...rest, path: STAFF_WS_PATH });
    this.canSubscribe = canSubscribe ?? (() => true);
  }

  /** Current topics (for debugging and tests). */
  get activeTopics(): StaffTopic[] {
    return [...this.topics.keys()].filter((t) => !this.rejected.has(t));
  }

  /** Topics refused locally (no permission) or by the server. */
  get rejectedTopics(): StaffTopic[] {
    return [...this.rejected];
  }

  addTopic(topic: StaffTopic): void {
    const count = this.topics.get(topic) ?? 0;
    this.topics.set(topic, count + 1);
    if (count > 0) return;
    if (!this.canSubscribe(topic)) {
      this.rejected.add(topic);
      return;
    }
    if (this.isAuthenticated) this.sendRaw({ type: 'subscribe', topic });
  }

  removeTopic(topic: StaffTopic): void {
    const count = this.topics.get(topic) ?? 0;
    if (count > 1) {
      this.topics.set(topic, count - 1);
      return;
    }
    this.topics.delete(topic);
    const wasRejected = this.rejected.delete(topic);
    if (count === 1 && !wasRejected && this.isAuthenticated) this.sendRaw({ type: 'unsubscribe', topic });
  }

  protected override afterAuthenticated(): void {
    for (const topic of this.topics.keys()) {
      if (!this.rejected.has(topic)) this.sendRaw({ type: 'subscribe', topic });
    }
  }

  protected override onServerFrame(frame: StaffServerFrame): void {
    if (frame.type !== 'error' || frame.code !== 'forbidden') return;
    const topic = FORBIDDEN_TOPIC.exec(frame.message)?.[1] as StaffTopic | undefined;
    if (topic && this.topics.has(topic)) this.rejected.add(topic);
  }
}

/**
 * Seq bookkeeping for persisted conversation events.
 * - customer socket (server repairs gaps; staff-only events leave harmless holes): `apply` whenever seq > last.
 * - staff socket (no server gap repair): `gap` when seq > last + 1, then fetch `/events?after_seq=last` first.
 * `SeqTracker` (./seq) applies these rules for you.
 */
export type SeqDecision = 'apply' | 'duplicate' | 'gap';

export function classifySeq(lastSeq: number, seq: number, mode: 'customer' | 'staff'): SeqDecision {
  if (seq <= lastSeq) return 'duplicate';
  if (mode === 'staff' && seq > lastSeq + 1) return 'gap';
  return 'apply';
}
