/**
 * CRM-only API payloads (contract/crm.md section 2). Shared shapes (messages, events, statuses) come from
 * lib/api/types; field names are exactly as the backend serializes them. Fields added by later backend waves
 * (vertical, facets, drivers, claimed quantities) are optional so an older backend still type-checks: read them
 * defensively (a missing vertical means MARKET).
 */
import type {
  AgentToolName,
  CaseQueue,
  CaseStatus,
  ChatMessage,
  Citation,
  ConversationCsat,
  ConversationHandler,
  ConversationStatus,
  IDR,
  ISODateTime,
  Intent,
  Language,
  MerchantBadge,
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
  SlaState,
  ToolStatus,
  Vertical,
  VoucherCondition,
  VoucherConditionResult,
} from '../../lib/api';

// ------------------------------------------------------------------------------------------------
// Queue
// ------------------------------------------------------------------------------------------------
/** Legacy server views (api/crm.py QUEUE_FILTERS). Unknown values silently become "all". */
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

/**
 * Mutually exclusive views of the queue page (left rail / view select). Queue, priority and the rest are
 * refinements on top (see queue/filters.ts). `sla_breached` is `all` + the `sla=breached` refinement.
 */
export type QueueView = 'all' | 'waiting' | 'human_active' | 'ai_active' | 'resolved' | 'escalated' | 'sla_breached' | 'mine';

export type RiskLevel = 'low' | 'medium' | 'high';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED' | 'UNDER_REVIEW';
export type PaymentStatus = 'PENDING' | 'CAPTURED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED' | 'REVERSED' | 'VOIDED' | 'EXPIRED';
export type ManualResolutionCode = Exclude<ResolutionCode, 'RETURNED_TO_AI' | 'CUSTOMER_RETURNED_TO_AI' | 'CLAIM_REJECTED'>;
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
  /** Server SLA state at serialization time (the UI recomputes it live from sla_due_at). */
  sla_state?: SlaState;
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
  /** Vertical of the case's / conversation's order; null or "NONE" without an order (absent on older backends). */
  vertical?: Vertical | 'NONE' | null;
  assigned_agent_id: string | null;
  created_at: ISODateTime;
  last_activity_at: ISODateTime;
  last_message: string;
  sentiment: Sentiment | null;
  /** The customer's rating once the conversation is resolved (1..5). */
  csat_score?: number | null;
  case: CrmCase | null;
}

export interface QueueCounts {
  escalated: number;
  waiting: number;
  human_active: number;
  ai_active: number;
  sla_breached: number;
}

/** Option counts per refinement, over view + q + days BEFORE the refinements (so counts don't collapse). */
export interface QueueFacets {
  queue?: Record<string, number>;
  priority?: Record<string, number>;
  sla?: Record<string, number>;
  /** Keys: user ids, plus `unassigned` and `me`. */
  assignee?: Record<string, number>;
  case_status?: Record<string, number>;
  intent?: Record<string, number>;
  vertical?: Record<string, number>;
}

export interface QueueResponse {
  items: QueueItem[];
  counts: QueueCounts;
  filter: QueueFilter;
  /** Matches before the 200-row cap (absent on older backends: use items.length). */
  total?: number;
  facets?: QueueFacets;
  applied?: Record<string, unknown>;
  /** More than 2000 conversations in the window: only the most recent were considered. */
  truncated?: boolean;
}

/** GET /api/crm/queue query (CSV for multi-values, apiFetch cannot send arrays; undefined = not sent). */
export type QueueQuery = Partial<
  Record<'filter' | 'q' | 'queue' | 'priority' | 'sla' | 'assignee' | 'case_status' | 'intent' | 'vertical' | 'days', string>
>;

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
  /** The customer's rating of a resolved conversation (null until rated; absent on older backends). */
  csat?: ConversationCsat | null;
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

/** One claimed order line for the refund tools: `item_id` from the order detail, quantity <= claimable. */
export interface ToolClaimItem {
  item_id: string;
  quantity: number;
}

export type ToolArgs = Record<string, string | number | string[] | ToolClaimItem[] | undefined>;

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
  | 'EVIDENCE_REQUIRED'
  | 'LATE_SHIPMENT'
  | 'IN_TRANSIT'
  | 'ORDER_NOT_SHIPPED'
  | 'ORDER_COMPLETED'
  | 'CLAIM_LIMIT_REACHED'
  | 'ITEM_ALREADY_CLAIMED'
  | 'INVALID_QUANTITY'
  | 'ITEM_NOT_FOUND';

