import type { ConversationSnapshot } from '../../lib/api/types';
import { useT } from '../../lib/i18n';
import type { SocketState } from '../../lib/ws';
import { useOnlineStatus } from '../../components/conversation';
import { Avatar, Button, Icon, IconButton, Menu, type MenuEntry } from '../../ui';
import styles from './ChatBar.module.css';
import { chatMessages } from './i18n';
import { useMediaQuery } from './useMediaQuery';

export interface ChatBarProps {
  conversation: ConversationSnapshot | null;
  agentName: string | null;
  aiTyping: boolean;
  agentTyping: string | null;
  socketState: SocketState;
  /** The conversation has messages (a new one is pointless otherwise). */
  hasContent: boolean;
  titleId: string;
  onOrders: () => void;
  onHistory: () => void;
  onNewConversation: () => void;
  onHandoff: () => void;
  handoffPending: boolean;
}

type Tone = 'live' | 'pending' | 'down';

/** CSS Modules export camelCase names only (vite.config.ts), so look classes up through a map, never a template. */
const DOT_CLASS: Record<Tone, string | undefined> = { live: styles.dotLive, pending: styles.dotPending, down: styles.dotDown };

/**
 * Who is answering (the AI, the waiting queue, the agent by first name, or nobody because it is resolved), a live
 * status line (typing, connection, case reference) and the conversation actions.
 */
export function ChatBar({
  conversation,
  agentName,
  aiTyping,
  agentTyping,
  socketState,
  hasContent,
  titleId,
  onOrders,
  onHistory,
  onNewConversation,
  onHandoff,
  handoffPending,
}: ChatBarProps) {
  const t = useT(chatMessages);
  const online = useOnlineStatus();
  const wide = useMediaQuery('(min-width: 720px)');
  const status = conversation?.status ?? 'AI_ACTIVE';
  const ended = status === 'RESOLVED' || status === 'CLOSED';

  let who: string;
  let avatar;
  switch (status) {
    case 'WAITING_FOR_AGENT':
      who = t('who.waiting');
      avatar = (
        <span className={[styles.iconAvatar, styles.iconAvatarWaiting].join(' ')} aria-hidden="true">
          <Icon name="headset" size={18} />
        </span>
      );
      break;
    case 'HUMAN_ACTIVE':
      who = agentName ? t('who.human', { name: agentName }) : t('who.humanNoName');
      avatar = agentName ? (
        <Avatar name={agentName} size="md" />
      ) : (
        <span className={styles.iconAvatar} aria-hidden="true">
          <Icon name="headset" size={18} />
        </span>
      );
      break;
    case 'RESOLVED':
    case 'CLOSED':
      who = t('who.resolved');
      avatar = (
        <span className={[styles.iconAvatar, styles.iconAvatarDone].join(' ')} aria-hidden="true">
          <Icon name="check" size={18} />
        </span>
      );
      break;
    default:
      who = t('who.ai');
      avatar = <Avatar name="AI" variant="ai" size="md" />;
  }

  let line: string;
  let tone: Tone;
  if (!online) {
    line = t('status.offline');
    tone = 'down';
  } else if (agentTyping) {
    line = t('status.agentTyping', { name: agentTyping });
    tone = 'live';
  } else if (aiTyping && status === 'AI_ACTIVE') {
    line = t('status.aiTyping');
    tone = 'live';
  } else if (socketState === 'open') {
    line = t('status.live');
    tone = 'live';
  } else if (socketState === 'reconnecting') {
    line = t('status.reconnecting');
    tone = 'pending';
  } else if (socketState === 'closed') {
    line = t('status.closed');
    tone = 'down';
  } else {
    line = t('status.connecting');
    tone = 'pending';
  }
  const reference = !ended && conversation?.case_reference ? conversation.case_reference : null;
  const canHandoff = status === 'AI_ACTIVE' && !!conversation;
  // Phones: one "more" menu holds what does not fit (chat-ux finding 14: "Percakapan baru" was unreachable).
  const moreItems: MenuEntry[] = [
    ...(hasContent ? [{ id: 'new', label: t('action.newConversation'), icon: 'chat' as const, onSelect: onNewConversation }] : []),
    { id: 'history', label: t('action.history'), icon: 'history', onSelect: onHistory },
    { id: 'orders', label: t('action.orders'), icon: 'bag', onSelect: onOrders },
    { type: 'link', id: 'orders-page', label: t('action.ordersPage'), icon: 'external', to: '/orders' },
  ];

  return (
    <div className={styles.bar}>
      <div className={styles.identity}>
        <span className={styles.avatarSlot}>{avatar}</span>
        <div className={styles.titles}>
          <h2 id={titleId} className={styles.title}>
            {who}
          </h2>
          <p className={styles.line}>
            <span className={[styles.dot, DOT_CLASS[tone]].join(' ')} aria-hidden="true" />
            <span className={styles.lineText}>{line}</span>
            {reference ? (
              <span className={styles.reference}>
                <span aria-hidden="true">·</span> {t('status.reference')} <span className="mono">{reference}</span>
              </span>
            ) : null}
          </p>
        </div>
      </div>
      <div className={styles.actions} role="group" aria-label={t('bar.actions')}>
        {wide ? (
          <>
            <Button variant="ghost" size="sm" icon="bag" onClick={onOrders}>
              {t('action.orders')}
            </Button>
            <Button variant="ghost" size="sm" icon="history" onClick={onHistory} aria-label={t('action.history')}>
              {t('action.historyShort')}
            </Button>
            {hasContent ? (
              <Button variant="ghost" size="sm" icon="chat" onClick={onNewConversation}>
                {t('action.newConversation')}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <IconButton label={t('action.history')} icon="history" onClick={onHistory} tooltipPlacement="bottom" />
            <Menu
              label={t('action.more')}
              items={moreItems}
              trigger={(props) => <IconButton {...props} label={t('action.more')} icon="more" tooltip={false} />}
            />
          </>
        )}
        {canHandoff ? (
          <Button variant="secondary" size="sm" icon="headset" onClick={onHandoff} loading={handoffPending} className={styles.handoff}>
            {wide ? t('action.handoff') : t('action.handoffShort')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
