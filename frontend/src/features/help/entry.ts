/**
 * How other pages open the help chat (/help):
 * - `?order=<id>`: a NEW conversation about that order (the chat shows the order and questions about it);
 * - `?conversation=<id>`: that conversation (claims, order cases, the complaint wizard);
 * - router state `{ topic: 'cancel' }` (with ?order) asks the AI to cancel at once, `{ ask: text }` sends a
 *   question. State, unlike the query string, cannot be set by a link from elsewhere, so nothing is sent on the
 *   customer's behalf by opening a URL.
 */
export interface HelpEntryState {
  topic?: 'cancel' | 'status';
  ask?: string;
}

export function helpPath(orderId?: string | null): string {
  return orderId ? `/help?${new URLSearchParams({ order: orderId }).toString()}` : '/help';
}

export function helpConversationPath(conversationId: string): string {
  return `/help?${new URLSearchParams({ conversation: conversationId }).toString()}`;
}

export function readHelpEntryState(state: unknown): HelpEntryState {
  if (!state || typeof state !== 'object') return {};
  const s = state as Record<string, unknown>;
  const topic = s.topic === 'cancel' || s.topic === 'status' ? s.topic : undefined;
  const ask = typeof s.ask === 'string' && s.ask.trim() ? s.ask.trim().slice(0, 500) : undefined;
  return { topic, ask };
}
