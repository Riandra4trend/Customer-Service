/**
 * Unsent replies per conversation, kept in memory for the tab: switching conversations in the workspace
 * never loses what the agent was typing (or the AI-assist origin of that text).
 */
interface Draft {
  text: string;
  assistOrigin: string | null;
}

const drafts = new Map<string, Draft>();

export function readDraft(conversationId: string): Draft {
  return drafts.get(conversationId) ?? { text: '', assistOrigin: null };
}

export function writeDraft(conversationId: string, draft: Draft): void {
  if (!draft.text && draft.assistOrigin === null) drafts.delete(conversationId);
  else drafts.set(conversationId, draft);
}
