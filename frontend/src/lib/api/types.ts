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

/** GET /api/auth/demo-accounts row: staff first (seed order), then every customer by customer_id. */
export interface DemoAccount {
  email: string;
  name: string;
  role: Role;
  /** English note; null for accounts without a seed note. */
  note: string | null;
  /** Indonesian note. Optional only so client-built rows (legacy sample-pack list) still type-check. */
  note_id?: string | null;
  customer_id?: string | null;
  group?: 'staff' | 'customer';
}
export interface DemoAccountsResponse {
  password: string;
  accounts: DemoAccount[];
}

export interface ReadyResponse {
  status: 'ready';
  llm: 'gemini' | 'local';
  embeddings: string;
  /** e.g. "gemini-2.5-flash", or "deterministic" for the local provider. */
  llm_model: string;
  /** ok | unverified | local | disabled | available | unavailable | unknown | "error: ..." */
  llm_status: string;
  /** At most 300 characters, only when the health report carries an error. */
  llm_error?: string;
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
  // customer shop, chat handoff/CSAT and CRM filters (api-core handoff)
  | 'invalid_tab'
  | 'invalid_cursor'
  | 'invalid_vertical'
  | 'invalid_order_state'
  | 'invalid_filter'
  | 'not_waiting'
  | 'not_resolved'
  // catalog, checkout and demo controls (SPEC v2 section 6)
  | 'invalid_sort'
  | 'invalid_price_range'
  | 'voucher_invalid'
  | 'out_of_stock'
  | 'product_unavailable'
  | 'payment_method_not_allowed'
  | 'payment_expired'
  | 'checkout_in_progress'
  | 'missing_request_id'
  | 'use_help_chat'
  | 'simulation_disabled'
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
/** confirm_refund = "belum sampai" on a DELIVERED order waits for "Ajukan refund RpX" / "Bukan pesanan ini". */
export type PendingActionType = 'awaiting_order' | 'awaiting_item' | 'awaiting_photo' | 'cancel_order' | 'confirm_refund';

export type Intent =
  | 'FAQ'
  | 'ORDER_STATUS'
  | 'ORDER_NOT_RECEIVED'
  | 'WRONG_ITEM'
  | 'MISSING_ITEM'
  | 'DAMAGED_ITEM'
  | 'NOT_AS_DESCRIBED'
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

/** The customer's rating of a RESOLVED/CLOSED conversation (POST /api/chat/csat; rating again overwrites). */
export interface ConversationCsat {
  score: number; // 1..5
  comment: string | null; // <= 1000
  at: ISODateTime;
}

/**
 * Waiting-for-an-agent fields of the customer view. Filled only while WAITING_FOR_AGENT (null otherwise);
 * `cs_hours` is always the label ("06.00-24.00 WIB"). Outside CS hours `eta_minutes` counts from `cs_opens_at`.
 */
export interface ConversationQueueInfo {
  queue_position: number | null; // 1-based
  eta_minutes: number | null;
  cs_hours_open: boolean | null;
  cs_opens_at: ISODateTime | null;
  cs_hours: string;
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
  /** null until rated (staff views carry it too). */
  csat: ConversationCsat | null;
}

/**
 * Customer view of a conversation (POST /api/chat/session, GET /api/chat/session/{id}, WS conversation.joined,
 * return-to-ai, csat): + the newest ACTIVE case reference and the queue fields.
 */
export interface ConversationSnapshot extends Conversation, ConversationQueueInfo {
  case_reference: string | null;
}

/** Normalised claim status (customer wording): shop claims, order cases and chat history rows. */
export type ClaimStatus = 'SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'REFUNDED' | 'REJECTED' | 'CLOSED';
export const CLAIM_STATUSES: readonly ClaimStatus[] = ['SUBMITTED', 'IN_REVIEW', 'APPROVED', 'REFUNDED', 'REJECTED', 'CLOSED'];

/** GET /api/chat/conversations row (History): only conversations with a customer message, newest activity first. */
export interface ConversationListItem extends ConversationSnapshot {
  /** Newest case of the conversation, any status. */
  case: { reference: string; status: CaseStatus; claim_status: ClaimStatus } | null;
  /** Last customer/AI/agent message (content cut to 140 characters). */
  preview: { role: MessageRole; content: string; at: ISODateTime } | null;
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

export type ChatActionType = 'reply' | 'select_order' | 'select_items' | 'confirm' | 'decline' | 'handoff' | 'claim';

/** One claimed order line: `item_id` is an order line id ("itm_..."), `quantity` 1..99 (<= claimable quantity). */
export interface ClaimItemInput {
  item_id: string;
  quantity: number;
}

/**
 * Structured complaint from the complaint wizard (POST /api/chat/message `action`). Send it with `content` = a
 * readable summary ("Komplain ORD-10008: Mouse Wireless Lumo M2 x1, Barang rusak") and the photos as
 * `attachment_ids`. The server checks ownership (404) and every line (400 invalid_action, details.field).
 */
export interface ClaimAction {
  type: 'claim';
  order_id: string;
  reason: ClaimReason;
  /** 1..10 distinct order lines; required except for NOT_RECEIVED (the whole order, any list is ignored). */
  items?: ClaimItemInput[];
  /** Optional, at most 500 characters. */
  note?: string;
}

/** Actions behind suggested-action chips, plus the client-built claim action. */
export type ChatAction =
  | { type: 'reply'; text: string; intent?: Intent; order_id?: string }
  | { type: 'select_order'; order_id: string }
  | { type: 'select_items'; items: string[]; intent: Intent; order_id: string }
  /** CANCEL_ORDER (cancel confirmation) or ORDER_NOT_RECEIVED (confirm_refund: "Ajukan refund RpX"). */
  | { type: 'confirm'; action_id: string; intent: Intent; order_id?: string }
  | { type: 'decline'; action_id: string; intent: Intent; order_id?: string }
  | { type: 'handoff' }
  | ClaimAction;

/** What the server accepts in `action` (unknown keys dropped). */
export interface ChatActionInput {
  type: ChatActionType;
  order_id?: string;
  action_id?: string;
  intent?: Intent;
  text?: string;
  /** select_items: item names (<= 6); claim: order lines with the claimed quantity (<= 10). */
  items?: string[] | ClaimItemInput[];
  /** claim only. */
  reason?: ClaimReason;
  /** claim only, <= 500 characters. */
  note?: string;
}

export interface SuggestedAction {
  label: string;
  action: ChatAction;
}

// ============================================================================================
// Commerce codes shared by chat, shop, CRM and Ops (SPEC v1 section 1, SPEC v2 sections 1-3)
// ============================================================================================
/** Business line: MARKET = Belanja (marketplace stores, parcels via logistics couriers), FOOD = Makanan. */
export type Vertical = 'MARKET' | 'FOOD';
export const VERTICALS: readonly Vertical[] = ['MARKET', 'FOOD'];

/** Store badge: OFFICIAL (Official Store) and STAR (Star Seller) for MARKET, FAVORITE for FOOD restaurants. */
export type MerchantBadge = 'OFFICIAL' | 'STAR' | 'FAVORITE';

/**
 * Order lifecycle shared by both verticals (labels differ per vertical: use `labels.orderStatus(status, vertical)`).
 * Customer tabs: unpaid = AWAITING_PAYMENT, processing = PAID + PROCESSING, shipped, delivered, completed, cancelled.
 */
export type OrderStatus = 'AWAITING_PAYMENT' | 'PAID' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'COMPLETED' | 'CANCELLED';
export const ORDER_STATUSES: readonly OrderStatus[] = [
  'AWAITING_PAYMENT',
  'PAID',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
];
/** "In progress" for order resolution in chat: trackable, not claimable yet. */
export const IN_PROGRESS_ORDER_STATUSES: readonly OrderStatus[] = ['AWAITING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED'];
/** Delivery is over (DELIVERED still has its complaint window and becomes COMPLETED later). */
export const FINISHED_ORDER_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'COMPLETED', 'CANCELLED'];

/** OrderEvent.event_type. MARKET uses SELLER_PROCESSING..IN_TRANSIT; FOOD uses RESTAURANT_ACCEPTED..PICKED_UP. */
export type KnownOrderEventType =
  | 'ORDER_CREATED'
  | 'PAYMENT_CONFIRMED'
  | 'SELLER_PROCESSING'
  | 'SHIPPED'
  | 'IN_TRANSIT'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'REFUND_ISSUED'
  | 'DELIVERY_FAILED'
  | 'RESTAURANT_ACCEPTED'
  | 'DRIVER_ASSIGNED'
  | 'PICKED_UP';
export const ORDER_EVENT_TYPES: readonly KnownOrderEventType[] = [
  'ORDER_CREATED',
  'PAYMENT_CONFIRMED',
  'SELLER_PROCESSING',
  'SHIPPED',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
  'REFUND_ISSUED',
  'DELIVERY_FAILED',
  'RESTAURANT_ACCEPTED',
  'DRIVER_ASSIGNED',
  'PICKED_UP',
];
/** Open union: localise known codes with `labels.orderEvent`, fall back to the (Indonesian) description. */
export type OrderEventType = KnownOrderEventType | (string & {});

/** FOOD offers EWALLET, CARD and COD ("Tunai"); BANK_TRANSFER (virtual account) is MARKET only. */
export type PaymentMethod = 'BANK_TRANSFER' | 'EWALLET' | 'CARD' | 'COD';
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['BANK_TRANSFER', 'EWALLET', 'CARD', 'COD'];
/**
 * Payment row status. PENDING = VA waiting (or COD before delivery), VOIDED = cancelled before payment,
 * EXPIRED = VA not paid in time, REVERSED = duplicate charge reversed.
 */
export type PaymentStatus =
  | 'PENDING'
  | 'CAPTURED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'VOIDED'
  | 'EXPIRED'
  | 'REVERSED'
  | 'FAILED';
export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'PENDING',
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'VOIDED',
  'EXPIRED',
  'REVERSED',
  'FAILED',
];

