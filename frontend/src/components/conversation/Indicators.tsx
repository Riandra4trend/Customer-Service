import { useSyncExternalStore, type ReactNode } from 'react';
import type { ConversationStatus } from '../../lib/api/types';
import { useT } from '../../lib/i18n';
import type { SocketState } from '../../lib/ws/RealtimeSocket';
import { Button, Icon, type IconName } from '../../ui';
import styles from './Conversation.module.css';
import { conversationMessages } from './i18n';

export interface TypingIndicatorProps {
  /** Who is typing: 'ai' (default) or an agent name. */
  who?: 'ai' | { agentName: string };
  /** Progress label, e.g. the localized `tool.started.display` ("Mengecek status pesanan"). */
  label?: string;
}

/** Animated dots + text (static dots when the user prefers reduced motion). Announce via the Transcript. */
export function TypingIndicator({ who = 'ai', label }: TypingIndicatorProps) {
  const t = useT(conversationMessages);
  const text = label ?? (who === 'ai' ? t('typing.ai') : t('typing.agent', { name: who.agentName }));
  return (
    <span className={styles.typing}>
      <span className={styles.dots} aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span>{text}</span>
    </span>
  );
}

type BannerTone = 'attention' | 'brand' | 'success' | 'neutral';
const toneClass: Record<BannerTone, string> = {
  attention: styles.bannerAttention ?? '',
  brand: styles.bannerBrand ?? '',
  success: styles.bannerSuccess ?? '',
  neutral: styles.bannerNeutral ?? '',
};

function Banner({ tone, icon, children, action, live }: { tone: BannerTone; icon: IconName; children: ReactNode; action?: ReactNode; live?: boolean }) {
  return (
    <div className={[styles.banner, toneClass[tone]].join(' ')} role={live ? 'status' : undefined}>
      <span className={styles.bannerIcon}>
        <Icon name={icon} size={18} />
      </span>
      <div className={styles.bannerText}>{children}</div>
      {action ? <div className={styles.bannerAction}>{action}</div> : null}
    </div>
  );
}

export interface HandoffBannerProps {
  status: ConversationStatus;
  /** ConversationSnapshot.case_reference or the handoff event's case_reference. */
  caseReference?: string | null;
  /** From conversation.status/handoff events or the latest agent message's author_name. */
  agentName?: string | null;
  viewer: 'customer' | 'staff';
  /** Customer "Start a new conversation" (POST /api/chat/session {new:true}); shown when resolved. */
  onStartNew?: () => void;
}

/** Waiting for an agent / agent joined / resolved, from the conversation status. Nothing while AI_ACTIVE. */
export function HandoffBanner({ status, caseReference, agentName, viewer, onStartNew }: HandoffBannerProps) {
  const t = useT(conversationMessages);
  const ref = caseReference ? (
    <span className={styles.bannerRef}>
      {t('banner.referenceLabel')} <span className="mono">{caseReference}</span>
    </span>
  ) : null;

  switch (status) {
    case 'WAITING_FOR_AGENT':
      return (
        <Banner tone="attention" icon="headset" live>
          <span>{viewer === 'customer' ? t('banner.waiting.customer') : t('banner.waiting.staff')}</span>
          {ref}
        </Banner>
      );
    case 'HUMAN_ACTIVE': {
      const text =
        viewer === 'customer'
          ? agentName
            ? t('banner.human.customer', { name: agentName })
            : t('banner.human.customerNoName')
          : agentName
            ? t('banner.human.staff', { name: agentName })
            : t('banner.human.staffNoName');
      return (
        <Banner tone="brand" icon="headset" live>
          <span>{text}</span>
          {ref}
        </Banner>
      );
    }
    case 'RESOLVED':
    case 'CLOSED':
      return (
        <Banner
          tone="success"
          icon="check"
          live
          action={
            viewer === 'customer' && onStartNew ? (
              <Button size="sm" variant="secondary" icon="chat" onClick={onStartNew}>
                {t('banner.startNew')}
              </Button>
            ) : undefined
          }
        >
          <span>{viewer === 'customer' ? t('banner.resolved.customer') : t('banner.resolved.staff')}</span>
        </Banner>
      );
    default:
      return null;
  }
}

function subscribeOnline(callback: () => void) {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

/** Browser online/offline state. */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}

export interface ConnectionBannerProps {
  /** From useCustomerSocket().state / useStaffSocket().state. */
  state: SocketState;
  /** "Reconnect now" (socket.retryNow). */
  onRetry?: () => void;
}

/** Reconnecting / offline / stopped notice. Renders nothing while connecting for the first time or live. */
export function ConnectionBanner({ state, onRetry }: ConnectionBannerProps) {
  const t = useT(conversationMessages);
  const online = useOnlineStatus();
  if (!online) {
    return (
      <Banner tone="neutral" icon="warning" live>
        <span>{t('connection.offline')}</span>
      </Banner>
    );
  }
  if (state === 'reconnecting') {
    return (
      <Banner
        tone="neutral"
        icon="refresh"
        live
        action={
          onRetry ? (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {t('connection.retry')}
            </Button>
          ) : undefined
        }
      >
        <span>{t('connection.reconnecting')}</span>
      </Banner>
    );
  }
  if (state === 'closed') {
    return (
      <Banner
        tone="neutral"
        icon="warning"
        live
        action={
          <Button size="sm" variant="secondary" icon="refresh" onClick={() => window.location.reload()}>
            {t('connection.reload')}
          </Button>
        }
      >
        <span>{t('connection.closed')}</span>
      </Banner>
    );
  }
  return null;
}
