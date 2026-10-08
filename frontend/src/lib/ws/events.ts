/**
 * Typed WebSocket frames for both gateways (contract/auth.md 2 + 5.8, chat.md 2.6, crm.md 2 "Staff WebSocket").
 * Server events carry the same payloads as the REST event log (`ConversationEvent` in lib/api/types).
 */
import type {
  CaseQueue,
  CaseStatus,
  ChatActionInput,
  ChatMessage,
  ConversationEvent,
  ConversationHandler,
  ConversationSnapshot,
  ConversationStatus,
  Intent,
  ISODateTime,
  MessageState,
  Priority,
  ResolutionCode,
  StaffRole,
} from '../api/types';

/** Close codes used by the server (ws.py). */
export const WS_CLOSE = {
  /** Bad/expired token or 10 s auth timeout. Do not blind-retry: check /me, retry once, then sign out. */
  AUTH_FAILED: 4401,
  /** Wrong account kind for this gateway. Never retry (routing bug). */
  WRONG_ACCOUNT: 4403,
  /** No client frame for ~75 s. Reconnect. */
  IDLE: 4408,
} as const;

// ---------------------------------------------------------------------------------------------
// Control frames common to both gateways
// ---------------------------------------------------------------------------------------------
export interface WsAuthFrame {
  type: 'auth';
  token: string;
}
export interface WsPingFrame {
  type: 'ping';
  ts?: number;
}
export interface WsPongFrame {
  type: 'pong';
  ts?: number;
}
export interface WsAuthError {
  type: 'auth.error';
  message: string; // "Authentication failed" | "Customer account required" | "Staff account required"
}
export type WsErrorCode =
  | 'bad_frame'
  | 'frame_too_large'
  | 'rate_limited'
  | 'not_joined'
  | 'unknown_type'
  | 'forbidden'
  | 'not_found'
  | 'invalid_action'
  | 'empty_message'
  | 'message_too_long'
  | 'invalid_client_message_id'
  | 'invalid_attachment'
  | 'bad_request'
  | (string & {});
export interface WsErrorFrame {
  type: 'error';
  code: WsErrorCode;
  message: string;
  /** Customer socket: the frame's client_message_id for coded errors, null for frame-level errors. Staff: null. */
  ref: string | null;
}

// ---------------------------------------------------------------------------------------------
// Customer gateway /ws/customer-service
// ---------------------------------------------------------------------------------------------
export type CustomerClientFrame =
  | WsAuthFrame
  | { type: 'ping' }
  | { type: 'pong' }
  /** Omit conversation_id to open-or-create; pass an integer last_seq to resume (replays events > last_seq). */
  | { type: 'conversation.join'; conversation_id?: string; last_seq?: number }
  | { type: 'resync'; last_seq?: number }
  | {
      type: 'message.send';
      client_message_id: string;
      conversation_id?: string;
      content?: string;
      action?: ChatActionInput | null;
      attachment_ids?: string[];
    }
  | { type: 'handoff.request'; client_message_id: string; conversation_id?: string; content?: string }
  /** Only after conversation.join (else error unknown_type). Throttle to one per 3 s. */
  | { type: 'typing' };

export interface CustomerAuthOk {
  type: 'auth.ok';
  user: { id: string; name: string; customer_id: string | null };
}

export type CustomerServerFrame =
  | CustomerAuthOk
  | WsAuthError
  | { type: 'ping'; ts: number }
  | { type: 'pong'; ts: number }
  | { type: 'conversation.joined'; conversation: ConversationSnapshot; resumed: false; messages: ChatMessage[] }
  | { type: 'conversation.joined'; conversation: ConversationSnapshot; resumed: true }
  | {
      type: 'message.ack';
      client_message_id: string | null;
      message_id: string;
      seq: number; // never advance lastSeq from an ack
      duplicate: boolean;
      state: MessageState;
    }
  | WsErrorFrame
  | ConversationEvent;

// ---------------------------------------------------------------------------------------------
// Staff gateway /ws/staff
// ---------------------------------------------------------------------------------------------
export type StaffTopic = 'crm' | 'cms' | 'ops' | `conversation:${string}`;

