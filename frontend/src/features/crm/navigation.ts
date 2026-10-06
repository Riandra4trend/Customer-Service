/**
 * Where the queue was last (view, search, sort), so the workspace's back link and queue pane return to the
 * same list. Per tab, in memory only.
 */
let lastQueueSearch = '';

export function rememberQueueLocation(search: string): void {
  lastQueueSearch = search;
}

/** "/crm" or "/crm?view=waiting&q=..." */
export function queueLocation(): string {
  return lastQueueSearch ? `/crm?${lastQueueSearch}` : '/crm';
}

/** The remembered queue params (for the workspace queue pane). */
export function queueSearchParams(): URLSearchParams {
  return new URLSearchParams(lastQueueSearch);
}
