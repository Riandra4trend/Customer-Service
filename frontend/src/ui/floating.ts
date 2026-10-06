import { useLayoutEffect, type RefObject } from 'react';

/**
 * Positioning for floating UI (Tooltip, Menu). The floating element is shown in the top layer with the popover
 * API when the browser has it (so no `overflow` ancestor, stacking context or modal backdrop can hide it) and is
 * placed with `position: fixed` from the anchor's viewport rect. It flips to the other side when the preferred
 * one has no room and is clamped inside the viewport. Scrolling or resizing repositions it.
 */

export type FloatingSide = 'top' | 'bottom' | 'left' | 'right';
export type FloatingAlign = 'start' | 'center' | 'end';

export interface FloatingOptions {
  side: FloatingSide;
  align?: FloatingAlign;
  /** Gap between anchor and floating element (px). */
  offset?: number;
  /** Minimum distance from the viewport edges (px). */
  margin?: number;
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const OPPOSITE: Record<FloatingSide, FloatingSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Pure placement math (exported for tests). */
export function computeFloatingPosition(
  anchor: Box,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  { side, align = 'center', offset = 6, margin = 8 }: FloatingOptions,
): { top: number; left: number; side: FloatingSide } {
  const room: Record<FloatingSide, number> = {
    top: anchor.top - offset - margin,
    bottom: viewport.height - (anchor.top + anchor.height) - offset - margin,
    left: anchor.left - offset - margin,
    right: viewport.width - (anchor.left + anchor.width) - offset - margin,
  };
  const need = side === 'top' || side === 'bottom' ? size.height : size.width;
  let chosen = side;
  if (room[side] < need && room[OPPOSITE[side]] > room[side]) chosen = OPPOSITE[side];

  let top: number;
  let left: number;
  if (chosen === 'top' || chosen === 'bottom') {
    top = chosen === 'top' ? anchor.top - offset - size.height : anchor.top + anchor.height + offset;
    left =
      align === 'start'
        ? anchor.left
        : align === 'end'
          ? anchor.left + anchor.width - size.width
          : anchor.left + anchor.width / 2 - size.width / 2;
  } else {
    left = chosen === 'left' ? anchor.left - offset - size.width : anchor.left + anchor.width + offset;
    top =
      align === 'start'
        ? anchor.top
        : align === 'end'
          ? anchor.top + anchor.height - size.height
          : anchor.top + anchor.height / 2 - size.height / 2;
  }
  return {
    top: Math.round(clamp(top, margin, viewport.height - size.height - margin)),
    left: Math.round(clamp(left, margin, viewport.width - size.width - margin)),
    side: chosen,
  };
}

type PopoverElement = HTMLElement & { showPopover?: () => void; hidePopover?: () => void };

/**
 * Whether the browser has the popover API. Render `popover={POPOVER_ATTR}`: environments without the API
 * (jsdom, old browsers) get no attribute, so a UA rule can never hide the element without a way to show it.
 */
export const POPOVER_ATTR: 'manual' | undefined =
  typeof HTMLElement !== 'undefined' && typeof (HTMLElement.prototype as PopoverElement).showPopover === 'function' ? 'manual' : undefined;

function showInTopLayer(el: PopoverElement): void {
  if (typeof el.showPopover !== 'function' || !el.hasAttribute('popover')) return;
  try {
    el.showPopover();
  } catch {
    // already open or not connected: fixed positioning still works
  }
}

function hideFromTopLayer(el: PopoverElement): void {
  if (typeof el.hidePopover !== 'function') return;
  try {
    el.hidePopover();
  } catch {
    // already hidden
  }
}

/**
 * Keeps `floatingRef` (rendered only while `open`, with `popover="manual"`) next to `anchorRef`.
 * Sets `data-side` on the floating element to the side actually used.
 */
export function useFloating(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  floatingRef: RefObject<HTMLElement | null>,
  options: FloatingOptions,
): void {
  const { side, align = 'center', offset = 6, margin = 8 } = options;
  useLayoutEffect(() => {
    const floating = floatingRef.current;
    const anchor = anchorRef.current;
    if (!open || !floating || !anchor) return undefined;
    showInTopLayer(floating);
    let frame = 0;
    const place = () => {
      frame = 0;
      const rect = anchor.getBoundingClientRect();
      const size = floating.getBoundingClientRect();
      const pos = computeFloatingPosition(
        { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        { width: size.width, height: size.height },
        { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight },
        { side, align, offset, margin },
      );
      floating.style.top = `${pos.top}px`;
      floating.style.left = `${pos.left}px`;
      floating.dataset.side = pos.side;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(place);
    };
    place();
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      hideFromTopLayer(floating);
    };
  }, [open, anchorRef, floatingRef, side, align, offset, margin]);
}