/** Logistics company + tracking number (MARKET parcels). */
export interface CourierInfo {
  name: string;
  service: string | null; // "Reguler", "YES", ...
  tracking_number: string | null;
  /** Shop API only (e.g. "KLT"). */
  code?: string | null;
}
/** Food driver: first name + vehicle (+ plate). Never a phone number. */
export interface DriverInfo {
  name: string;
  vehicle: string | null;
  plate?: string | null;
}

// ---------- Cards ----------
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
  | 'QUOTA'
  | 'VERTICAL';

export interface OrderCardItem {
  item_id: string | null;
  name: string;
  /** Human summary of the chosen options: "Hitam, 42" or "Level 3, + Telur ceplok". */
  variant: string | null;
  quantity: number;
  /** Unit price. */
  price: IDR;
}

export interface OrderTimelineEntry {
  at: ISODateTime | null;
  event: OrderEventType;
  description: string;
}

/** order_card() in agent/workflows/base.py. */
export interface OrderCard {
  kind: 'order';
  order_id: string;
  vertical: Vertical;
  merchant: string | null;
  merchant_badge: MerchantBadge | null;
  status: OrderStatus;
  status_label: string; // localized by the server in the conversation language (and vertical)
  total: IDR | null;
  items: OrderCardItem[];
  subtotal: IDR | null;
  /** Ongkos kirim (MARKET) / biaya pengantaran (FOOD). */
  delivery_fee: IDR | null;
  /** Biaya layanan. */
  service_fee: IDR | null;
  /** Voucher discount on goods. */
  discount: IDR | null;
  /** Free-shipping voucher discount. */
  shipping_discount: IDR | null;
  eta_at: ISODateTime | null;
  /** FOOD orders on their way: minutes until the ETA (0 when due); null otherwise. */
  eta_minutes: number | null;
  delivered_at: ISODateTime | null;
  /** MARKET once shipped; null for FOOD. */
  courier: CourierInfo | null;
  /** FOOD once a driver is assigned; null for MARKET. */
  driver: DriverInfo | null;
  /** Oldest to newest, at most the last 8 events. */
  timeline: OrderTimelineEntry[];
}

