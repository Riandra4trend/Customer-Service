/**
 * Payloads of the customer chat endpoints that only this feature uses (contract/chat.md 2.3).
 * Shared shapes (ChatMessage, ConversationSnapshot, events...) come from lib/api/types.
 */
import type {
  AttachmentRef,
  ChatActionInput,
  ChatMessage,
  ConversationCsat,
  ConversationListItem,
  ConversationSnapshot,
  FeedbackRating,
  OrderSummary,
  PersistedConversationEvent,
} from '../../lib/api/types';

/** POST /api/chat/session */
export interface SessionResponse {
  conversation: ConversationSnapshot;
  messages: ChatMessage[];
  ws_url?: string;
}

/** GET /api/chat/session/{id} (no ws_url). */
export type SnapshotResponse = SessionResponse;

/** POST /api/chat/message */
export interface SendMessageRequest {
  conversation_id: string;
  client_message_id: string;
  content?: string;
  action?: ChatActionInput | null;
  attachment_ids?: string[];
  wait?: boolean;
}

export interface SendMessageResponse {
  message: ChatMessage;
  duplicate: boolean;
  processing: boolean;
  replies?: ChatMessage[];
  conversation?: ConversationSnapshot;
}

/** GET /api/chat/history */
export interface HistoryResponse {
  conversation_id: string;
  events: PersistedConversationEvent[];
  last_seq: number;
}

/** GET /api/chat/conversations (max 20, newest activity first; only conversations with a customer message). */
export interface ConversationsResponse {
  conversations: ConversationListItem[];
}

/** POST /api/chat/return-to-ai and POST /api/chat/csat. */
export interface ConversationActionResponse {
  conversation: ConversationSnapshot;
  csat?: ConversationCsat;
}

/** GET /api/chat/orders (8 most recent). */
export interface OrdersResponse {
  orders: OrderSummary[];
}

export interface FeedbackRequest {
  message_id: string;
  rating: FeedbackRating;
}

export type { AttachmentRef };

/** Limits from contract/chat.md 4.3. */
export const CHAT_LIMITS = {
  /** Raw characters per message (REST checks the untrimmed string). */
  maxContent: 4000,
  /** Counter appears from here on. */
  warnContent: 3600,
  maxAttachments: 4,
  /** 8 MiB (MAX_ATTACHMENT_MB). */
  maxAttachmentBytes: 8 * 1024 * 1024,
  /** Max items merged into one select_items action. */
  maxItems: 6,
} as const;
