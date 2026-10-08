/**
 * Shared transcript rendering for the customer chat and the CRM (contract/chat.md 2, 4.6-4.15).
 * Data in, callbacks out: no fetching here except authenticated photo blobs.
 */
export { Transcript, type TranscriptProps, type TranscriptHandle } from './Transcript';
export {
  MessageBubble,
  shouldHideMessage,
  hiddenMessageIds,
  orphanedPlaceholderIds,
  type MessageBubbleProps,
  type TranscriptMessage,
  type LocalDeliveryStatus,
} from './MessageBubble';
export { MessageCards, OrderCard, RefundCard, VoucherCard } from './MessageCards';
export { Citations, type CitationsProps } from './Citations';
export { SuggestedActions, type SuggestedActionsProps, type ActivationOrigin } from './SuggestedActions';
export { closePartialMarkdown, hidePendingCitationMarkers, streamingMarkdown } from './streamingMarkdown';
export { buildClaimSummary, parseClaimSummary, type ClaimSummary, type ClaimSummaryLine } from './claimSummary';
export {
  TypingIndicator,
  HandoffBanner,
  ConnectionBanner,
  useOnlineStatus,
  type TypingIndicatorProps,
  type HandoffBannerProps,
  type ConnectionBannerProps,
} from './Indicators';
export { MessageAttachments, attachmentPath, type MessageAttachmentsProps } from './Attachments';
export { conversationMessages } from './i18n';
export { SafeMarkdown, knowledgeSourcePath, linkCitationMarkers, type SafeMarkdownProps } from '../markdown/SafeMarkdown';