/** A line the policy can still refund (RefundDecision.facts.claimable_items). */
export interface ClaimableLine {
  item_id: string;
  name: string;
  variant: string | null;
  unit_price: IDR;
  purchased: number;
  claimed: number;
  claimable: number;
}

export interface RefundDecision {
  eligible: boolean;
  reason_code: string;
  decision_code: RefundDecisionCode | (string & {});
  max_amount: IDR;
  requires_human: boolean;
  requires_evidence: boolean;
  auto_approve_limit: IDR;
  refund_items: { item_id: string; name: string; variant?: string | null; quantity: number; unit_price?: IDR; amount: IDR }[];
  policy_version: string;
  policy_document: string | null;
  existing_refund: { refund_id: string; status: RefundStatus; amount: IDR; reason_code: string } | null;
  facts: {
    order_status: OrderStatus;
    order_total: IDR;
    high_value?: true;
    minutes_past_eta?: number;
    claimable_items?: ClaimableLine[];
    invalid_items?: { item_id: string; name: string; requested: number; purchased: number; claimable: number }[];
    already_claimed_items?: string[];
  };
  /** ISO end of this reason's claim window (DELIVERED orders). */
  claim_deadline?: string | null;
  photo_required_above?: IDR;
  /** high_value_order | above_ai_limit | late_shipment | severe_late */
  review_reason?: string | null;
  vertical?: Vertical;
}

export interface CancellationDecision {
  allowed: boolean;
  /** FREE_CANCELLATION | WITHIN_GRACE_PERIOD | SELLER_PROCESSING | RESTAURANT_PREPARING | NOT_CANCELLABLE_<STATUS> | ALREADY_CANCELLED */
  decision_code: string;
  refund_amount: IDR;
  policy_version: string;
  requires_human_if_insisted: boolean;
  order_status?: OrderStatus;
  refund_method?: RefundMethod | null;
  grace_ends_at?: ISODateTime | null;
  vertical?: Vertical;
}

export interface DeliveryTracking {
  order_id: string;
  vertical?: Vertical;
  status: OrderStatus;
  eta_at: ISODateTime | null;
  delivered_at: ISODateTime | null;
  delivery_address: string;
  /** MARKET: logistics company + service + tracking number (older backends sent vehicle/rating here). */
  courier: {
    name: string;
    service?: string | null;
    tracking_number?: string | null;
    vehicle?: string | null;
    rating?: number;
    phone?: string;
  } | null;
  /** FOOD: the driver (first name, vehicle, plate). */
  driver?: { name: string; vehicle: string | null; plate?: string | null; phone?: string } | null;
  tracking_number?: string | null;
  proof_of_delivery: 'photo' | 'none' | null;
  recipient_name?: string | null;
  courier_note: string | null;
  tracking?: { at: ISODateTime | null; event: OrderEventType; description: string }[];
  evidence?: { photo_ref: string | null; distance_from_address_m: number | null; recipient_confirmed: boolean };
}

export interface PaymentRow {
  payment_id: string;
  amount: IDR;
  method: string;
  status: PaymentStatus | (string & {});
  captured_at: ISODateTime | null;
  refunded_amount: IDR;
  va_number?: string | null;
}

