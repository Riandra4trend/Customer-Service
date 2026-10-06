import { useCallback, useSyncExternalStore } from 'react';

/** `matchMedia(query).matches`, kept in sync (false where matchMedia is missing). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
      const mql = window.matchMedia(query);
      mql.addEventListener?.('change', listener);
      return () => mql.removeEventListener?.('change', listener);
    },
    [query],
  );
  const read = useCallback(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false), [query]);
  return useSyncExternalStore(subscribe, read, () => false);
}
