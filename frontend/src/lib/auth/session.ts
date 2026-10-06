import type { AuthUser, LoginResponse } from '../api/types';
import { parseApiDate } from '../format';

/**
 * The session lives in memory + sessionStorage (per tab), so a customer and an agent can be signed in side by
 * side in two tabs. Signing out is broadcast on a BroadcastChannel (the `storage` event never fires for
 * sessionStorage):
 * - user-level reasons (`manual`, `disabled`, `role_changed`) sign out every tab of the SAME user;
 * - token-level reasons (`expired`, `unauthorized`) only sign out tabs holding the SAME token (a duplicated
 *   tab), so a separate, still valid sign-in of that user in another tab stays intact.
 * This module is framework-free: the API client reads the token here and signs out on 401.
 */

export interface Session {
  token: string;
  /** epoch ms (from `expires_at`) */
  expiresAt: number;
  user: AuthUser;
}

export type SignOutReason = 'manual' | 'expired' | 'unauthorized' | 'disabled' | 'role_changed' | 'other_tab';

interface ChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export interface SessionStoreOptions {
  storage?: Storage | null;
  channelName?: string;
  createChannel?: (name: string) => ChannelLike | null;
  now?: () => number;
}

export const SESSION_STORAGE_KEY = 'cs.session';
const DEFAULT_CHANNEL = 'cs-auth';

/** Reasons that end the user's access everywhere, not just this tab's token. */
const USER_LEVEL_REASONS: ReadonlySet<SignOutReason> = new Set<SignOutReason>(['manual', 'disabled', 'role_changed']);

interface SignOutMessage {
  type: 'signout';
  userId: string;
  scope: 'user' | 'token';
  /** Token fingerprint (never the token itself) for `scope: 'token'`. */
  tokenId?: string;
}

/** Short non-cryptographic fingerprint (FNV-1a, 2 x 32 bit) so tabs can compare tokens without sharing them. */
export function tokenFingerprint(token: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < token.length; i += 1) {
    const c = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function defaultChannel(name: string): ChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const user = v.user as Record<string, unknown> | undefined;
  return (
    typeof v.token === 'string' &&
    typeof v.expiresAt === 'number' &&
    !!user &&
    typeof user.id === 'string' &&
    typeof user.role === 'string' &&
    Array.isArray(user.permissions)
  );
}

export class SessionStore {
  private session: Session | null = null;
  private listeners = new Set<() => void>();
  private signOutListeners = new Set<(reason: SignOutReason) => void>();
  private storage: Storage | null;
  private channel: ChannelLike | null;
  private now: () => number;
  /** Why the last sign-out happened (shown once on the login page). */
  lastSignOutReason: SignOutReason | null = null;

  constructor(options: SessionStoreOptions = {}) {
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.now = options.now ?? Date.now;
    this.channel = (options.createChannel ?? defaultChannel)(options.channelName ?? DEFAULT_CHANNEL);
    if (this.channel) {
      this.channel.onmessage = (event: MessageEvent) => this.handleMessage(event.data);
    }
    this.session = this.read();
    if (this.session && this.session.expiresAt <= this.now()) {
      this.session = null;
      this.lastSignOutReason = 'expired';
      this.write(null);
    }
  }

  private read(): Session | null {
    try {
      const raw = this.storage?.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isSession(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private write(session: Session | null): void {
    try {
      if (session) this.storage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      else this.storage?.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // storage full or blocked: the session still lives in memory for this page
    }
  }

  private handleMessage(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const msg = data as Partial<SignOutMessage>;
    if (msg.type !== 'signout' || !this.session || msg.userId !== this.session.user.id) return;
    if (msg.scope === 'token' && msg.tokenId !== tokenFingerprint(this.session.token)) return;
    this.signOut('other_tab', { broadcast: false });
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** useSyncExternalStore-compatible. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): Session | null => this.session;

  /** Called with the reason whenever a signed-in session ends (sockets close, caches reset). */
  onSignOut(listener: (reason: SignOutReason) => void): () => void {
    this.signOutListeners.add(listener);
    return () => this.signOutListeners.delete(listener);
  }

  isExpired(): boolean {
    return !!this.session && this.session.expiresAt <= this.now();
  }

  /** The bearer token, or null when signed out or past `expires_at`. */
  getToken(): string | null {
    if (!this.session || this.isExpired()) return null;
    return this.session.token;
  }

  getUser(): AuthUser | null {
    return this.session?.user ?? null;
  }

  setFromLogin(response: LoginResponse): Session {
    const expiresAt = parseApiDate(response.expires_at).getTime();
    const session: Session = { token: response.access_token, expiresAt, user: response.user };
    this.session = session;
    this.lastSignOutReason = null;
    this.write(session);
    this.emit();
    return session;
  }

  updateUser(user: AuthUser): void {
    if (!this.session) return;
    this.session = { ...this.session, user };
    this.write(this.session);
    this.emit();
  }

  /** Idempotent: concurrent 401s sign out once. */
  signOut(reason: SignOutReason, options: { broadcast?: boolean } = {}): void {
    const current = this.session;
    if (!current) return;
    this.session = null;
    this.lastSignOutReason = reason;
    this.write(null);
    if (options.broadcast !== false && reason !== 'other_tab') {
      const message: SignOutMessage = USER_LEVEL_REASONS.has(reason)
        ? { type: 'signout', userId: current.user.id, scope: 'user' }
        : { type: 'signout', userId: current.user.id, scope: 'token', tokenId: tokenFingerprint(current.token) };
      try {
        this.channel?.postMessage(message);
      } catch {
        // channel closed: other tabs will notice on their next 401
      }
    }
    for (const l of this.signOutListeners) l(reason);
    this.emit();
  }

  clearSignOutReason(): void {
    this.lastSignOutReason = null;
  }

  dispose(): void {
    this.channel?.close();
    this.listeners.clear();
    this.signOutListeners.clear();
  }
}

/** The app-wide session store (one per tab). */
export const sessionStore = new SessionStore();
