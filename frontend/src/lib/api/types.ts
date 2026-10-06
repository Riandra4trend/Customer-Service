/**
 * Shared API types used by more than one feature, copied from the verified contracts
 * (scratchpad/contract/{auth,chat,crm,cms}.md). Feature-only types stay inside each feature.
 * Field names are exactly as serialized by the backend.
 */

/** ISO-8601 UTC with "+00:00" offset, usually with microseconds. Parse with `parseApiDate` from lib/format. */
export type ISODateTime = string;
/** Integer Indonesian Rupiah (no decimals). */
export type IDR = number;

// ============================================================================================
// Roles and permissions (auth.md section 2/3)
// ============================================================================================
export type Role = 'ADMIN' | 'KNOWLEDGE_MANAGER' | 'SUPERVISOR' | 'CUSTOMER_SERVICE_AGENT' | 'VIEWER' | 'CUSTOMER';
export type StaffRole = Exclude<Role, 'CUSTOMER'>;

export type Permission =
  | 'chat:use'
  | 'knowledge:read'
  | 'knowledge:upload'
  | 'knowledge:edit'
  | 'knowledge:approve'
  | 'knowledge:publish'
  | 'knowledge:archive'
  | 'knowledge:reindex'
  | 'policy_rules:manage'
  | 'crm:read'
  | 'crm:reply'
  | 'crm:takeover'
  | 'crm:assign'
  | 'case:resolve'
  | 'customer:read'
  | 'customer:pii'
  | 'order:read'
  | 'order:cancel'
  | 'refund:create'
  | 'refund:approve'
  | 'compensation:approve'
  | 'claim:decide'
  | 'risk:view'
  | 'audit:read'
  | 'metrics:read'
  | 'users:manage';

// ============================================================================================
// Auth (auth.md section 2)
// ============================================================================================
export interface LoginRequest {
  email: string; // max 255, server trims + lowercases
  password: string; // max 200
}

export interface AuthUser {
  id: string; // "usr_<hex>"
  email: string;
  name: string;
  role: Role;
  customer_id: string | null; // only for CUSTOMER
  permissions: Permission[]; // sorted ascending
}
export type Me = AuthUser;
export type MeResponse = AuthUser;

export interface LoginResponse {
  access_token: string;
  token_type: 'bearer';
  expires_at: ISODateTime;
  user: AuthUser;
}

export interface DemoAccount {
  email: string;
  name: string;
  role: Role;
  note: string | null;
}
export interface DemoAccountsResponse {
  password: string;
  accounts: DemoAccount[];
}

export interface ReadyResponse {
  status: 'ready';
  llm: 'gemini' | 'local';
  embeddings: string;
}

// ============================================================================================
// Errors (auth.md 2 + 4)
// ============================================================================================
export interface ValidationIssue {
  loc: (string | number)[];
  msg: string;
}

export type ApiErrorCode =
  | 'unauthorized'
  | 'invalid_credentials'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'bad_request'
  | 'validation_error'
  | 'rate_limited'
  | 'internal_error'
  | 'file_too_large'
  | 'unsupported_file'
  | 'empty_file'
  | 'invalid_action'
  | 'empty_message'
  | 'message_too_long'
  | 'invalid_client_message_id'
  | 'invalid_attachment'
  | 'assigned_elsewhere'
  | 'closed'
  | 'not_human'
  | 'workflow_forbids'
  | 'not_taken_over'
  | 'duplicate_version'
  | 'invalid_transition'
  | 'not_ready'
  | 'approval_required'
  | 'published'
  | 'immutable'
  | 'job_in_progress'
  | 'not_deletable'
  // client-side codes (never sent by the server)
  | 'network'
  | 'aborted'
  | 'method_not_allowed'
  | 'unknown';

// ============================================================================================
// Conversations and messages (chat.md 2.1/2.2, crm.md 2)
// ============================================================================================
/** CLOSED only comes from sample data; treat it exactly like RESOLVED. */
export type ConversationStatus = 'AI_ACTIVE' | 'WAITING_FOR_AGENT' | 'HUMAN_ACTIVE' | 'RESOLVED' | 'CLOSED';
export const OPEN_CONVERSATION_STATUSES = ['AI_ACTIVE', 'WAITING_FOR_AGENT', 'HUMAN_ACTIVE'] as const;
export type ConversationHandler = 'AI' | 'HUMAN';
export type Language = 'id' | 'en';
export type MessageRole = 'customer' | 'ai' | 'agent' | 'system';
export type MessageState =
  | 'RECEIVED'
  | 'PROCESSING'
  | 'RETRIEVING'
  | 'TOOL_CALLING'
  | 'WAITING_FOR_TOOL'
  | 'GENERATING'
  | 'COMPLETED'
  | 'FAILED'
  | 'ESCALATED'
  | 'DELIVERED';