export interface RefundCardItem {
  name: string;
  /** Claimed quantity. */
  quantity: number | null;
  amount: IDR | null;
}

/** refund_card() in agent/workflows/orders.py. */
export interface RefundCard {
  kind: 'refund';
  refund_id: string | null;
  order_id: string | null;
  amount: IDR | null;
  status: RefundStatus | (string & {}) | null;
  /** Localized by the server in the conversation language. */
  status_label: string | null;
  method: RefundMethod | null;
  reason_code: RefundReasonCode | (string & {}) | null;
  /** Claimed lines (empty for whole-order refunds such as NOT_RECEIVED or a duplicate charge). */
  items: RefundCardItem[];
  /** The order's service when the server knows it: the reason is worded per service ("Menu kurang" for FOOD). */
  vertical?: Vertical | null;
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
  /** Service the voucher is limited to; null = valid for both (VERTICAL condition). */
  vertical?: Vertical | null;
  failed_condition: VoucherCondition | null;
  conditions: VoucherConditionResult[];
}

/**
 * Carried by the system acknowledgement posted when a customer writes while WAITING_FOR_AGENT (at most one per
 * 10 minutes). The same fields arrive as the `queue.updated` event.
 */
export interface QueueCard {
  kind: 'queue';
  queue_position: number;
  eta_minutes: number;
  cs_hours_open: boolean;
  cs_opens_at: ISODateTime | null;
  cs_hours: string;
  case_reference: string | null;
}

