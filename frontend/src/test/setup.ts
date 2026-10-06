import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { sessionStore } from '../lib/auth/session';
import { toast } from '../lib/toast';

beforeEach(() => {
  // No real network in unit tests: anything not stubbed by the test answers 404 {detail}.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404, headers: { 'content-type': 'application/json' } })),
  );
});

afterEach(() => {
  cleanup();
  sessionStore.signOut('manual', { broadcast: false });
  sessionStore.clearSignOutReason();
  toast.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  try {
    window.sessionStorage.clear();
    window.localStorage.clear();
  } catch {
    // storage can be unavailable; tests that need it set it up themselves
  }
  document.documentElement.style.overflow = '';
});

// jsdom lacks these browser APIs; components feature-detect them, but stubs keep tests close to the browser.
if (!window.matchMedia) {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  });
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => undefined;
}
if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => undefined;
}
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}
if (!URL.createObjectURL) {
  URL.createObjectURL = () => 'blob:mock';
  URL.revokeObjectURL = () => undefined;
}