/** Customer-message states that mean "the AI is still working on it". */
export const IN_FLIGHT_MESSAGE_STATES: readonly MessageState[] = [
  'RECEIVED',
  'PROCESSING',
  'RETRIEVING',
  'TOOL_CALLING',
  'WAITING_FOR_TOOL',
  'GENERATING',
];
export type FeedbackRating = 'up' | 'down';
export type PendingActionType = 'awaiting_order' | 'awaiting_item' | 'awaiting_photo' | 'cancel_order';

export type Intent =
  | 'FAQ'
  | 'ORDER_STATUS'
  | 'ORDER_NOT_RECEIVED'
  | 'WRONG_ITEM'
  | 'MISSING_ITEM'
  | 'DAMAGED_ITEM'
  | 'REFUND_REQUEST'
  | 'REFUND_STATUS'
  | 'DUPLICATE_PAYMENT'
  | 'VOUCHER_ISSUE'
  | 'CANCEL_ORDER'
  | 'COMPLAINT_ESCALATION'
  | 'HUMAN_REQUEST'
  | 'ACCOUNT_SECURITY'
  | 'SAFETY_LEGAL'
  | 'GREETING'
  | 'THANKS'
  | 'OTHER';

export interface PendingAction {
  id: string; // "pa_<hex>", equals action_id on confirm/decline buttons
  type: PendingActionType;
  order_id: string | null;
  expires_at: ISODateTime; // may already be expired: compare with the clock
}

/** serialize_conversation(staff=False) */
export interface Conversation {
  id: string; // "cnv_<hex>"
  customer_id: string;
  status: ConversationStatus;
  handler: ConversationHandler;
  ai_paused: boolean;
  current_order_id: string | null;
  language: Language;
  last_seq: number;
  created_at: ISODateTime;
  last_activity_at: ISODateTime;
  pending_action: PendingAction | null;
}

/** Customer snapshot adds the newest ACTIVE case reference. */
export interface ConversationSnapshot extends Conversation {
  case_reference: string | null;
}

export type DocType = 'POLICY' | 'FAQ' | 'SOP' | 'TNC' | 'GUIDE';
export type KnowledgeLifecycle = 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'PUBLISHED' | 'SUPERSEDED' | 'REJECTED' | 'ARCHIVED';

export interface Citation {
  ref: string; // "S1" matches "[S1]" markers in content
  document_id: string;
  version_id: string; // -> GET /api/knowledge/versions/{version_id}
  chunk_id: string;
  title: string;
  version: string;
  doc_type: DocType;
  section: string | null;
  page: number | string | null;
  source_url: string | null;
  effective_from: ISODateTime | null;
  snippet: string;
  score: number;
}

export interface AttachmentRef {
  id: string; // "att_<hex>"
  filename: string;
  mime_type: string; // image/png | image/jpeg | image/webp
  size: number;
}

export type ChatActionType = 'reply' | 'select_order' | 'select_items' | 'confirm' | 'decline' | 'handoff';

export type ChatAction =
  | { type: 'reply'; text: string; intent?: Intent }
  | { type: 'select_order'; order_id: string }
  | { type: 'select_items'; items: string[]; intent: Intent; order_id: string }
  | { type: 'confirm'; action_id: string; intent: 'CANCEL_ORDER' }
  | { type: 'decline'; action_id: string; intent: 'CANCEL_ORDER' }
  | { type: 'handoff' };

/** What the server accepts in `action` (unknown keys dropped). */
export interface ChatActionInput {
  type: ChatActionType;
  order_id?: string;
  action_id?: string;
  intent?: Intent;
  text?: string;
  items?: string[];
}

export interface SuggestedAction {
  label: string;
  action: ChatAction;
}

// ---------- Cards ----------
export type OrderStatus =
  | 'CREATED'
  | 'PAYMENT_CONFIRMED'
  | 'MERCHANT_ACCEPTED'
  | 'PREPARING'
  | 'COURIER_ASSIGNED'
  | 'PICKED_UP'
  | 'DELIVERING'
  | 'DELIVERED'
  | 'CANCELLED';
export type OrderEventType = OrderStatus | 'REFUND_ISSUED' | (string & {});
export type RefundStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'COMPLETED' | 'REJECTED' | 'FAILED';
export type RefundMethod = 'ORIGINAL_PAYMENT' | 'WALLET_CREDIT';
export type VoucherCondition =
  | 'ACTIVE'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'MIN_SPEND'
  | 'MERCHANT'
  | 'PAYMENT_METHOD'
  | 'NEW_USER_ONLY'
  | 'USAGE_LIMIT'
  | 'QUOTA';