export type Card = OrderCard | RefundCard | VoucherCard | QueueCard;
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
  | (PersistedEnvelope &
      Partial<ConversationQueueInfo> & {
        type: 'handoff';
        status: 'waiting_for_agent';
        /** Staff history/socket only: stripped from the customer socket and customer history (never read it there). */
        queue: CaseQueue;
        case_reference: string;
      })
  | (PersistedEnvelope & { type: 'handoff'; status: 'agent_joined'; agent_name: string; case_reference: string })
  /** `by: "customer"` = the customer cancelled the handoff (POST /api/chat/return-to-ai); absent when staff did. */
  | (PersistedEnvelope & { type: 'handoff'; status: 'returned_to_ai'; by?: 'customer'; case_reference?: string | null })
  /** Queue position / wait refresh while WAITING_FOR_AGENT (also carried as a `queue` card). */
  | (PersistedEnvelope & ConversationQueueInfo & { type: 'queue.updated'; case_reference: string | null })
  | (PersistedEnvelope & { type: 'conversation.csat'; csat: ConversationCsat })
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
  /** Set by the server when the customer cancels a pending handoff (case CLOSED); never chosen by staff. */
  | 'CUSTOMER_RETURNED_TO_AI'
  | 'OTHER';

/** none = no active case (or no SLA). due_soon = <= 15 min or <= 25 % of the SLA window left. */
export type SlaState = 'breached' | 'due_soon' | 'on_track' | 'none';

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
  sla_state: SlaState;
  sla_minutes_left: number;
  assigned_agent_id: string | null;
  created_at: ISODateTime;
  resolved_at: ISODateTime | null;
}

// ============================================================================================
// Orders and refunds (summaries shared by chat + CRM)
// ============================================================================================
/** GET /api/chat/orders item (8 newest). */
export interface OrderSummary {
  order_id: string;
  merchant: string;
  status: OrderStatus;
  total: IDR;
  placed_at: ISODateTime | null;
  /** Item names. */
  items: string[];
  vertical: Vertical;
  merchant_badge: MerchantBadge | null;
  /** Sum of quantities. */
  item_count: number;
}

/**
 * Reasons a customer (claim action, complaint wizard) or an agent can file. WRONG_ITEM..NOT_AS_DESCRIBED are
 * item claims (need order lines); NOT_RECEIVED covers the whole order. Labels differ per vertical.
 */
export type RefundReason = 'WRONG_ITEM' | 'MISSING_ITEM' | 'DAMAGED_ITEM' | 'NOT_AS_DESCRIBED' | 'NOT_RECEIVED';
export const REFUND_REASONS: readonly RefundReason[] = [
  'WRONG_ITEM',
  'MISSING_ITEM',
  'DAMAGED_ITEM',
  'NOT_AS_DESCRIBED',
  'NOT_RECEIVED',
];
export const ITEM_REFUND_REASONS: readonly RefundReason[] = ['WRONG_ITEM', 'MISSING_ITEM', 'DAMAGED_ITEM', 'NOT_AS_DESCRIBED'];
/** The `claim` action accepts exactly the refund reasons. */
export type ClaimReason = RefundReason;
/** Renamed to NOT_AS_DESCRIBED. Older rows may still carry it and the server still accepts it as an alias. */
export type LegacyRefundReason = 'QUALITY_ISSUE';
/** reason_code as stored on refunds (read side): + automatic cancellation refunds and duplicate-charge reversals. */
export type RefundReasonCode = RefundReason | LegacyRefundReason | 'CANCELLATION' | 'DUPLICATE_CHARGE';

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

