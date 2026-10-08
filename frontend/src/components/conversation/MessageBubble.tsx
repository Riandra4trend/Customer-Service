import { memo, type ReactNode } from 'react';
import type { ChatMessage, Citation, QueueCard } from '../../lib/api/types';
import { formatDateTime } from '../../lib/format';
import { useLang, useT, type Lang } from '../../lib/i18n';
import { Avatar, Badge, Icon, Timestamp } from '../../ui';
import { SafeMarkdown } from '../markdown/SafeMarkdown';
import { MessageAttachments } from './Attachments';
import { parseClaimSummary, type ClaimSummary } from './claimSummary';
import { Citations } from './Citations';
import styles from './Conversation.module.css';
import { conversationMessages } from './i18n';
import { TypingIndicator } from './Indicators';
import { MessageCards } from './MessageCards';
import { streamingMarkdown } from './streamingMarkdown';

/** Local delivery status of an optimistic customer message kept in the chat outbox. */
export type LocalDeliveryStatus = 'sending' | 'failed';

/** A server message, optionally decorated with the outbox status of a not-yet-acknowledged send. */
export type TranscriptMessage = ChatMessage & { localStatus?: LocalDeliveryStatus };

/**
 * Per-message hiding rule (contract/chat.md 4.8): the "…" placeholder a restart marks FAILED, and an AI message
 * that ended empty (no text, no cards). A GENERATING message is never hidden by this rule alone; use
 * `hiddenMessageIds` for the orphaned-placeholder rule, which needs the whole list.
 */
export function shouldHideMessage(message: ChatMessage, streamingText?: string): boolean {
  if (message.role !== 'ai') return false;
  if (message.state === 'FAILED' && message.content.trim() === '…') return true;
  if (message.state === 'GENERATING') return false;
  return !message.content.trim() && message.cards.length === 0 && !streamingText;
}

/**
 * AI placeholders a crashed turn left behind (empty and GENERATING forever, no closing event): hidden once the
 * customer message they answer (`reply_to_id`) is FAILED (chat.md Q8), or once a later AI/agent/system message
 * exists (crm.md "Realtime": the crash posts a new apology message). Depends on the list only, not on deltas.
 */
export function orphanedPlaceholderIds(messages: readonly ChatMessage[]): Set<string> {
  const failed = new Set<string>();
  for (const m of messages) if (m.role === 'customer' && m.state === 'FAILED') failed.add(m.id);
  const orphans = new Set<string>();
  let laterReply = false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'ai' && m.state === 'GENERATING' && !m.content.trim() && m.cards.length === 0) {
      if (laterReply || (m.reply_to_id !== null && failed.has(m.reply_to_id))) orphans.add(m.id);
    }
    if (m.role !== 'customer') laterReply = true;
  }
  return orphans;
}

/**
 * Every message id the transcript hides: `shouldHideMessage` plus orphaned placeholders that have no streamed
 * text. Chat and CRM use the same rule through <Transcript>; call this when you need it elsewhere (e.g. to
 * decide whether the AI is still typing).
 */
export function hiddenMessageIds(messages: readonly ChatMessage[], streaming?: Readonly<Record<string, string>>): Set<string> {
  const hidden = orphanedPlaceholderIds(messages);
  for (const id of hidden) if (streaming?.[id]) hidden.delete(id);
  for (const m of messages) if (shouldHideMessage(m, streaming?.[m.id])) hidden.add(m.id);
  return hidden;
}

export interface MessageBubbleProps {
  message: TranscriptMessage;
  viewer: 'customer' | 'staff';
  /** Accumulated `message.delta` text while the AI message is GENERATING. */
  streamingText?: string;
  /** Progress label for the typing state ("Mengecek status pesanan"). */
  progressLabel?: string;
  /** Hide avatar + author line (consecutive messages from the same author). */
  grouped?: boolean;
  onCitationOpen?: (citation: Citation) => void;
  /** Customer viewer: photos load via the authenticated endpoint. Staff: metadata only. */
  canLoadAttachments?: boolean;
  /** "Send again" on a failed customer message (resend with a NEW client_message_id). */
  onRetry?: (message: TranscriptMessage) => void;
  /** Extra content under the bubble (suggested actions, feedback). */
  footer?: ReactNode;
  /**
   * Language of the message content (`conversation.language`). Set as `lang` on the content when it differs
   * from the UI language, so screen readers use the right voice.
   */
  contentLang?: Lang;
}

