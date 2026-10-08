import { useCallback, useState, useSyncExternalStore } from 'react';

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

/**
 * Width of an element (content box, rounded), kept in sync by a ResizeObserver: for layouts that depend on the
 * space a region actually has rather than on the viewport (the workspace middle column next to the panels).
 * Returns a ref callback and the width (null until measured or without ResizeObserver).
 */
export function useElementWidth<T extends HTMLElement>(): [(element: T | null) => (() => void) | undefined, number | null] {
  const [width, setWidth] = useState<number | null>(null);
  const ref = useCallback((element: T | null) => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(Math.round(w));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}
