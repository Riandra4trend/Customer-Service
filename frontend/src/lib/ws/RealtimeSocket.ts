import { API_BASE_URL } from '../api/client';
import { WS_CLOSE } from './events';

/**
 * One WebSocket connection implementing the backend protocol (contract/auth.md 5.8):
 * - URL from `location` (ws/wss) or VITE_API_BASE_URL; the token is NEVER in the URL;
 * - first frame `{type:"auth", token}`; state becomes `open` only after `auth.ok`;
 * - every server `ping` is answered with `{type:"pong"}` (server pings are JSON, the browser won't answer);
 * - a watchdog reconnects when nothing arrived for `staleAfterMs` (server pings every 20 s);
 * - close 4401: ask `onAuthRejected` (check /me, retry once, then sign out); 4403: never retry;
 *   4408 and every other unexpected close: reconnect with exponential backoff + jitter;
 * - before reconnecting, a missing/expired token ends the socket (`onExpired`).
 * Resume logic (customer `conversation.join` with last_seq, staff re-subscribe + REST refetch) runs in
 * `onAuthenticated` listeners, which fire after every `auth.ok` with `reconnect: true` after the first. A
 * listener added while the socket is already authenticated is called once right away (`replay: true`), so a
 * component that mounts late (e.g. the chat after returning from the knowledge viewer) still joins.
 */

export type SocketState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface SocketSnapshot {
  state: SocketState;
  /** Reconnect attempts since the last successful auth. */
  attempt: number;
  /** When the next reconnect is scheduled (epoch ms), if any. */
  nextRetryAt: number | null;
  lastClose: { code: number; reason: string } | null;
}

export interface BackoffOptions {
  initialMs: number;
  maxMs: number;
  factor: number;
  /** 0..1: the delay is randomized within [delay * (1 - jitter), delay]. */
  jitter: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 500, maxMs: 30_000, factor: 2, jitter: 0.5 };