// ============================================================================================
// Customer shop API (/api/shop; api-core + api-commerce handoffs). Customer token only.
// ============================================================================================
/** Order list tabs: processing = PAID + PROCESSING; complaints = any claim refund or support case. */
export type OrderTab = 'all' | 'unpaid' | 'processing' | 'shipped' | 'delivered' | 'completed' | 'cancelled' | 'complaints';
export const ORDER_TABS: readonly OrderTab[] = ['all', 'unpaid', 'processing', 'shipped', 'delivered', 'completed', 'cancelled', 'complaints'];
/** `vertical` filter of the order list (counts follow it). */
export type VerticalFilter = 'all' | Vertical;

export interface ShopStoreRef {
  id: string;
  name: string;
  badge: MerchantBadge | null;
  city: string | null;
  vertical?: Vertical;
  /** Restaurants only ("Ayam, Indonesia"). */
  cuisine?: string | null;
}

export interface ShopOrderItem {
  item_id: string;
  name: string;
  variant: string | null;
  quantity: number;
  unit_price: IDR;
  /** Item category (market) or dish slug (food): drives the thumbnail tile. */
  category: string;
  product_id?: string | null;
  /** Note for the restaurant ("tanpa sambal"). */
  notes?: string | null;
}

/** Claim roll-up of an order (list + detail). */
export interface ShopOrderClaimInfo {
  has_claims: boolean;
  /** Some claim is SUBMITTED / IN_REVIEW / APPROVED. */
  open: boolean;
  latest_status: ClaimStatus | null;
  refunded_amount: IDR;
}

/** GET /api/shop/orders row. */
export interface OrderListItem {
  order_id: string;
  status: OrderStatus;
  vertical: Vertical;
  /** Placed through checkout: the demo simulator moves it by itself. */
  simulated?: boolean;
  placed_at: ISODateTime;
  store: ShopStoreRef;
  /** Every line in position order. */
  items: ShopOrderItem[];
  line_count: number;
  /** Sum of quantities. */
  item_count: number;
  total: IDR;
  payment_method: PaymentMethod;
  /** MARKET: logistics company (+ resi once shipped). */
  courier: CourierInfo | null;
  /** FOOD: first name + vehicle (+ plate) once a driver is assigned. */
  driver: DriverInfo | null;
  eta_at: ISODateTime | null;
  shipped_at?: ISODateTime | null;
  delivered_at: ISODateTime | null;
  completed_at: ISODateTime | null;
  cancelled_at: ISODateTime | null;
  payment_due_at: ISODateTime | null;
  claim: ShopOrderClaimInfo;
  /** All completed refunds incl. an automatic cancellation refund. */
  refunded_amount?: IDR;
  /** DELIVERED, inside the item window, something still claimable. */
  can_complain: boolean;
  complaint_deadline: ISODateTime | null;
  can_report_not_received: boolean;
  not_received_deadline: ISODateTime | null;
  /** The cancellation policy allows it now: the help chat cancels (paid orders) after checking the policy. */
  can_cancel: boolean;
  /** DELIVERED: "Pesanan Diterima". */
  can_confirm: boolean;
  /** AWAITING_PAYMENT and the VA deadline has not passed ("Bayar sekarang (simulasi)"). */
  can_pay?: boolean;
  /** AWAITING_PAYMENT: POST /cancel directly. */
  can_cancel_direct?: boolean;
  /** Demo control (DEMO_SIMULATION on, status not terminal): POST /advance. */
  can_advance?: boolean;
  /** FOOD orders in progress with an ETA. */
  eta_minutes_remaining?: number | null;
}

export interface OrderListResponse {
  orders: OrderListItem[];
  counts: Record<OrderTab, number>;
  next_cursor: string | null;
  tab?: OrderTab;
  vertical?: VerticalFilter;
}

export interface OrderDetailItem extends ShopOrderItem {
  sku: string | null;
  amount: IDR;
  /** Quantity covered by active claims. */
  claimed_quantity: number;
  /** What the complaint wizard may still claim on this line. */
  claimable_quantity: number;
}

export interface OrderAmounts {
  subtotal: IDR;
  /** Ongkos kirim (MARKET) / biaya pengantaran (FOOD). */
  shipping_fee: IDR;
  shipping_discount: IDR;
  service_fee: IDR;
  /** Voucher discount on goods. */
  discount: IDR;
  total: IDR;
  voucher_code: string | null;
}

