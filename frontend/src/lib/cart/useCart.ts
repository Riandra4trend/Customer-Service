import { useMemo, useSyncExternalStore } from 'react';
import type { Vertical } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import {
  addFoodLine,
  addMarketLine,
  cartCounts,
  cartStorageKey,
  clearFood,
  clearMarket,
  EMPTY_CART,
  parseCart,
  readCart,
  removeLine,
  setLineQuantity,
  setSelected,
  selectOnly,
  updateLine,
  writeCart,
  type AddFoodResult,
  type CartCounts,
  type CartLinePatch,
  type CartState,
  type CartStore,
  type NewCartLine,
} from './cartStore';

interface Store {
  get: () => CartState;
  set: (next: CartState) => void;
  subscribe: (listener: () => void) => () => void;
}

/** One store per customer id, shared by every component (shell badge, cart page, product page). */
const stores = new Map<string, Store>();

function createStore(customerId: string): Store {
  let state = readCart(customerId);
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of [...listeners]) l();
  };
  // Another tab changed the cart: follow it (the `storage` event only fires in the OTHER tabs).
  const onStorage = (event: StorageEvent) => {
    if (event.key !== cartStorageKey(customerId)) return;
    state = parseCart(event.newValue);
    emit();
  };
  return {
    get: () => state,
    set: (next) => {
      if (next === state) return;
      state = next;
      writeCart(customerId, next);
      emit();
    },
    subscribe: (listener) => {
      if (listeners.size === 0 && typeof window !== 'undefined') window.addEventListener('storage', onStorage);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
      };
    },
  };
}

function storeFor(customerId: string): Store {
  let store = stores.get(customerId);
  if (!store) {
    store = createStore(customerId);
    stores.set(customerId, store);
  }
  return store;
}

/** Tests: forget the in-memory stores (localStorage stays). */
export function resetCartStoresForTest(): void {
  stores.clear();
}

const NOOP_STORE: Store = { get: () => EMPTY_CART, set: () => undefined, subscribe: () => () => undefined };

export interface CartApi {
  state: CartState;
  counts: CartCounts;
  /** Adds to the MARKET cart (one group per store). */
  addMarket: (store: CartStore, line: NewCartLine) => void;
  /**
   * Adds to the FOOD cart. Returns `{ ok: false, conflict: 'other_restaurant', current }` when the cart holds
   * another restaurant: confirm with the customer, then call again with `{ replace: true }`.
   */
  addFood: (restaurant: CartStore, line: NewCartLine, options?: { replace?: boolean }) => AddFoodResult;
  setQuantity: (vertical: Vertical, key: string, quantity: number) => void;
  remove: (vertical: Vertical, key: string) => void;
  /** MARKET checkboxes: one line (`key`), one store (`merchantId`) or all. */
  setSelected: (selected: boolean, target?: { key?: string; merchantId?: string }) => void;
  /** After checkout: MARKET (all, or only the ordered `selectedOnly` lines) / FOOD. */
  clear: (vertical: Vertical, options?: { selectedOnly?: boolean }) => void;
  /** Edits a line in place (options / note / quantity / price); merges with an identical line. */
  update: (vertical: Vertical, key: string, patch: CartLinePatch) => void;
  /** MARKET "Beli Sekarang": tick only this line. */
  selectOnly: (key: string) => void;
}

/**
 * The signed-in customer's carts, persisted per customer in localStorage (`cs.cart:<customer_id>`, guarded) and
 * shared live across components and tabs. Staff and signed-out users get an empty, inert cart.
 *
 *   const { counts, addMarket } = useCart();
 *   addMarket({ id: 'MER-01', name: 'Lumo Gadget Official' }, { productId: 'PRD-10102', name: 'Mouse', unitPrice: 119000, quantity: 1 });
 */
export function useCart(): CartApi {
  const { user } = useAuth();
  const customerId = user?.role === 'CUSTOMER' ? (user.customer_id ?? user.id) : null;
  const store = customerId ? storeFor(customerId) : NOOP_STORE;
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  return useMemo<CartApi>(
    () => ({
      state,
      counts: cartCounts(state),
      addMarket: (s, line) => store.set(addMarketLine(store.get(), s, line)),
      addFood: (restaurant, line, options) => {
        const result = addFoodLine(store.get(), restaurant, line, options);
        if (result.ok) store.set(result.state);
        return result;
      },
      setQuantity: (vertical, key, quantity) => store.set(setLineQuantity(store.get(), vertical, key, quantity)),
      remove: (vertical, key) => store.set(removeLine(store.get(), vertical, key)),
      setSelected: (selected, target) => store.set(setSelected(store.get(), selected, target)),
      clear: (vertical, options) => store.set(vertical === 'FOOD' ? clearFood(store.get()) : clearMarket(store.get(), options)),
      update: (vertical, key, patch) => store.set(updateLine(store.get(), vertical, key, patch)),
      selectOnly: (key) => store.set(selectOnly(store.get(), key)),
    }),
    [state, store],
  );
}