/** Delay before reconnect attempt `attempt` (0-based). Pure, exported for tests. */
export function backoffDelay(attempt: number, options: BackoffOptions = DEFAULT_BACKOFF, random: () => number = Math.random): number {
  const base = Math.min(options.maxMs, options.initialMs * options.factor ** attempt);
  const min = base * (1 - options.jitter);
  return Math.round(min + (base - min) * random());
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface AuthenticatedInfo<TUser> {
  user: TUser;
  /** false on the first auth.ok of this socket, true after every reconnect (refetch REST state then). */
  reconnect: boolean;
  /**
   * true when the listener subscribed after the current auth.ok and is being told about it late (not a
   * reconnect for that listener: it loaded its REST state itself).
   */
  replay: boolean;
}

export interface RealtimeSocketOptions {
  /** "/ws/customer-service" or "/ws/staff". */
  path: string;
  getToken: () => string | null;
  /**
   * Close 4401. Resolve true to reconnect, false to stop (the caller signs out).
   * `attempt` counts consecutive 4401s since the last auth.ok (1 = first).
   */
  onAuthRejected?: (info: { attempt: number }) => Promise<boolean> | boolean;
  /** Close 4403: wrong account kind for this gateway. */
  onForbidden?: () => void;
  /** No usable token when a reconnect was due. */
  onExpired?: () => void;
  WebSocketImpl?: WebSocketCtor;
  url?: string;
  backoff?: Partial<BackoffOptions>;
  random?: () => number;
  /** Reconnect if no frame arrived for this long (default 70 s; the server pings every 20 s). */
  staleAfterMs?: number;
  /** Reconnect if `auth.ok` does not arrive this long after open (default 15 s). */
  authTimeoutMs?: number;
}

const OPEN = 1;
const CLIENT_STALE_CLOSE = 4000;

/** ws(s)://host/path from VITE_API_BASE_URL when set, else from the page location (dev proxy / same origin). */
export function buildWsUrl(path: string): string {
  if (API_BASE_URL && /^https?:\/\//.test(API_BASE_URL)) {
    return `${API_BASE_URL.replace(/^http/, 'ws').replace(/\/$/, '')}${path}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

type FrameHandler<T> = (frame: T) => void;

export class RealtimeSocket<TServer extends { type: string }, TClient extends { type: string }, TUser = unknown> {
  protected readonly options: RealtimeSocketOptions;
  private readonly backoff: BackoffOptions;
  private readonly random: () => number;
  private ws: WebSocketLike | null = null;
  private snapshot: SocketSnapshot = { state: 'idle', attempt: 0, nextRetryAt: null, lastClose: null };
  private handlers = new Set<FrameHandler<TServer>>();
  private stateListeners = new Set<() => void>();
  private authListeners = new Set<(info: AuthenticatedInfo<TUser>) => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastFrameAt = 0;
  private authenticatedOnce = false;
  private authed = false;
  private lastAuthUser: TUser | null = null;
  /** true while a 4401 is being checked (onAuthRejected): nothing may open a socket meanwhile. */
  private authCheckPending = false;
  private consecutiveAuthFailures = 0;
  private stopped = false;
  private disposed = false;
  private readonly onOnline = () => {
    if (this.snapshot.state === 'reconnecting') this.retryNow();
  };

  constructor(options: RealtimeSocketOptions) {
    this.options = options;
    this.backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
    this.random = options.random ?? Math.random;
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
  }

  // ---------------------------------------------------------------- public API

  getSnapshot = (): SocketSnapshot => this.snapshot;
  getState = (): SocketState => this.snapshot.state;

  /** useSyncExternalStore-compatible state subscription. */
  onStateChange = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  /** Every server frame except ping/pong (handled internally). Returns an unsubscribe function. */
  subscribe = (handler: FrameHandler<TServer>): (() => void) => {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  };

  /**
   * Fires after each `auth.ok`: rejoin / resubscribe / refetch here. When the socket is already authenticated,
   * the listener is also called once (in a microtask) with `replay: true, reconnect: false`.
   */
  onAuthenticated = (listener: (info: AuthenticatedInfo<TUser>) => void): (() => void) => {
    this.authListeners.add(listener);
    if (this.authed) {
      const ws = this.ws;
      queueMicrotask(() => {
        if (!this.authListeners.has(listener) || !this.authed || this.ws !== ws) return;
        listener({ user: this.lastAuthUser as TUser, reconnect: false, replay: true });
      });
    }
    return () => {
      this.authListeners.delete(listener);
    };
  };

  /** true between `auth.ok` and the next close. */
  get authenticated(): boolean {
    return this.authed;
  }

  /** Starts the connection (idempotent). */
  connect = (): void => {
    if (this.disposed) return;
    if (this.ws || this.retryTimer || this.authCheckPending) return;
    this.stopped = false;
    this.open(this.authenticatedOnce ? 'reconnecting' : 'connecting');
  };

  /** Sends a frame once authenticated. Returns false when not connected (callers keep an outbox). */
  send = (frame: TClient): boolean => {
    if (!this.ws || this.ws.readyState !== OPEN || !this.authed) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  };

  /** Skip the backoff wait (e.g. a "Reconnect now" button, or the browser came back online). */
  retryNow = (): void => {
    if (this.disposed || this.stopped || this.authCheckPending) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (!this.ws) this.open('reconnecting');
  };

  /** Client-initiated close (sign-out, leaving the area). No reconnect. */
  close = (): void => {
    this.stopped = true;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    this.authed = false;
    this.lastAuthUser = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close(1000, 'client closed');
      } catch {
        // already closed
      }
    }
    this.setSnapshot({ state: 'closed', nextRetryAt: null });
  };

  /** close() + drop every listener. The instance cannot be reused. */
  dispose = (): void => {
    this.close();
    this.disposed = true;
    this.handlers.clear();
    this.authListeners.clear();
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
  };

  // ---------------------------------------------------------------- hooks for subclasses

  /** Called right after auth.ok, before listeners (subclasses re-send subscriptions here). */
  protected afterAuthenticated(): void {}

  /** Sees every server frame (except ping/pong) before the subscribers do. */
  protected onServerFrame(frame: TServer): void {
    void frame;
  }

  /** Raw send that ignores the auth gate (only for protocol frames). */
  protected sendRaw(frame: TClient | { type: 'pong' }): boolean {
    if (!this.ws || this.ws.readyState !== OPEN) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  protected get isAuthenticated(): boolean {
    return this.authed;
  }

  // ---------------------------------------------------------------- internals

  private setSnapshot(patch: Partial<SocketSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.stateListeners) l();
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.authTimer) clearTimeout(this.authTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    this.retryTimer = null;
    this.authTimer = null;
    this.watchdog = null;
  }

  private open(state: 'connecting' | 'reconnecting'): void {
    // Never two live connections: a second one would dispatch every frame twice and outlive dispose().
    if (this.ws || this.disposed) return;
    const token = this.options.getToken();
    if (!token) {
      this.stopped = true;
      this.setSnapshot({ state: 'closed', nextRetryAt: null });
      this.options.onExpired?.();
      return;
    }
    this.setSnapshot({ state, nextRetryAt: null });
    const Ctor: WebSocketCtor = this.options.WebSocketImpl ?? WebSocket;
    let ws: WebSocketLike;
    try {
      ws = new Ctor(this.options.url ?? buildWsUrl(this.options.path));
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.authed = false;
    this.lastFrameAt = Date.now();

    ws.onopen = () => {
      const current = this.options.getToken();
      if (!current) {
        this.close();
        this.options.onExpired?.();
        return;
      }
      ws.send(JSON.stringify({ type: 'auth', token: current }));
      this.authTimer = setTimeout(() => this.forceReconnect(), this.options.authTimeoutMs ?? 15_000);
    };
    ws.onmessage = (event: MessageEvent) => this.handleMessage(event.data);
    ws.onerror = () => {
      // The close event follows and drives the reconnect decision.
    };
    ws.onclose = (event: CloseEvent) => {
      void this.handleClose(ws, event.code, event.reason);
    };
    this.startWatchdog();
  }

  private startWatchdog(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    const staleAfter = this.options.staleAfterMs ?? 70_000;
    const every = Math.max(1000, Math.min(10_000, Math.floor(staleAfter / 4)));
    this.watchdog = setInterval(() => {
      if (this.ws && Date.now() - this.lastFrameAt > staleAfter) this.forceReconnect();
    }, every);
  }

  /** Drops a silent/stuck connection; the close handler then schedules a reconnect. */
  private forceReconnect(): void {
    const ws = this.ws;
    if (!ws) return;
    try {
      ws.close(CLIENT_STALE_CLOSE, 'stale');
    } catch {
      // ignore
    }
    // Some engines never fire close for a dead TCP connection: handle it ourselves.
    void this.handleClose(ws, CLIENT_STALE_CLOSE, 'stale');
  }

  private handleMessage(data: unknown): void {
    this.lastFrameAt = Date.now();
    if (typeof data !== 'string') return;
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object' || typeof (frame as { type?: unknown }).type !== 'string') return;
    const typed = frame as TServer & { user?: TUser };
    switch (typed.type) {
      case 'ping':
        // Only client frames reset the server's idle timer (4408 after ~75 s): always answer.
        this.sendRaw({ type: 'pong' });
        return;
      case 'pong':
        return;
      case 'auth.ok': {
        if (this.authTimer) clearTimeout(this.authTimer);
        this.authTimer = null;
        this.authed = true;
        this.lastAuthUser = typed.user as TUser;
        const reconnect = this.authenticatedOnce;
        this.authenticatedOnce = true;
        this.consecutiveAuthFailures = 0;
        this.setSnapshot({ state: 'open', attempt: 0, nextRetryAt: null });
        this.afterAuthenticated();
        for (const l of [...this.authListeners]) {
          try {
            l({ user: typed.user as TUser, reconnect, replay: false });
          } catch (error) {
            console.error('Realtime auth listener failed', error);
          }
        }
        break;
      }
      default:
        break;
    }
    this.onServerFrame(typed);
    for (const h of [...this.handlers]) {
      try {
        h(typed);
      } catch (error) {
        // One broken handler must not starve the others.
        console.error('Realtime handler failed', error);
      }
    }
  }

  private async handleClose(ws: WebSocketLike, code: number, reason: string): Promise<void> {
    if (ws !== this.ws) return; // stale socket (already replaced or closed by us)
    this.ws = null;
    this.authed = false;
    this.lastAuthUser = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    if (this.authTimer) clearTimeout(this.authTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    this.authTimer = null;
    this.watchdog = null;
    this.setSnapshot({ lastClose: { code, reason } });
    if (this.stopped || this.disposed) {
      this.setSnapshot({ state: 'closed', nextRetryAt: null });
      return;
    }

    if (code === WS_CLOSE.WRONG_ACCOUNT) {
      this.stopped = true;
      this.setSnapshot({ state: 'closed', nextRetryAt: null });
      this.options.onForbidden?.();
      return;
    }

    if (code === WS_CLOSE.AUTH_FAILED) {
      this.consecutiveAuthFailures += 1;
      this.setSnapshot({ state: 'reconnecting' });
      let retry = false;
      // connect()/retryNow() (a mounting consumer, "Reconnect now", the `online` event) wait for this check.
      this.authCheckPending = true;
      try {
        retry = this.options.onAuthRejected
          ? await this.options.onAuthRejected({ attempt: this.consecutiveAuthFailures })
          : false;
      } catch {
        retry = false;
      } finally {
        this.authCheckPending = false;
      }
      if (this.stopped || this.disposed) return;
      if (!retry) {
        this.stopped = true;
        this.setSnapshot({ state: 'closed', nextRetryAt: null });
        return;
      }
    }

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.disposed || this.ws) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (!this.options.getToken()) {
      this.stopped = true;
      this.setSnapshot({ state: 'closed', nextRetryAt: null });
      this.options.onExpired?.();
      return;
    }
    const attempt = this.snapshot.attempt;
    const delay = backoffDelay(attempt, this.backoff, this.random);
    this.setSnapshot({ state: 'reconnecting', attempt: attempt + 1, nextRetryAt: Date.now() + delay });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.ws) return;
      this.open('reconnecting');
    }, delay);
  }
}