export interface OrderPayment {
  method: PaymentMethod;
  status: PaymentStatus;
  amount?: IDR;
  paid_at: ISODateTime | null;
  /** BANK_TRANSFER while PENDING. */
  va_number: string | null;
  due_at: ISODateTime | null;
  refunded_amount?: IDR;
}

/** Customer-safe summary of the order's refund rule set (food: 24 h windows, quality 12 h, photo > Rp30.000). */
export interface OrderPolicy {
  version: string;
  /** "refund-policy v3.1" / "food-refund-policy v2.0". */
  label?: string;
  document_slug?: string | null;
  complaint_window_days: number;
  not_received_window_days: number;
  photo_required_above: IDR;
  auto_approve_limit: IDR;
  max_claims_per_order?: number;
  /** Window per reason in hours, counted from delivered_at. */
  claim_window_hours?: Partial<Record<RefundReason, number>>;
}

export interface OrderCancellationInfo {
  allowed: boolean;
  /** FREE_CANCELLATION | WITHIN_GRACE_PERIOD | SELLER_PROCESSING | RESTAURANT_PREPARING | NOT_CANCELLABLE_<STATUS> | ALREADY_CANCELLED */
  decision_code: string;
  refund_amount?: IDR;
  grace_ends_at?: ISODateTime | null;
}

/** GET /api/shop/claims row (also OrderDetail.claims). Never carries queue, priority or risk fields. */
export interface ShopClaim {
  claim_id: string;
  kind: 'refund' | 'case';
  order_id: string;
  store_name: string | null;
  vertical?: Vertical;
  /** Refund reason, or a case intent mapped to one (raw intent code otherwise: localise with a fallback). */
  reason_code: string;
  status: ClaimStatus;
  amount: IDR | null;
  method: RefundMethod | null;
  items: { name: string; quantity: number | null; amount: IDR | null }[];
  case_reference: string | null;
  conversation_id: string | null;
  created_at: ISODateTime;
  updated_at: ISODateTime;
  refunded_at?: ISODateTime | null;
}

export interface ShopClaimsResponse {
  claims: ShopClaim[];
}

/** GET /api/shop/orders/{id} (also the answer of /confirm, /pay, /cancel and /advance). */
export interface OrderDetail extends Omit<OrderListItem, 'items'> {
  items: OrderDetailItem[];
  delivery_address: string | null;
  notes?: string | null;
  amounts: OrderAmounts;
  payment: OrderPayment | null;
  /** Oldest to newest. */
  timeline: OrderTimelineEntry[];
  delivery_proof: { photo_available: boolean; recipient_name: string | null; note: string | null } | null;
  claims: ShopClaim[];
  /** Newest case of the order. */
  case: { reference: string; status: CaseStatus; claim_status?: ClaimStatus; conversation_id: string | null } | null;
  policy: OrderPolicy;
  cancellation: OrderCancellationInfo;
  /** POST /advance only. */
  advanced?: { from_status: OrderStatus; to_status: OrderStatus; events: string[] };
}

export type LoyaltyTier = 'REGULAR' | 'SILVER' | 'GOLD' | 'PLATINUM';

/** GET /api/shop/profile. */
export interface ShopProfile {
  customer_id: string;
  name: string;
  tier: LoyaltyTier | (string & {});
  email: string;
  /** Masked ("0812****890"). */
  phone: string | null;
  default_address: string | null;
  city?: string | null;
  language?: Language;
  member_since?: ISODateTime | null;
  /** Saldo akun: completed WALLET_CREDIT refunds + approved wallet compensations. */
  wallet_balance: IDR;
  order_counts: { all?: number; active: number; delivered: number; complaints: number };
}

export type VoucherDiscountType = 'FIXED' | 'PERCENT' | 'FREE_DELIVERY';

/** GET /api/shop/vouchers row (account-level conditions only; cart conditions are checked by the quote). */
export interface ShopVoucher {
  code: string;
  title: string;
  /** null = both services. */
  vertical: Vertical | null;
  discount_type: VoucherDiscountType;
  discount_value: number;
  max_discount: IDR | null;
  min_spend: IDR;
  valid_until: ISODateTime | null;
  conditions_hint: string | null;
  merchant_ids?: string[];
  payment_methods?: PaymentMethod[];
  new_user_only?: boolean;
  usage_limit_per_user?: number | null;
  uses_left?: number | null;
  quota_left?: number | null;
  usable?: boolean;
  failed_condition?: VoucherCondition | null;
}

