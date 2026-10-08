/**
 * Where the queue was last (view, refinements, search, sort), so the workspace's back link and queue pane
 * return to the same list. Per tab: kept in memory and in sessionStorage, so a reload of a conversation still
 * knows the filters it came from.
 */
const STORAGE_KEY = 'cs.crm.queueSearch';

let lastQueueSearch: string | null = null;

function readStored(): string {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function rememberQueueLocation(search: string): void {
  lastQueueSearch = search;
  try {
    if (search) window.sessionStorage.setItem(STORAGE_KEY, search);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage unavailable: memory only
  }
}

function currentSearch(): string {
  if (lastQueueSearch === null) lastQueueSearch = readStored();
  return lastQueueSearch;
}

/** "/crm" or "/crm?view=waiting&vertical=FOOD..." */
export function queueLocation(): string {
  const search = currentSearch();
  return search ? `/crm?${search}` : '/crm';
}

/** The remembered queue params (for the workspace queue pane). */
export function queueSearchParams(): URLSearchParams {
  return new URLSearchParams(currentSearch());
}
