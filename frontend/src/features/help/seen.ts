/**
 * "Read up to" marks of the customer's help conversations: the chat records the newest message time it has
 * shown, so the Bantuan badge counts only agent replies the customer has not seen yet. localStorage per
 * customer (guarded); a small emitter updates the badge at once in this tab.
 */
const PREFIX = 'cs.help.seen:';
const MAX_ENTRIES = 50;

type SeenMap = Record<string, string>;

const listeners = new Set<() => void>();
let version = 0;

function key(customerId: string): string {
  return `${PREFIX}${customerId}`;
}

export function readSeen(customerId: string): SeenMap {
  try {
    const raw = window.localStorage.getItem(key(customerId));
    const data = raw ? (JSON.parse(raw) as unknown) : null;
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as SeenMap) : {};
  } catch {
    return {};
  }
}

/** Remembers that `conversationId` was shown up to `at` (ISO time). Never moves backwards. */
export function markConversationSeen(customerId: string, conversationId: string, at: string): void {
  const seen = readSeen(customerId);
  const previous = seen[conversationId];
  if (previous && Date.parse(previous) >= Date.parse(at)) return;
  seen[conversationId] = at;
  const trimmed = Object.entries(seen)
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, MAX_ENTRIES);
  try {
    window.localStorage.setItem(key(customerId), JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // storage blocked: the badge may count a reply twice, nothing else breaks
  }
  version += 1;
  for (const l of [...listeners]) l();
}

export function subscribeSeen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever a mark is written in this tab (useSyncExternalStore snapshot). */
export function seenVersion(): number {
  return version;
}
