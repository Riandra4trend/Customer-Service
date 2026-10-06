import { useCallback, useState } from 'react';

/**
 * Width of an element in CSS px, kept up to date with a ResizeObserver. Returns a callback ref so it also works
 * for elements that mount later. Charts draw in real pixels (not a scaled viewBox) so text keeps its size.
 */
export function useElementWidth<T extends HTMLElement>(fallback = 640): [(el: T | null) => void, number] {
  const [width, setWidth] = useState(fallback);
  const ref = useCallback(
    (el: T | null) => {
      if (!el) return;
      const measure = () => {
        const w = el.getBoundingClientRect().width;
        if (w > 0) setWidth(Math.round(w));
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    },
    [],
  );
  return [ref, width];
}