export interface OrderCard {
  kind: 'order';
  order_id: string;
  merchant: string | null;
  status: OrderStatus;
  status_label: string; // localized by the server in the conversation language
  total: IDR | null;
  items: { name: string; quantity: number; price: IDR }[];
  eta_at: ISODateTime | null;
  delivered_at: ISODateTime | null;
  courier: { name: string; vehicle: string } | null;
  timeline: { at: ISODateTime | null; event: OrderEventType; description: string }[];
}

export interface RefundCard {
  kind: 'refund';
  refund_id: string | null;
  order_id: string | null;
  amount: IDR | null;
  status: RefundStatus | (string & {}) | null;
  method: RefundMethod | null;
}

export interface VoucherConditionResult {
  condition: VoucherCondition;
  passed: boolean | null; // null = unknown (no cart data)
  detail: string;
}

export interface VoucherCard {
  kind: 'voucher';
  code: string;
  title: string;
  valid: boolean;
  failed_condition: VoucherCondition | null;
  conditions: VoucherConditionResult[];
}

export type Card = OrderCard | RefundCard | VoucherCard;
export type CardKind = Card['kind'];

/** serialize_message: identical for staff and customers. */
export interface ChatMessage {
  id: string; // "msg_<hex>"
  conversation_id: string;
  seq: number;
  role: MessageRole;
  author_name: string | null;
  content: string;
  state: MessageState;
  client_message_id: string | null;
  reply_to_id: string | null;
  citations: Citation[];
  cards: Card[];
  suggested_actions: SuggestedAction[];
  attachments: AttachmentRef[];
  feedback: FeedbackRating | null;
  created_at: ISODateTime;
  completed_at: ISODateTime | null;
}
/** Alias used by the CRM contract. */
export type Message = ChatMessage;

// ============================================================================================
// Conversation events (chat.md 2.4, crm.md 2 section 3)
// ============================================================================================
export type CaseQueue =
  | 'general'
  | 'refund'
  | 'delivery'
  | 'payment'
  | 'voucher'
  | 'fraud_review'
  | 'account_security'
  | 'complaints'
  | 'legal_safety'
  | (string & {});
export type KnownCaseQueue =
  | 'general'
  | 'refund'
  | 'delivery'
  | 'payment'
  | 'voucher'
  | 'fraud_review'
  | 'account_security'
  | 'complaints'
  | 'legal_safety';
export const KNOWN_CASE_QUEUES: readonly KnownCaseQueue[] = [
  'general',
  'refund',
  'delivery',
  'payment',
  'voucher',
  'fraud_review',
  'account_security',
  'complaints',
  'legal_safety',
];

export type HandoffStatus = 'waiting_for_agent' | 'agent_joined' | 'returned_to_ai';
export interface ToolDisplay {
  id: string;
  en: string;
}
export interface RetrievalSource {
  ref: string;
  document_id: string;
  version_id: string;
  title: string;
  version: string;
  section: string | null;
  page: number | null;
}
export type ToolEventStatus = 'success' | 'duplicate' | 'rejected' | 'error';
export type ToolStatus = ToolEventStatus | 'denied';
export type AgentToolName =
  | 'cancel_order'
  | 'create_refund_request'
  | 'approve_refund'
  | 'create_compensation'
  | 'reverse_duplicate_payment'
  | 'check_refund_eligibility'
  | 'check_cancellation'
  | 'get_delivery_tracking'
  | 'get_payment'
  | 'verify_duplicate_payment'
  | 'check_voucher';
export interface AgentActionSummary {
  status?: string;
  amount?: IDR;
  refund_id?: string;
  order_id?: string;
  compensation_id?: string;
}

interface EventEnvelope {
  conversation_id: string;
  audience: 'all' | 'staff';
  ts: ISODateTime;
}
interface PersistedEnvelope extends EventEnvelope {
  seq: number;
}

