import { describe, expect, it, vi } from 'vitest';
import type { LoginResponse } from '../api/types';
import { canAccessPath, hasPermission, homePathFor, ROLE_PERMISSIONS, safeNextPath } from './permissions';
import { SESSION_STORAGE_KEY, SessionStore } from './session';

function login(
  userId = 'usr_1',
  role: LoginResponse['user']['role'] = 'CUSTOMER_SERVICE_AGENT',
  expiresInMs = 3_600_000,
  token = 'tok',
): LoginResponse {
  return {
    access_token: token,
    token_type: 'bearer',
    expires_at: new Date(Date.now() + expiresInMs).toISOString().replace('Z', '123+00:00'),
    user: { id: userId, email: 'a@b.c', name: 'A', role, customer_id: null, permissions: [...ROLE_PERMISSIONS[role]] },
  };
}

class FakeChannel {
  static all: FakeChannel[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor() {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) if (c !== this) c.onmessage?.({ data } as MessageEvent);
  }
  close() {
    FakeChannel.all = FakeChannel.all.filter((c) => c !== this);
  }
}

describe('permissions', () => {
  it('matches the contract counts per role', () => {
    expect(ROLE_PERMISSIONS.ADMIN).toHaveLength(25);
    expect(ROLE_PERMISSIONS.SUPERVISOR).toHaveLength(18);
    expect(ROLE_PERMISSIONS.CUSTOMER_SERVICE_AGENT).toHaveLength(9);
    expect(ROLE_PERMISSIONS.KNOWLEDGE_MANAGER).toHaveLength(7);
    expect(ROLE_PERMISSIONS.VIEWER).toHaveLength(4);
    expect(ROLE_PERMISSIONS.CUSTOMER).toEqual(['chat:use']);
    expect(ROLE_PERMISSIONS.ADMIN).not.toContain('chat:use');
  });

  it('routes each role to its landing page', () => {
    expect(homePathFor('CUSTOMER')).toBe('/');
    expect(homePathFor('CUSTOMER_SERVICE_AGENT')).toBe('/crm');
    expect(homePathFor('VIEWER')).toBe('/crm');
    expect(homePathFor('ADMIN')).toBe('/crm');
    expect(homePathFor('KNOWLEDGE_MANAGER')).toBe('/cms');
  });

  it('checks paths for ?next=', () => {
    const agent = { role: 'CUSTOMER_SERVICE_AGENT' as const, permissions: [...ROLE_PERMISSIONS.CUSTOMER_SERVICE_AGENT] };
    const customer = { role: 'CUSTOMER' as const, permissions: [...ROLE_PERMISSIONS.CUSTOMER] };
    expect(canAccessPath(agent, '/crm/conversations/x')).toBe(true);
    expect(canAccessPath(agent, '/ops')).toBe(false);
    expect(canAccessPath(agent, '/')).toBe(false);
    expect(canAccessPath(customer, '/')).toBe(true);
    expect(canAccessPath(customer, '/crm')).toBe(false);
    expect(canAccessPath(customer, '/knowledge/ver_1#chk')).toBe(true);
    expect(hasPermission(agent, 'crm:reply')).toBe(true);
    expect(hasPermission(agent, 'crm:assign')).toBe(false);
  });

  it('rejects unsafe next values', () => {
    expect(safeNextPath('/crm?x=1')).toBe('/crm?x=1');
    expect(safeNextPath('//evil.example')).toBeNull();
    expect(safeNextPath('https://evil.example')).toBeNull();
    expect(safeNextPath('/login')).toBeNull();
    expect(safeNextPath(null)).toBeNull();
  });
});

