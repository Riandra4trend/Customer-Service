/**
 * Ops payloads, typed from contract/ops.md (backend/app/api/ops.py). Field names are the backend's.
 */
import type { Intent, Permission } from '../../lib/api';

export type IntentKey = Intent | 'UNKNOWN';
export type AgentRunOutcome = 'answered' | 'action' | 'needs_info' | 'escalated' | 'failed';
export type OutcomeKey = AgentRunOutcome | 'unknown';
export type AssistAction = 'generated' | 'accepted' | 'edited' | 'regenerated' | 'ignored';
export type LlmProviderName = 'gemini' | 'local';
export type OcrProviderName = 'gemini' | 'tesseract' | 'none';
export type VectorBackend = 'memory' | 'pgvector';
export type DatabaseKind = 'sqlite' | 'postgresql';
export type EventBusKind = 'redis' | 'memory';
export type AppEnv = 'development' | 'test' | 'production';

export type ToolRiskLevel = 'read' | 'write' | 'financial';
export type ToolActor = 'ai' | 'agent';

export type AuditActorType = 'customer' | 'ai' | 'agent' | 'system';
export type AuditResult = 'success' | 'denied' | 'rejected' | 'failed' | 'duplicate';

/** The window buttons of the dashboard, in hours (contract 5.2). */
export const WINDOW_HOURS = [1, 24, 168, 720] as const;
export type WindowHours = (typeof WINDOW_HOURS)[number];

export interface ConversationMetrics {
  total: number;
  ai_resolved: number;
  human_escalated: number;
  automation_rate: number | null;
  escalation_rate: number | null;
}

export interface CaseMetrics {
  open: number;
  sla_breached: number;
  resolved: number;
  avg_resolution_min: number | null;
  median_first_response_min: number | null;
}

export interface AiMetrics {
  turns: number;
  avg_latency_ms: number | null;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
  p50_first_token_ms: number | null;
  avg_llm_ms: number | null;
  avg_retrieval_ms: number | null;
  avg_tool_ms: number | null;
  llm_calls: number;
  gemini_errors: number;
  fallback_turns: number;
  failed_turns: number;
  input_tokens: number;
  output_tokens: number;
  est_cost_usd: number;
  provider: LlmProviderName | (string & {});
  model: string;
}

export interface RefundMetrics {
  count: number;
  completed: number;
  pending_approval: number;
  amount_completed: number;
  by_ai: number;
}

export interface ToolUsageRow {
  tool: string;
  calls: number;
  errors: number;
  denied: number;
  avg_ms: number;
}

export interface ToolMetrics {
  failed_calls: number;
  denied_calls: number;
  by_tool: ToolUsageRow[];
}

export interface RagMetrics {
  queries: number;
  failures: number;
  empty_results: number;
  avg_latency_ms: number;
  avg_top_score: number;
}

export interface RealtimeMetrics {
  ws_customer: number;
  ws_staff: number;
}

export type AssistCounts = Partial<Record<AssistAction, number>>;
export type IntentCounts = Partial<Record<IntentKey | (string & {}), number>>;
export type OutcomeCounts = Partial<Record<OutcomeKey | (string & {}), number>>;

export interface SeriesBucket {
  t: string;
  turns: number;
  escalated: number;
  avg_latency_ms: number;
}

/** A slot of the gap-filled series (contract 4.2): empty slots have no latency. */
export interface SeriesSlot {
  t: number;
  turns: number;
  escalated: number;
  avg_latency_ms: number | null;
}

export interface OpsMetrics {
  window_hours: number;
  conversations: ConversationMetrics;
  cases: CaseMetrics;
  ai: AiMetrics;
  refunds: RefundMetrics;
  tools: ToolMetrics;
  rag: RagMetrics;
  realtime: RealtimeMetrics;
  assist: AssistCounts;
  intents: IntentCounts;
  outcomes: OutcomeCounts;
  series: SeriesBucket[];
}

export interface ToolAuthorization {
  actor_type: 'ai' | 'agent';
  role: string | null;
  permission: Permission | null;
  decision: 'allowed' | 'denied';
  limit: number | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  actor_type: AuditActorType | (string & {});
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  conversation_id: string | null;
  case_id: string | null;
  order_id: string | null;
  amount: number | null;
  reason: string | null;
  policy_version: string | null;
  authorization: ToolAuthorization | null;
  result: AuditResult | (string & {});
  idempotency_key: string | null;
  request_id: string | null;
  details: Record<string, unknown>;
}

export interface AuditLogResponse {
  entries: AuditEntry[];
}

export interface AuditQuery {
  action?: string;
  actor_type?: AuditActorType;
  order_id?: string;
  limit: number;
}

export type JsonSchemaType = 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';

export interface JsonSchemaProperty {
  type: JsonSchemaType | (string & {});
  description?: string;
  maxLength?: number;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  items?: { type: JsonSchemaType | (string & {}) };
  maxItems?: number;
}

export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required: string[];
  additionalProperties: false;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  input_schema: ToolInputSchema;
  output_schema: Record<string, string>;
  risk_level: ToolRiskLevel;
  actors: ToolActor[];
  permission: Permission | null;
  idempotency: string;
  audited: boolean;
  llm_exposed: boolean;
}

export interface ToolCatalogResponse {
  tools: ToolDescriptor[];
}

export interface SystemInfo {
  env: AppEnv | (string & {});
  llm: { provider: LlmProviderName | (string & {}); model: string; available: boolean };
  embeddings: string;
  ocr: OcrProviderName | (string & {});
  vector_backend: VectorBackend | (string & {});
  database: DatabaseKind | (string & {});
  event_bus: EventBusKind | (string & {});
  knowledge_revision: number;
}

/** Subset of GET /api/crm/orders/{id} (contract/crm.md) that the audit log's order drawer shows. */
export interface OrderDetail {
  order_id: string;
  customer_id: string;
  status: string;
  merchant: { id: string; name: string; city: string } | null;
  items: { name: string; quantity: number; unit_price: number; notes: string | null }[];
  subtotal: number;
  delivery_fee: number;
  service_fee: number;
  discount: number;
  total: number;
  voucher_code: string | null;
  payment_method: string;
  placed_at: string;
  delivered_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  timeline: { at: string; event: string; description: string; actor: string }[];
  payments: { payment_id: string; amount: number; method: string; status: string; captured_at: string | null; refunded_amount: number }[];
  refunds: {
    refund_id: string;
    amount: number;
    status: string;
    reason_code: string;
    requested_by_type: string;
    policy_version: string | null;
    created_at: string;
  }[];
}