export interface ShopVouchersResponse {
  vertical?: Vertical | null;
  vouchers: ShopVoucher[];
}

// ============================================================================================
// Catalog (/api/catalog) and checkout (/api/shop/checkout): api-commerce handoff sections 1 and 4
// ============================================================================================
/** Market item category or food dish slug (open union: drives the thumbnail tile). */
export type CatalogCategorySlug = string;
export type ProductTag = 'terlaris' | 'promo' | 'baru' | 'original' | (string & {});
export type StoreSort = 'popular' | 'rating' | 'distance';
export const STORE_SORTS: readonly StoreSort[] = ['popular', 'rating', 'distance'];
export type ProductSort = 'popular' | 'price_asc' | 'price_desc' | 'rating' | 'newest';
export const PRODUCT_SORTS: readonly ProductSort[] = ['popular', 'newest', 'price_asc', 'price_desc', 'rating'];

/** Store (MARKET) or restaurant (FOOD) card. Market: food fields null, `is_open` null. */
export interface StoreCard {
  id: string;
  vertical: Vertical;
  name: string;
  badge: MerchantBadge | null;
  city: string | null;
  rating: number;
  rating_count: number;
  /** FOOD: "Ayam, Indonesia". */
  cuisine: string | null;
  prep_minutes: number | null;
  distance_km: number | null;
  /** MARKET: Reguler shipping; FOOD: delivery fee by distance. */
  delivery_fee_estimate: IDR | null;
  eta_minutes_estimate: number | null;
  /** "08.00–22.00" (en dash). */
  open_hours: string | null;
  /** FOOD only: open now by WIB hours (informational, checkout does not enforce it). */
  is_open: boolean | null;
  followers: number | null;
  product_count: number;
}

export interface ProductCard {
  id: string;
  merchant_id: string;
  vertical: Vertical;
  name: string;
  category: CatalogCategorySlug;
  /** Menu section / store shelf display name. */
  section: string | null;
  price: IDR;
  /** Strike-through price (promo). */
  original_price: IDR | null;
  discount_percent: number | null;
  rating: number;
  rating_count: number;
  sold_count: number;
  /** Can be ordered now (false: "Habis" / "Stok habis"). */
  available: boolean;
  tags: ProductTag[];
  /** Variant picker (market) / option sheet (food) before adding to the cart. */
  has_options: boolean;
  store_name: string;
  store_city?: string | null;
  store_badge?: MerchantBadge | null;
}

export interface CatalogCategory {
  slug: string;
  label: string;
  label_en: string;
  count: number;
}

/** Option value as the catalog labels it; `price` is added to the unit price when chosen. */
export interface ProductOptionValue {
  label: string;
  price: IDR;
}

/** Normalised option group: `required` = at least one; `multi` false = exactly one; `max` caps multi. */
export interface ProductOptionGroup {
  name: string;
  required: boolean;
  multi: boolean;
  max: number | null;
  values: ProductOptionValue[];
}

export interface ProductDetail extends ProductCard {
  description: string | null;
  options: ProductOptionGroup[];
  /** Market stock (null = not tracked, food). */
  stock: number | null;
  /** min(99, stock); 0 when sold out. */
  max_quantity: number;
  store: StoreCard;
  more_from_store: ProductCard[];
}

export interface StoreSection {
  name: string;
  products: ProductCard[];
}

export interface StoreDetail extends StoreCard {
  description: string | null;
  sections: StoreSection[];
  /** The store's own vouchers ("Voucher Toko"). */
  vouchers: ShopVoucher[];
}

export interface CatalogHome {
  vertical: Vertical;
  /** MARKET: item categories; FOOD: cuisine chips. */
  categories: CatalogCategory[];
  /** FOOD only: dish categories. */
  dish_categories?: CatalogCategory[];
  featured: ProductCard[];
  stores: StoreCard[];
  store_total?: number;
  promos: ShopVoucher[];
}

export interface StoreListResponse {
  stores: StoreCard[];
  total: number;
  limit?: number;
  offset?: number;
}

export interface ProductListResponse {
  products: ProductCard[];
  total: number;
  limit?: number;
  offset?: number;
}

