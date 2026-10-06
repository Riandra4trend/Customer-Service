/**
 * CRM-only API payloads (contract/crm.md section 2). Shared shapes (messages, events, statuses) come from
 * lib/api/types; field names are exactly as the backend serializes them.
 */
import type {
  AgentToolName,
  CaseQueue,
  CaseStatus,
  ChatMessage,
  Citation,
  ConversationHandler,
  ConversationStatus,
  IDR,
  ISODateTime,
  Intent,
  Language,
  OrderEventType,
  OrderStatus,
  PendingAction,
  PersistedConversationEvent,
  Priority,
  RefundMethod,
  RefundReason,
  RefundReasonCode,
  RefundStatus,
  ResolutionCode,
  Sentiment,
  ToolStatus,
  VoucherCondition,
  VoucherConditionResult,
} from '../../lib/api';

// ------------------------------------------------------------------------------------------------
// Queue
// ------------------------------------------------------------------------------------------------
/** Server filters (api/crm.py:41-42). Unknown values silently become "all". */
export type QueueFilter =
  | 'all'
  | 'ai_active'
  | 'human_active'
  | 'waiting'
  | 'escalated'
  | 'resolved'
  | 'high_priority'
  | 'payment'
  | 'refund'
  | 'delivery'
  | 'fraud_review'
  | 'mine';

/** Views the queue page offers: the server filters plus a client-side view over `filter=all`. */
export type QueueView = QueueFilter | 'sla_breached';

export type RiskLevel = 'low' | 'medium' | 'high';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED' | 'UNDER_REVIEW';
export type PaymentStatus = 'PENDING' | 'CAPTURED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED' | 'REVERSED';
export type ManualResolutionCode = Exclude<ResolutionCode, 'RETURNED_TO_AI' | 'CLAIM_REJECTED'>;
export type AssistFeedbackAction = 'accepted' | 'edited' | 'regenerated' | 'ignored';

/** CaseSummary.to_dict(). Seeded cases only carry {issue}; ai_summary may even be {}. */
export interface CaseSummary {
  issue?: string;
  order?: string | null;
  customer_claim?: string;
  verified_facts?: string[];
  relevant_policy?: string[];
  actions_taken?: string[];
  escalation_reason?: string | null;
  recommended_next_step?: string | null;
  sentiment?: Sentiment | null;
  language?: Language | null;
}

export interface RiskContext {
  level?: RiskLevel;
  score?: number;
  requires_review?: boolean;
  signals?: string[];
  queue?: CaseQueue;
}

export interface CrmCase {
  id: string;
  reference: string;
  conversation_id: string | null;
  customer_id: string;
  order_id: string | null;
  queue: CaseQueue;
  priority: Priority;
  status: CaseStatus;
  intent: Intent | (string & {}) | null;
  escalation_reason: string;
  escalation_detail: string | null;
  ai_summary: CaseSummary;
  sla_due_at: ISODateTime;
  sla_breached: boolean;
  sla_minutes_left: number;
  assigned_agent_id: string | null;
  allow_return_to_ai: boolean;
  resolution_code: ResolutionCode | null;
  resolution_note: string | null;
  created_at: ISODateTime;
  first_response_at: ISODateTime | null;
  resolved_at: ISODateTime | null;
  /** Present only in GET /conversations/{id} for callers with risk:view (absent otherwise). */
  risk_context?: RiskContext | null;
}

export interface CaseNote {
  id: string;
  author_name: string;
  body: string;
  created_at: ISODateTime;
}

export interface QueueItem {
  conversation_id: string;
  customer: { id: string; name: string };
  intent: Intent | null;
  priority: Priority;
  status: ConversationStatus;
  handler: ConversationHandler;
  order_id: string | null;
  assigned_agent_id: string | null;
  created_at: ISODateTime;
  last_activity_at: ISODateTime;
  last_message: string;
  sentiment: Sentiment | null;
  case: CrmCase | null;
}

export interface QueueCounts {
  escalated: number;
  waiting: number;
  human_active: number;
  ai_active: number;
  sla_breached: number;
}

export interface QueueResponse {
  items: QueueItem[];
  counts: QueueCounts;
  filter: QueueFilter;
}

// ------------------------------------------------------------------------------------------------
// Conversation detail
// ------------------------------------------------------------------------------------------------
export interface StaffConversation {
  id: string;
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
  primary_intent: Intent | null;
  priority: Priority;
  sentiment: Sentiment | null;
  assigned_agent_id: string | null;
  summary: string | null;
  resolved_at: ISODateTime | null;
}

export interface DetailConversation extends StaffConversation {
  assigned_agent_name: string | null;
}

