/**
 * The conversation this tab had open, so a reload (or coming back from the knowledge viewer) resumes it.
 * sessionStorage: per tab, like the session itself. Storage can be unavailable: every access is guarded.
 */
const PREFIX = 'cs.chat.conversation:';

export function conversationStorageKey(customerId: string): string {
  return `${PREFIX}${customerId}`;
}

export function readStoredConversation(customerId: string): string | null {
  try {
    const value = window.sessionStorage.getItem(conversationStorageKey(customerId));
    return value && /^cnv_[A-Za-z0-9]+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredConversation(customerId: string, conversationId: string | null): void {
  try {
    if (conversationId) window.sessionStorage.setItem(conversationStorageKey(customerId), conversationId);
    else window.sessionStorage.removeItem(conversationStorageKey(customerId));
  } catch {
    // storage unavailable: the chat opens the latest open conversation next time
  }
}