export type StaffClientFrame =
  | WsAuthFrame
  | { type: 'ping' }
  | { type: 'pong' }
  | { type: 'subscribe'; topic: StaffTopic }
  | { type: 'unsubscribe'; topic: StaffTopic }
  /** crm:read only; last_seq MUST be an integer (anything else kills the socket). */
  | { type: 'resync'; conversation_id: string; last_seq: number }
  /** crm:reply only. Throttle to one per 2-3 s. */
  | { type: 'typing'; conversation_id: string };

export interface StaffAuthOk {
  type: 'auth.ok';
  user: { id: string; name: string; role: StaffRole };
}

/** Topic "crm": invalidation signals (no seq, no ts). */
export type CrmTopicEvent =
  | {
      type: 'conversation.message';
      conversation_id: string;
      status: ConversationStatus;
      role: 'customer' | 'agent' | 'ai';
      preview: string;
      handler: ConversationHandler;
      intent?: Intent;
    }
  | {
      type: 'conversation.updated';
      conversation_id: string;
      status: ConversationStatus;
      handler: ConversationHandler;
      assigned_agent_id: string | null;
    }
  | {
      type: 'conversation.escalated';
      conversation_id: string | null;
      case_id: string;
      priority: Priority;
      queue: CaseQueue;
      reason: string;
      created: boolean;
      case_reference?: string;
    }
  | {
      type: 'case.updated';
      case_id: string;
      conversation_id: string | null;
      status: CaseStatus;
      assigned_agent_id?: string;
      /** e.g. CUSTOMER_RETURNED_TO_AI when the customer cancelled the handoff. */
      resolution_code?: ResolutionCode | (string & {}) | null;
      /** Sent once, on the first agent reply of a case. */
      first_response_at?: ISODateTime;
    }
  /** The customer rated a resolved conversation (`updated` = it replaced an earlier rating). */
  | { type: 'conversation.csat'; conversation_id: string; score: number; updated: boolean };

/** Topic "cms": not persisted, no seq; refetch REST state on reconnect (cms.md 4.10). */
export type CmsTopicEvent =
  | { type: 'document.created' | 'version.created'; document_id: string; version_id: string }
  | { type: 'version.updated'; document_id: string; version_id: string; lifecycle_status?: string }
  | { type: 'version.published'; document_id: string; version_id: string; lifecycle_status: string }
  | { type: 'version.unpublished'; document_id: string; version_id: string; restored_version_id: string | null }
  | { type: 'document.archived' | 'document.updated'; document_id: string; version_id: null }
  | { type: 'job.created'; document_id: string; version_id: string; job_id: string }
  | { type: 'version.deleted'; document_id: string; version_id: string }
  | {
      type: 'ingestion.progress';
      job_id: string;
      document_id: string;
      version_id: string;
      step: string;
      step_status: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
      detail: string | null;
      progress: number | null;
      processing_status: string | null;
      stages: unknown[];
    }
  | {
      type: 'ingestion.completed';
      job_id: string;
      document_id: string;
      version_id: string;
      chunks: number;
      warnings: unknown[];
    }
  | { type: 'ingestion.failed'; job_id: string; document_id: string; version_id: string; error: string; stages: unknown[] };

export type StaffConversationFrame = ConversationEvent & { topic: `conversation:${string}` };
export type StaffCrmFrame = CrmTopicEvent & { topic: 'crm' };
export type StaffCmsFrame = CmsTopicEvent & { topic: 'cms' };

export type StaffServerFrame =
  | StaffAuthOk
  | WsAuthError
  | { type: 'ping'; ts: number }
  | { type: 'pong'; ts: number }
  | { type: 'subscribed'; topic: string }
  | { type: 'unsubscribed'; topic: string }
  | WsErrorFrame
  | StaffConversationFrame
  | StaffCrmFrame
  | StaffCmsFrame;

/** Narrowing helpers for staff frames. */
export function isConversationFrame(frame: StaffServerFrame): frame is StaffConversationFrame {
  return 'topic' in frame && typeof frame.topic === 'string' && frame.topic.startsWith('conversation:');
}
export function isCrmFrame(frame: StaffServerFrame): frame is StaffCrmFrame {
  return 'topic' in frame && frame.topic === 'crm';
}
export function isCmsFrame(frame: StaffServerFrame): frame is StaffCmsFrame {
  return 'topic' in frame && frame.topic === 'cms';
}

export function conversationTopic(conversationId: string): `conversation:${string}` {
  return `conversation:${conversationId}`;
}