describe('SessionStore', () => {
  it('persists the session in the given storage and parses expires_at with microseconds', () => {
    const storage = window.sessionStorage;
    const store = new SessionStore({ storage, createChannel: () => null });
    const res = login();
    store.setFromLogin(res);
    expect(store.getToken()).toBe('tok');
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY) ?? '{}').token).toBe('tok');
    const again = new SessionStore({ storage, createChannel: () => null });
    expect(again.getUser()?.id).toBe('usr_1');
  });

  it('drops an expired stored session at boot with reason "expired"', () => {
    const storage = window.sessionStorage;
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token: 't', expiresAt: Date.now() - 1000, user: login().user }));
    const store = new SessionStore({ storage, createChannel: () => null });
    expect(store.getSnapshot()).toBeNull();
    expect(store.lastSignOutReason).toBe('expired');
  });

  it('signs out once and notifies listeners', () => {
    const store = new SessionStore({ storage: null, createChannel: () => null });
    const onSignOut = vi.fn();
    store.onSignOut(onSignOut);
    store.setFromLogin(login());
    store.signOut('unauthorized');
    store.signOut('unauthorized');
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(store.lastSignOutReason).toBe('unauthorized');
    expect(store.getToken()).toBeNull();
  });

  it('broadcasts sign-out only to tabs holding the same user', () => {
    FakeChannel.all = [];
    const tabA = new SessionStore({ storage: null, createChannel: () => new FakeChannel() });
    const tabB = new SessionStore({ storage: null, createChannel: () => new FakeChannel() });
    const tabC = new SessionStore({ storage: null, createChannel: () => new FakeChannel() });
    tabA.setFromLogin(login('usr_agent'));
    tabB.setFromLogin(login('usr_agent'));
    tabC.setFromLogin(login('usr_customer', 'CUSTOMER'));
    tabA.signOut('manual');
    expect(tabB.getSnapshot()).toBeNull();
    expect(tabB.lastSignOutReason).toBe('other_tab');
    expect(tabC.getUser()?.id).toBe('usr_customer');
  });

  it('a token-level sign-out (expired, 401) only reaches tabs holding the same token', () => {
    FakeChannel.all = [];
    const tabA = new SessionStore({ storage: null, createChannel: () => new FakeChannel() });
    const duplicate = new SessionStore({ storage: null, createChannel: () => new FakeChannel() });
    const separateLogin = new SessionStore({ storage: null, createChannel: () => new FakeChannel() });
    tabA.setFromLogin(login('usr_agent', 'CUSTOMER_SERVICE_AGENT', 3_600_000, 'token-a'));
    duplicate.setFromLogin(login('usr_agent', 'CUSTOMER_SERVICE_AGENT', 3_600_000, 'token-a'));
    separateLogin.setFromLogin(login('usr_agent', 'CUSTOMER_SERVICE_AGENT', 3_600_000, 'token-b'));
    tabA.signOut('unauthorized');
    expect(duplicate.getSnapshot()).toBeNull();
    expect(separateLogin.getToken()).toBe('token-b');
    // A user-level reason still signs out every tab of that user.
    separateLogin.signOut('role_changed');
    expect(tabA.getSnapshot()).toBeNull();
  });

  it('never posts the token itself on the channel', () => {
    FakeChannel.all = [];
    const posted: unknown[] = [];
    const tab = new SessionStore({
      storage: null,
      createChannel: () => ({ postMessage: (m: unknown) => posted.push(m), close: () => undefined, onmessage: null }),
    });
    tab.setFromLogin(login('usr_1', 'VIEWER', 3_600_000, 'secret-token'));
    tab.signOut('expired');
    expect(JSON.stringify(posted)).not.toContain('secret-token');
    expect(posted[0]).toMatchObject({ type: 'signout', scope: 'token' });
  });

  it('treats a passed expires_at as no token', () => {
    let now = Date.now();
    const store = new SessionStore({ storage: null, createChannel: () => null, now: () => now });
    store.setFromLogin(login('usr_1', 'VIEWER', 10_000));
    expect(store.getToken()).toBe('tok');
    now += 20_000;
    expect(store.getToken()).toBeNull();
  });
});
