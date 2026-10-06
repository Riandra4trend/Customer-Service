import type { AgentToolName, Permission } from '../../../lib/api';
import type { IconName } from '../../../ui';
import type { ConversationPermissions } from '../types';

/** check_voucher is left out on purpose: it cannot succeed for staff callers (contract Q1). */
export type ToolName = Exclude<AgentToolName, 'check_voucher'>;

export interface ToolSpec {
  name: ToolName;
  kind: 'check' | 'change';
  icon: IconName;
  /** Visible only when this is true for the signed-in user (hide what a role cannot run). */
  allowed: (can: ConversationPermissions, has: (p: Permission) => boolean) => boolean;
}

export const TOOL_SPECS: readonly ToolSpec[] = [
  { name: 'check_refund_eligibility', kind: 'check', icon: 'receipt', allowed: (_c, has) => has('order:read') },
  { name: 'check_cancellation', kind: 'check', icon: 'bag', allowed: (_c, has) => has('order:read') },
  { name: 'get_delivery_tracking', kind: 'check', icon: 'truck', allowed: (_c, has) => has('order:read') },
  { name: 'get_payment', kind: 'check', icon: 'receipt', allowed: (_c, has) => has('order:read') },
  { name: 'verify_duplicate_payment', kind: 'check', icon: 'search', allowed: (_c, has) => has('order:read') },
  { name: 'create_refund_request', kind: 'change', icon: 'receipt', allowed: (can) => can.refund },
  { name: 'cancel_order', kind: 'change', icon: 'close', allowed: (can) => can.cancel },
  { name: 'reverse_duplicate_payment', kind: 'change', icon: 'refresh', allowed: (can) => can.refund },
  { name: 'approve_refund', kind: 'change', icon: 'check', allowed: (can) => can.approve_refund },
  { name: 'create_compensation', kind: 'change', icon: 'ticket', allowed: (can) => can.compensate },
];