/** Chosen options by group label: single choice = a label, multi = labels. */
export type CheckoutOptions = Record<string, string | string[]>;

export interface CheckoutItemIn {
  product_id: string;
  quantity: number;
  options?: CheckoutOptions;
  /** FOOD: note for the restaurant (max 255). */
  notes?: string;
}

export interface CheckoutGroupIn {
  merchant_id: string;
  items: CheckoutItemIn[];
  /** MARKET: courier_id from the quote's shipping_options (omitted = Reguler). */
  shipping_option?: string;
}

/** Body of POST /api/shop/checkout/quote (and of /checkout with `client_request_id`). */
export interface CheckoutIn {
  vertical: Vertical;
  groups: CheckoutGroupIn[];
  voucher_code?: string;
  payment_method?: PaymentMethod;
  /** Omitted = the customer's default address (max 255). */
  address?: string;
  /** Note for the seller / driver (max 500). */
  notes?: string;
}

export interface PlaceOrderIn extends CheckoutIn {
  payment_method: PaymentMethod;
  client_request_id: string;
}

export interface ShippingOption {
  courier_id: string;
  name: string;
  service: string;
  code?: string | null;
  fee: IDR;
  eta_label: string;
  eta_days?: number[] | null;
}

export interface QuoteItem {
  product_id: string;
  name: string;
  variant: string | null;
  quantity: number;
  unit_price: IDR;
  amount: IDR;
  notes: string | null;
  category?: string | null;
  options?: Record<string, string[]>;
}

export interface QuoteGroup {
  merchant: StoreCard;
  items: QuoteItem[];
  subtotal: IDR;
  shipping_fee: IDR;
  service_fee: IDR;
  discount: IDR;
  shipping_discount: IDR;
  total: IDR;
  eta_at: ISODateTime | null;
  /** MARKET only, sorted by fee. */
  shipping_options?: ShippingOption[];
  /** MARKET: the courier this quote used. */
  shipping_option?: string | null;
}

export interface QuoteVoucher {
  code: string;
  valid: boolean;
  failed_condition: VoucherCondition | 'NOT_FOUND' | (string & {}) | null;
  discount: IDR;
  shipping_discount: IDR;
  /** Localised sentence ("Voucher HEMAT50 dipakai: hemat Rp50.000" / "Minimal belanja Rp300.000, keranjang Rp39.000"). */
  message: string;
  title?: string | null;
  discount_type?: VoucherDiscountType | null;
  vertical?: Vertical | null;
  conditions?: VoucherConditionResult[];
}

export interface QuoteTotals {
  subtotal: IDR;
  shipping_fee: IDR;
  service_fee: IDR;
  discount: IDR;
  shipping_discount: IDR;
  total: IDR;
}

export interface Quote {
  vertical: Vertical;
  groups: QuoteGroup[];
  voucher: QuoteVoucher | null;
  totals: QuoteTotals;
  payment_methods: PaymentMethod[];
  payment_method?: PaymentMethod | null;
  address?: string | null;
  notes?: string | null;
}

export interface PlacedOrder {
  order_id: string;
  status: OrderStatus;
  vertical?: Vertical;
  merchant_id: string;
  store_name?: string;
  total: IDR;
  eta_at?: ISODateTime | null;
  payment_due_at?: ISODateTime | null;
  payment: { method: PaymentMethod; status: PaymentStatus; va_number: string | null; due_at: ISODateTime | null };
}

/** 200 of POST /api/shop/checkout (`created` false = an idempotent replay of the same client_request_id). */
export interface CheckoutResult {
  orders: PlacedOrder[];
  created: boolean;
  client_request_id: string;
  total: IDR;
}

/** Checkout / quote error codes (api-commerce handoff section 4) on top of `ApiErrorCode`. */
export type CheckoutErrorCode =
  | 'invalid_request'
  | 'empty_cart'
  | 'duplicate_store'
  | 'missing_request_id'
  | 'product_unavailable'
  | 'out_of_stock'
  | 'checkout_in_progress'
  | 'store_not_found'
  | 'product_not_found'
  | 'vertical_mismatch'
  | 'multiple_restaurants'
  | 'invalid_option'
  | 'option_required'
  | 'invalid_shipping_option'
  | 'payment_method_not_allowed'
  | 'voucher_invalid'
  | 'rate_limited';
