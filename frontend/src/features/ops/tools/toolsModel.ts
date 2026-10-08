/**
 * Tool catalog helpers: grouping by risk, search, the roles holding a permission, and argument constraints.
 * No React; unit tested.
 */
import type { Permission, StaffRole } from '../../../lib/api';
import { ROLE_PERMISSIONS, STAFF_ROLES } from '../../../lib/auth';
import type { JsonSchemaProperty, ToolDescriptor, ToolRiskLevel } from '../types';

/** Financial first, then write, then read (contract 5.4). */
export const RISK_ORDER: readonly ToolRiskLevel[] = ['financial', 'write', 'read'];

/**
 * Tools staff can run from the CRM "actions" endpoint (services/crm.py:21-23). `describe()` does not expose this
 * set, so it is hard-coded here as the contract says (4.4).
 */
export const CRM_ACTION_TOOLS: ReadonlySet<string> = new Set([
  'cancel_order',
  'create_refund_request',
  'approve_refund',
  'create_compensation',
  'reverse_duplicate_payment',
  'check_refund_eligibility',
  'check_cancellation',
  'get_delivery_tracking',
  'get_payment',
  'verify_duplicate_payment',
  'check_voucher',
]);

/**
 * Default refund limits (backend config.py and the active rule sets: refund 3.1 for Belanja, refund_food 2.0 for
 * Makanan), in IDR. The AI limit is the lower of the rule set's auto-approve amount and the configured AI limit.
 */
export const REFUND_LIMITS = {
  aiAutoRefund: 150_000,
  aiAutoRefundFood: 75_000,
  agent: 500_000,
  supervisor: 10_000_000,
  highValueMarket: 2_000_000,
  highValueFood: 500_000,
  compensationMin: 1_000,
  compensationMax: 200_000,
} as const;

export type RiskFilter = ToolRiskLevel | 'all';

export interface ToolGroup {
  risk: ToolRiskLevel;
  tools: ToolDescriptor[];
}

/** Name, the server's description and the translated one (`describe`, when the UI has it) are searched. */
export function matchesSearch(tool: ToolDescriptor, q: string, describe?: (tool: ToolDescriptor) => string | null): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  // "create refund" also finds create_refund_request.
  const name = tool.name.toLowerCase();
  return (
    name.includes(needle) ||
    name.replace(/_/g, ' ').includes(needle) ||
    tool.description.toLowerCase().includes(needle) ||
    !!describe?.(tool)?.toLowerCase().includes(needle)
  );
}

/** Groups in risk order (registry order inside a group), filtered by risk and search; empty groups dropped. */
export function groupTools(
  tools: readonly ToolDescriptor[],
  risk: RiskFilter,
  q: string,
  describe?: (tool: ToolDescriptor) => string | null,
): ToolGroup[] {
  return RISK_ORDER.filter((r) => risk === 'all' || r === risk)
    .map((r) => ({ risk: r, tools: tools.filter((tool) => tool.risk_level === r && matchesSearch(tool, q, describe)) }))
    .filter((g) => g.tools.length > 0);
}

/** Staff roles that hold `permission` in the role matrix (contract/auth.md 3). */
export function rolesWithPermission(permission: Permission): StaffRole[] {
  return STAFF_ROLES.filter((role) => ROLE_PERMISSIONS[role].includes(permission));
}

export type Constraint =
  | { kind: 'maxLength'; n: number }
  | { kind: 'range'; min: number; max: number }
  | { kind: 'min'; min: number }
  | { kind: 'max'; max: number }
  | { kind: 'maxItems'; n: number };

export function constraintsOf(prop: JsonSchemaProperty): Constraint[] {
  const out: Constraint[] = [];
  if (typeof prop.maxLength === 'number') out.push({ kind: 'maxLength', n: prop.maxLength });
  const hasMin = typeof prop.minimum === 'number';
  const hasMax = typeof prop.maximum === 'number';
  if (hasMin && hasMax) out.push({ kind: 'range', min: prop.minimum as number, max: prop.maximum as number });
  else if (hasMin) out.push({ kind: 'min', min: prop.minimum as number });
  else if (hasMax) out.push({ kind: 'max', max: prop.maximum as number });
  if (typeof prop.maxItems === 'number') out.push({ kind: 'maxItems', n: prop.maxItems });
  return out;
}

/** Arguments in schema order with their required flag (required ones first, keeping schema order). */
export function argumentsOf(tool: ToolDescriptor): { name: string; prop: JsonSchemaProperty; required: boolean }[] {
  const required = new Set(tool.input_schema.required ?? []);
  const args = Object.entries(tool.input_schema.properties ?? {}).map(([name, prop]) => ({ name, prop, required: required.has(name) }));
  return [...args.filter((a) => a.required), ...args.filter((a) => !a.required)];
}