export type PersistedConversationEvent =
  | (PersistedEnvelope & { type: 'message'; message: ChatMessage })
  | (PersistedEnvelope & { type: 'message.state'; message_id: string; state: MessageState })
  | (PersistedEnvelope & { type: 'message.completed'; message_id: string; message: ChatMessage })
  | (PersistedEnvelope & {
      type: 'conversation.status';
      status: ConversationStatus;
      handler: ConversationHandler;
      ai_paused: boolean;
      reopened?: true;
      queue?: CaseQueue; // never display (internal queue names reach customers)
      agent_name?: string;
    })
  | (PersistedEnvelope & { type: 'handoff'; status: 'waiting_for_agent'; queue: CaseQueue; case_reference: string })
  | (PersistedEnvelope & { type: 'handoff'; status: 'agent_joined'; agent_name: string; case_reference: string })
  | (PersistedEnvelope & { type: 'handoff'; status: 'returned_to_ai' })
  | (PersistedEnvelope & { type: 'retrieval'; sources: RetrievalSource[] })
  | (PersistedEnvelope & { type: 'tool.completed'; tool: string; status: ToolEventStatus; display: ToolDisplay })
  // staff-only (audience "staff"): never reach the customer socket
  | (PersistedEnvelope & { type: 'case.note'; note_id: string; author_name: string; body: string })
  | (PersistedEnvelope & {
      type: 'agent.action';
      tool: AgentToolName;
      status: ToolStatus;
      agent_name: string;
      summary: AgentActionSummary;
      error: string | null;
    });

export type EphemeralConversationEvent =
  | (EventEnvelope & { type: 'message.delta'; message_id: string; delta: string })
  | (EventEnvelope & { type: 'message.reset'; message_id: string })
  | (EventEnvelope & { type: 'tool.started'; tool: string; display: ToolDisplay })
  | (EventEnvelope & { type: 'agent.typing'; agent_name: string })
  | (EventEnvelope & { type: 'customer.typing' }); // staff only

export type ConversationEvent = PersistedConversationEvent | EphemeralConversationEvent;
export type ConversationEventType = ConversationEvent['type'];

// ============================================================================================
// Cases (crm.md 2)
// ============================================================================================
export type CaseStatus = 'OPEN' | 'ASSIGNED' | 'PENDING_CUSTOMER' | 'RESOLVED' | 'CLOSED';
export const ACTIVE_CASE_STATUSES = ['OPEN', 'ASSIGNED', 'PENDING_CUSTOMER'] as const;
export type Priority = 'urgent' | 'high' | 'medium' | 'low';
export type Sentiment = 'positive' | 'neutral' | 'frustrated' | 'angry';
export type ResolutionCode =
  | 'RESOLVED_REFUNDED'
  | 'RESOLVED_REPLACED'
  | 'RESOLVED_INFO_PROVIDED'
  | 'RESOLVED_COMPENSATED'
  | 'CLAIM_REJECTED'
  | 'NO_RESPONSE'
  | 'DUPLICATE'
  | 'RETURNED_TO_AI'
  | 'OTHER';

/** Case summary fields shared by the queue and detail views. */
export interface CaseSummaryFields {
  id: string; // "case_<hex>"
  reference: string; // "CS-XXXXXX" (show this to humans)
  conversation_id: string | null;
  customer_id: string;
  order_id: string | null;
  queue: CaseQueue;
  priority: Priority;
  status: CaseStatus;
  sla_due_at: ISODateTime;
  sla_breached: boolean;
  sla_minutes_left: number;
  assigned_agent_id: string | null;
  created_at: ISODateTime;
  resolved_at: ISODateTime | null;
}

// ============================================================================================
// Orders and refunds (summaries shared by chat + CRM)
// ============================================================================================
/** GET /api/chat/orders item */
export interface OrderSummary {
  order_id: string;
  merchant: string;
  status: OrderStatus;
  total: IDR;
  placed_at: ISODateTime | null;
  items: string[];
}

export type RefundReason = 'WRONG_ITEM' | 'MISSING_ITEM' | 'DAMAGED_ITEM' | 'QUALITY_ISSUE' | 'NOT_RECEIVED';
export type RefundReasonCode = RefundReason | 'CANCELLATION' | 'DUPLICATE_CHARGE';

export interface RefundSummary {
  refund_id: string;
  order_id: string;
  amount: IDR;
  status: RefundStatus;
  reason_code: RefundReasonCode;
  created_at: ISODateTime;
}

// ============================================================================================
// Knowledge viewer (cms.md 2, GET /api/knowledge/versions/{id})
// ============================================================================================
export interface KnowledgeViewerSection {
  chunk_id: string;
  heading: string | null;
  section_path: string | null;
  page: number | null;
  text: string;
}
export interface KnowledgeVersionView {
  document_id: string;
  title: string;
  doc_type: DocType;
  version: string;
  lifecycle_status: KnowledgeLifecycle;
  effective_from: ISODateTime | null;
  effective_until: ISODateTime | null;
  source_url: string | null;
  sections: KnowledgeViewerSection[];
}