export interface PaymentLookup {
  order_id: string;
  order_total: IDR;
  payment_method?: string;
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

/** A claimed line as stored on a refund. */
export interface RefundLine {
  item_id?: string;
  name: string;
  quantity: number;
  amount?: IDR;
}

export interface PendingRefund {
  refund_id: string;
  order_id: string;
  customer_id: string;
  customer_name?: string | null;
  amount: IDR;
  reason_code: RefundReasonCode;
  method?: RefundMethod | null;
  items?: RefundLine[];
  requested_by: string | null;
  requested_by_type?: string | null;
  policy_version?: string | null;
  conversation_id: string | null;
  case_reference?: string | null;
  created_at: ISODateTime;
}

// ------------------------------------------------------------------------------------------------
// Customer 360 and order detail
// ------------------------------------------------------------------------------------------------
export interface VerticalStats {
  order_count: number;
  delivered_count: number;
  refunds_30d: number;
  refund_amount_30d: IDR;
  claims_90d: number;
}

/** A food driver as staff see it (full name; the phone is masked without customer:pii). */
export interface StaffDriver {
  id?: string;
  name: string;
  vehicle: string | null;
  plate: string | null;
  city?: string | null;
  phone?: string | null;
  rating?: number | null;
}

export interface CustomerOrderRow {
  order_id: string;
  merchant: string;
  status: OrderStatus;
  total: IDR;
  placed_at: ISODateTime;
  /** Absent on older backends: treat as MARKET. */
  vertical?: Vertical;
  merchant_badge?: MerchantBadge | null;
  tracking_number?: string | null;
  cuisine?: string | null;
  eta_at?: ISODateTime | null;
  simulated?: boolean;
  item_count?: number;
  courier?: { name: string; service: string | null } | null;
  driver?: StaffDriver | null;
}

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
  stats: {
    order_count: number;
    refunds_30d: number;
    refund_amount_30d: IDR;
    open_cases: number;
    by_vertical?: Partial<Record<Vertical, VerticalStats>>;
  };
  recent_orders: CustomerOrderRow[];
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

export interface OrderItem {
  item_id?: string;
  position?: number;
  name: string;
  /** Chosen options: "Hitam, 42" or "Level 3, + Telur ceplok". */
  variant?: string | null;
  sku?: string | null;
  category?: string | null;
  product_id?: string | null;
  quantity: number;
  unit_price: IDR;
  amount?: IDR;
  /** Note for the restaurant / seller ("tanpa sambal"). */
  notes: string | null;
  /** Units already covered by claims (refunds). */
  claimed_quantity?: number;
}

export interface OrderDetail {
  order_id: string;
  customer_id: string;
  status: OrderStatus;
  /** Absent on older backends: treat as MARKET. */
  vertical?: Vertical;
  simulated?: boolean;
  merchant: {
    id: string;
    name: string;
    city: string;
    badge?: MerchantBadge | null;
    phone?: string | null;
    vertical?: Vertical;
    cuisine?: string | null;
    prep_minutes?: number | null;
    distance_km?: number | null;
    open_hours?: string | null;
  } | null;
  /** MARKET: the logistics company (kind LOGISTICS); FOOD orders carry the driver here too (kind DRIVER). */
  courier: {
    id: string;
    name: string;
    code?: string | null;
    service?: string | null;
    kind?: 'LOGISTICS' | 'DRIVER' | (string & {});
    vehicle?: string | null;
    plate?: string | null;
    phone?: string | null;
    rating?: number | null;
  } | null;
  /** FOOD: the assigned driver (null until assigned). */
  driver?: StaffDriver | null;
  tracking_number?: string | null;
  /** FOOD orders on their way: minutes until the ETA. */
  eta_minutes_remaining?: number | null;
  policy?: {
    refund: string;
    cancellation: string;
    claim_window_hours: Partial<Record<string, number>>;
    cancellation_decision: string;
  } | null;
  items: OrderItem[];
  subtotal: IDR;
  delivery_fee: IDR;
  service_fee: IDR;
  discount: IDR;
  shipping_discount?: IDR;
  total: IDR;
  voucher_code: string | null;
  payment_method: string;
  placed_at: ISODateTime;
  payment_due_at?: ISODateTime | null;
  shipped_at?: ISODateTime | null;
  eta_at: ISODateTime | null;
  delivered_at: ISODateTime | null;
  completed_at?: ISODateTime | null;
  cancelled_at: ISODateTime | null;
  cancellation_reason: string | null;
  delivery_address: string;
  notes?: string | null;
  timeline: { at: ISODateTime; event: OrderEventType; description: string; actor: string }[];
  payments: PaymentRow[];
  refunds: {
    refund_id: string;
    amount: IDR;
    status: RefundStatus;
    reason_code: RefundReasonCode;
    method?: RefundMethod | null;
    items?: RefundLine[];
    requested_by_type: 'ai' | 'agent' | 'system' | 'supervisor' | (string & {});
    policy_version: string | null;
    conversation_id?: string | null;
    created_at: ISODateTime;
    processed_at?: ISODateTime | null;
  }[];
  delivery_evidence: {
    photo_available: boolean;
    photo_ref: string | null;
    distance_from_address_m: number | null;
    recipient_confirmed: boolean;
    recipient_name?: string | null;
    courier_note: string | null;
    recorded_at: ISODateTime;
  } | null;
}

export type { RefundReason };