export interface ConversationPermissions {
  reply: boolean;
  takeover: boolean;
  resolve: boolean;
  refund: boolean;
  approve_refund: boolean;
  cancel: boolean;
  compensate: boolean;
  assign: boolean;
  override: boolean;
}

export type TimelineEventType = 'tool.completed' | 'retrieval' | 'handoff' | 'conversation.status' | 'agent.action' | 'case.note';
export type TimelineEvent = Extract<PersistedConversationEvent, { type: TimelineEventType }>;

export interface ConversationDetail {
  conversation: DetailConversation;
  messages: ChatMessage[];
  case: CrmCase | null;
  notes: CaseNote[];
  timeline: TimelineEvent[];
  can: ConversationPermissions;
}

export interface TakeoverResponse {
  conversation: StaffConversation;
  case: CrmCase;
}

// ------------------------------------------------------------------------------------------------
// Requests
// ------------------------------------------------------------------------------------------------
export interface SendMessageBody {
  content: string;
  client_message_id?: string | null;
  assist?: 'accepted' | 'edited' | null;
}

export interface ResolveBody {
  resolution_code: ResolutionCode;
  note?: string | null;
  customer_message?: string | null;
}

export interface RejectClaimBody {
  reason: string;
  customer_message: string;
}

export interface EscalateBody {
  note: string;
  priority?: Priority | null;
  queue?: CaseQueue | null;
}

export type ToolArgs = Record<string, string | number | string[] | undefined>;

export interface ActionBody {
  tool: AgentToolName;
  args: ToolArgs;
}

// ------------------------------------------------------------------------------------------------
// Tool results (the `data` of ActionResponse)
// ------------------------------------------------------------------------------------------------
export interface ActionResponse {
  status: ToolStatus;
  ok: boolean;
  data: Record<string, unknown>;
  error: string | null;
  call_id: string | null;
}

export interface RefundView {
  refund_id: string;
  order_id: string;
  amount: IDR;
  reason_code: RefundReasonCode;
  method: RefundMethod;
  created_at: ISODateTime | null;
  processed_at: ISODateTime | null;
}

export interface RefundActionResult extends RefundView {
  status: 'completed' | 'pending_approval' | 'already_exists' | 'no_change';
  refund_status: RefundStatus;
  policy_version?: string;
  idempotent_replay?: true;
}

export interface CancelResult {
  status: 'cancelled' | 'already_cancelled';
  order_id: string;
  refund: (RefundView & { status?: string }) | null;
  policy_version?: string;
  idempotent_replay?: true;
}

export interface CompensationResult {
  status: 'created' | 'already_exists';
  compensation_id: string;
  amount: IDR;
  kind: 'WALLET_CREDIT';
  idempotent_replay?: true;
}

export type RefundDecisionCode =
  | 'UNSUPPORTED_REASON'
  | 'ORDER_CANCELLED'
  | 'ALREADY_REFUNDED'
  | 'SEVERELY_LATE'
  | 'ORDER_IN_PROGRESS'
  | 'OUTSIDE_CLAIM_WINDOW'
  | 'ELIGIBLE'
  | 'ORDER_NOT_DELIVERED'
  | 'NEEDS_ITEM_SELECTION'
  | 'EVIDENCE_REQUIRED';

export interface RefundDecision {
  eligible: boolean;
  reason_code: string;
  decision_code: RefundDecisionCode | (string & {});
  max_amount: IDR;
  requires_human: boolean;
  requires_evidence: boolean;
  auto_approve_limit: IDR;
  refund_items: { item_id: string; name: string; quantity: number; amount: IDR }[];
  policy_version: string;
  policy_document: string | null;
  existing_refund: { refund_id: string; status: RefundStatus; amount: IDR; reason_code: string } | null;
  facts: { order_status: OrderStatus; order_total: IDR; high_value?: true; minutes_past_eta?: number };
}

export interface CancellationDecision {
  allowed: boolean;
  decision_code: string;
  refund_amount: IDR;
  policy_version: string;
  requires_human_if_insisted: boolean;
  order_status?: OrderStatus;
}

export interface DeliveryTracking {
  order_id: string;
  status: OrderStatus;
  eta_at: ISODateTime | null;
  delivered_at: ISODateTime | null;
  delivery_address: string;
  courier: { name: string; vehicle: string; rating: number; phone: string } | null;
  proof_of_delivery: 'photo' | 'none' | null;
  courier_note: string | null;
  evidence?: { photo_ref: string | null; distance_from_address_m: number | null; recipient_confirmed: boolean };
}

export interface PaymentRow {
  payment_id: string;
  amount: IDR;
  method: string;
  status: PaymentStatus | (string & {});
  captured_at: ISODateTime | null;
  refunded_amount: IDR;
}

