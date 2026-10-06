import { ChatScreen } from './ChatScreen';

/**
 * Customer chat, rendered at "/" inside <CustomerShell> (layout "fill": a full-height flex column; the
 * transcript scrolls itself). The shell owns the page's <h1>; the chat starts at h2.
 */
export function ChatRoute() {
  return <ChatScreen />;
}
