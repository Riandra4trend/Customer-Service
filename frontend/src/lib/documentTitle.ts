import { useEffect } from 'react';

/** The product name, identical in both languages. */
export const APP_TITLE = 'Customer Service Platform';

interface Entry {
  title: string;
  priority: number;
  order: number;
}

let entries: Entry[] = [];
let counter = 0;

function apply(): void {
  if (typeof document === 'undefined') return;
  let top: Entry | undefined;
  for (const e of entries) {
    if (!top || e.priority > top.priority || (e.priority === top.priority && e.order > top.order)) top = e;
  }
  document.title = top ? `${top.title} - ${APP_TITLE}` : APP_TITLE;
}

/**
 * Sets `document.title` to "<title> - Customer Service Platform" while the component is mounted (WCAG 2.4.2;
 * also tells side-by-side customer and agent tabs apart). The highest `priority` wins, then the latest mounted:
 * shells use 0 for a fallback, pages the default 1. `PageHeader` calls it for you with its title.
 */
export function useDocumentTitle(title: string | null | undefined, priority = 1): void {
  useEffect(() => {
    const text = title?.trim();
    if (!text) return undefined;
    counter += 1;
    const entry: Entry = { title: text, priority, order: counter };
    entries = [...entries, entry];
    apply();
    return () => {
      entries = entries.filter((e) => e !== entry);
      apply();
    };
  }, [title, priority]);
}