export interface PaymentLookup {
  order_id: string;
  order_total: IDR;
  payments: PaymentRow[];
}

export interface DuplicateCheck {
  duplicate_found: boolean;
  duplicates: { payment_id: string; order_id: string | null; amount: IDR; captured_at: ISODateTime | null }[];
  payments_checked: number;
}

export interface VoucherCheck {
  code: string;
  valid: boolean;
  failed_condition: VoucherCondition | null;
  conditions: VoucherConditionResult[];
}

// ------------------------------------------------------------------------------------------------
// Assist, audit, agents, refunds
// ------------------------------------------------------------------------------------------------
export interface AssistResponse {
  summary: CaseSummary;
  suggested_reply: string;
  next_action: string;
  sentiment: Sentiment;
  knowledge: Citation[];
  generated_by: 'template' | 'gemini' | (string & {});
  case_reference: string | null;
}

export interface AuditEntry {
  id: string;
  at: ISODateTime;
  actor_type: 'customer' | 'ai' | 'agent' | 'system' | (string & {});
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  order_id: string | null;
  amount: IDR | null;
  reason: string | null;
  policy_version: string | null;
  result: 'success' | 'denied' | 'failed' | 'duplicate' | 'rejected' | (string & {});
  idempotency_key: string | null;
  authorization: {
    actor_type: string;
    role: string | null;
    permission: string | null;
    decision: 'allowed' | 'denied';
    limit: IDR | null;
  } | null;
}

export interface AgentSummary {
  id: string;
  name: string;
  role: 'CUSTOMER_SERVICE_AGENT' | 'SUPERVISOR';
}

export interface PendingRefund {
  refund_id: string;
  order_id: string;
  customer_id: string;
  amount: IDR;
  reason_code: RefundReasonCode;
  requested_by: string | null;
  conversation_id: string | null;
  created_at: ISODateTime;
}

// ------------------------------------------------------------------------------------------------
// Customer 360 and order detail
// ------------------------------------------------------------------------------------------------
export interface CustomerProfile {
  customer: {
    id: string;
    name: string;
    email: string;
    phone: string;
    pii_masked: boolean;
    account_status: AccountStatus | (string & {});
    tier: string;
    city: string;
    member_since: ISODateTime;
    language: Language;
  };
  stats: { order_count: number; refunds_30d: number; refund_amount_30d: IDR; open_cases: number };
  recent_orders: { order_id: string; merchant: string; status: OrderStatus; total: IDR; placed_at: ISODateTime }[];
  refunds: {
    refund_id: string;
    order_id: string;
    amount: IDR;
    status: RefundStatus;
    reason_code: RefundReasonCode;
    created_at: ISODateTime;
  }[];
  cases: {
    id: string;
    reference: string;
    status: CaseStatus;
    queue: CaseQueue;
    priority: Priority;
    created_at: ISODateTime;
    issue: string | null;
  }[];
  conversations: { id: string; status: ConversationStatus; intent: Intent | null; last_activity_at: ISODateTime }[];
  risk?: { disputes_90d: number; open_fraud_reviews: number; failed_payments_7d: number; account_age_days: number };
}

export interface OrderDetail {
  order_id: string;
  customer_id: string;
  status: OrderStatus;
  merchant: { id: string; name: string; city: string } | null;
  courier: { id: string; name: string; vehicle: string; plate: string; phone: string; rating: number } | null;
  items: { name: string; quantity: number; unit_price: IDR; notes: string | null }[];
  subtotal: IDR;
  delivery_fee: IDR;
  service_fee: IDR;
  discount: IDR;
  total: IDR;
  voucher_code: string | null;
  payment_method: string;
  placed_at: ISODateTime;
  eta_at: ISODateTime | null;
  delivered_at: ISODateTime | null;
  cancelled_at: ISODateTime | null;
  cancellation_reason: string | null;
  delivery_address: string;
  timeline: { at: ISODateTime; event: OrderEventType; description: string; actor: string }[];
  payments: PaymentRow[];
  refunds: {
    refund_id: string;
    amount: IDR;
    status: RefundStatus;
    reason_code: RefundReasonCode;
    requested_by_type: 'ai' | 'agent' | 'system' | 'supervisor' | (string & {});
    policy_version: string | null;
    created_at: ISODateTime;
  }[];
  delivery_evidence: {
    photo_available: boolean;
    photo_ref: string | null;
    distance_from_address_m: number | null;
    recipient_confirmed: boolean;
    courier_note: string | null;
    recorded_at: ISODateTime;
  } | null;
}

export type { RefundReason };