function deliveryLabel(message: TranscriptMessage): 'sending' | 'failed' | 'delivered' | 'sent' {
  if (message.localStatus === 'sending') return 'sending';
  if (message.localStatus === 'failed' || message.state === 'FAILED') return 'failed';
  if (message.state === 'DELIVERED' || message.state === 'ESCALATED') return 'delivered';
  return 'sent';
}

/**
 * One message: customer (right, green), AI / agent (left, author + avatar), system (centered note). Memoized:
 * while an AI reply streams only the streaming bubble re-renders (pass stable callbacks).
 */
export const MessageBubble = memo(function MessageBubble({
  message,
  viewer,
  streamingText,
  progressLabel,
  grouped,
  onCitationOpen,
  canLoadAttachments,
  onRetry,
  footer,
  contentLang,
}: MessageBubbleProps) {
  const t = useT(conversationMessages);
  const { lang } = useLang();
  const langAttr = contentLang && contentLang !== lang ? contentLang : undefined;

  if (message.role === 'system') {
    const queue = message.cards.find((c): c is QueueCard => c.kind === 'queue');
    return (
      <div className={[styles.row, styles.rowSystem].join(' ')}>
        {queue ? (
          <QueueNote card={queue} text={message.content} langAttr={langAttr} />
        ) : (
          <p className={styles.system} title={formatDateTime(message.created_at, lang)} lang={langAttr}>
            {message.content}
          </p>
        )}
      </div>
    );
  }

  const isCustomer = message.role === 'customer';
  const isAi = message.role === 'ai';
  const generating = isAi && message.state === 'GENERATING';
  const photoOnly = isCustomer && message.attachments.length > 0 && message.content.trim() === '[photo]';
  // A complaint sent from the order page (structured `claim` action): a compact card instead of the text.
  const claim = isCustomer ? parseClaimSummary(message.content) : null;
  const delivery = isCustomer ? deliveryLabel(message) : null;
  const authorName =
    message.role === 'ai'
      ? t('author.ai')
      : message.role === 'agent'
        ? (message.author_name ?? t('author.agentBadge'))
        : viewer === 'staff'
          ? (message.author_name ?? t('author.customer'))
          : null;

  let body: ReactNode;
  if (generating) {
    // Same renderer as the finished reply (half-written markdown closed first), so completing does not reflow.
    const raw = streamingText ?? message.content;
    const text = raw ? streamingMarkdown(raw, new Set(message.citations.map((c) => c.ref))) : '';
    body = text ? (
      <SafeMarkdown citations={message.citations} onCitationOpen={onCitationOpen} lang={langAttr} className={styles.streamingMarkdown}>
        {text}
      </SafeMarkdown>
    ) : (
      <TypingIndicator label={progressLabel} />
    );
  } else if (isAi) {
    body = message.content ? (
      <SafeMarkdown citations={message.citations} onCitationOpen={onCitationOpen} lang={langAttr}>
        {message.content}
      </SafeMarkdown>
    ) : null;
  } else {
    body = photoOnly ? null : (
      <p className={styles.streamingText} lang={langAttr}>
        {message.content}
      </p>
    );
  }

  const hasBubbleContent = body !== null || message.attachments.length > 0;

  return (
    <div className={[styles.row, isCustomer ? styles.rowCustomer : ''].join(' ')}>
      {!isCustomer ? (
        <span className={styles.avatarSlot}>
          {grouped ? null : isAi ? <Avatar name="AI" variant="ai" size="sm" /> : <Avatar name={authorName ?? '?'} size="sm" />}
        </span>
      ) : null}
      <div className={styles.column}>
        {!grouped && authorName ? (
          <div className={styles.author}>
            <span className={styles.authorName}>{authorName}</span>
            {message.role === 'agent' ? <Badge tone="brand">{t('author.agentBadge')}</Badge> : null}
          </div>
        ) : null}
        {claim ? (
          <ClaimSummaryCard claim={claim} langAttr={langAttr} failed={delivery === 'failed'}>
            <MessageAttachments attachments={message.attachments} canLoad={!!canLoadAttachments} />
          </ClaimSummaryCard>
        ) : hasBubbleContent ? (
          <div
            className={[
              styles.bubble,
              isCustomer ? styles.bubbleCustomer : isAi ? styles.bubbleAi : styles.bubbleAgent,
              delivery === 'failed' ? styles.bubbleFailed : '',
            ].join(' ')}
            aria-busy={generating || undefined}
          >
            <MessageAttachments attachments={message.attachments} canLoad={!!canLoadAttachments} />
            {body}
          </div>
        ) : null}
        {isAi && !generating && message.cards.length > 0 ? <MessageCards cards={message.cards} /> : null}
        {isAi && !generating && message.citations.length > 0 ? (
          <Citations citations={message.citations} onOpen={onCitationOpen} />
        ) : null}
        <div className={[styles.meta, delivery === 'failed' ? styles.metaFailed : ''].join(' ')}>
          {!generating ? <Timestamp value={message.created_at} mode="time" /> : null}
          {delivery && viewer === 'customer' ? (
            <>
              {delivery === 'failed' ? <Icon name="warning" size={14} /> : null}
              <span>
                {delivery === 'sending'
                  ? t('state.sending')
                  : delivery === 'failed'
                    ? t('state.failed')
                    : delivery === 'delivered'
                      ? t('state.delivered')
                      : t('state.sent')}
              </span>
              {delivery === 'failed' && onRetry ? (
                <button type="button" className={styles.retry} onClick={() => onRetry(message)}>
                  <Icon name="refresh" size={14} />
                  {t('action.retrySend')}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </div>
    </div>
  );
});

/** The customer's complaint from the wizard (see ./claimSummary): order, reason, claimed lines, note, photos. */
function ClaimSummaryCard({ claim, langAttr, failed, children }: { claim: ClaimSummary; langAttr?: string; failed?: boolean; children?: ReactNode }) {
  const t = useT(conversationMessages);
  return (
    <article className={[styles.claimCard, failed ? styles.bubbleFailed : ''].join(' ')} aria-label={t('claim.label', { id: claim.orderId, reason: claim.reason })} lang={langAttr}>
      <div className={styles.claimHead}>
        <span className={styles.claimIcon}>
          <Icon name="receipt" size={16} />
        </span>
        <span className={styles.claimTitle}>{t('claim.title', { id: claim.orderId })}</span>
        <span className={styles.claimReason}>{claim.reason}</span>
      </div>
      {claim.lines.length > 0 ? (
        <ul className={styles.claimLines} aria-label={t('claim.items')}>
          {claim.lines.map((line, i) => (
            <li key={`${line.name}-${i}`}>
              <span>{line.name}</span>
              <span className={styles.claimQty}>×{line.quantity}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.claimWhole}>{t('claim.wholeOrder')}</p>
      )}
      {claim.note ? (
        <p className={styles.claimNote}>
          <span className={styles.claimNoteLabel}>{t('claim.note')}:</span> {claim.note}
        </p>
      ) : null}
      {children}
    </article>
  );
}

/** The waiting acknowledgement (system message + `queue` card): the text plus queue position, wait and CS hours. */
function QueueNote({ card, text, langAttr }: { card: QueueCard; text: string; langAttr?: string }) {
  const t = useT(conversationMessages);
  return (
    <div className={styles.queueNote} role="note" aria-label={t('queue.label')}>
      <span className={styles.queueIcon}>
        <Icon name="headset" size={18} />
      </span>
      <div className={styles.queueText}>
        <p lang={langAttr}>{text}</p>
        <p className={styles.queueChips}>
          {typeof card.queue_position === 'number' ? <span>{t('queue.position', { position: card.queue_position })}</span> : null}
          {typeof card.eta_minutes === 'number' && card.cs_hours_open !== false ? <span>{t('queue.eta', { minutes: card.eta_minutes })}</span> : null}
          {card.cs_hours ? <span>{t('queue.hours', { hours: card.cs_hours })}</span> : null}
          {card.case_reference ? <span className="mono">{t('queue.case', { reference: card.case_reference })}</span> : null}
        </p>
      </div>
    </div>
  );
}
