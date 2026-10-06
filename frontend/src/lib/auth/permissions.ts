import type { AuthUser, Permission, Role, StaffRole } from '../api/types';

/** Exact `permissions` arrays per role (contract/auth.md section 3, app/core/rbac.py). */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  ADMIN: [
    'audit:read',
    'case:resolve',
    'claim:decide',
    'compensation:approve',
    'crm:assign',
    'crm:read',
    'crm:reply',
    'crm:takeover',
    'customer:pii',
    'customer:read',
    'knowledge:approve',
    'knowledge:archive',
    'knowledge:edit',
    'knowledge:publish',
    'knowledge:read',
    'knowledge:reindex',
    'knowledge:upload',
    'metrics:read',
    'order:cancel',
    'order:read',
    'policy_rules:manage',
    'refund:approve',
    'refund:create',
    'risk:view',
    'users:manage',
  ],
  KNOWLEDGE_MANAGER: [
    'knowledge:archive',
    'knowledge:edit',
    'knowledge:publish',
    'knowledge:read',
    'knowledge:reindex',
    'knowledge:upload',
    'policy_rules:manage',
  ],
  SUPERVISOR: [
    'audit:read',
    'case:resolve',
    'claim:decide',
    'compensation:approve',
    'crm:assign',
    'crm:read',
    'crm:reply',
    'crm:takeover',
    'customer:pii',
    'customer:read',
    'knowledge:approve',
    'knowledge:read',
    'metrics:read',
    'order:cancel',
    'order:read',
    'refund:approve',
    'refund:create',
    'risk:view',
  ],
  CUSTOMER_SERVICE_AGENT: [
    'case:resolve',
    'crm:read',
    'crm:reply',
    'crm:takeover',
    'customer:read',
    'knowledge:read',
    'order:cancel',
    'order:read',
    'refund:create',
  ],
  VIEWER: ['crm:read', 'customer:read', 'knowledge:read', 'order:read'],
  CUSTOMER: ['chat:use'],
};

export const STAFF_ROLES: readonly StaffRole[] = [
  'ADMIN',
  'KNOWLEDGE_MANAGER',
  'SUPERVISOR',
  'CUSTOMER_SERVICE_AGENT',
  'VIEWER',
];

export function isStaffRole(role: Role): role is StaffRole {
  return role !== 'CUSTOMER';
}

/**
 * Permissions of a user: the server's `permissions` array (authoritative, contract says gate on it),
 * falling back to the role matrix when the array is missing.
 */
export function permissionsOf(user: Pick<AuthUser, 'role' | 'permissions'> | null | undefined): readonly Permission[] {
  if (!user) return [];
  return user.permissions && user.permissions.length > 0 ? user.permissions : (ROLE_PERMISSIONS[user.role] ?? []);
}

export function hasPermission(
  user: Pick<AuthUser, 'role' | 'permissions'> | null | undefined,
  permission: Permission,
): boolean {
  return permissionsOf(user).includes(permission);
}

export function hasAnyPermission(
  user: Pick<AuthUser, 'role' | 'permissions'> | null | undefined,
  permissions: readonly Permission[],
): boolean {
  const own = permissionsOf(user);
  return permissions.some((p) => own.includes(p));
}

/** Staff areas and the permissions that open them, in landing-page priority order. */
export const STAFF_AREAS = [
  { area: 'crm', path: '/crm', anyOf: ['crm:read'] },
  { area: 'cms', path: '/cms', anyOf: ['knowledge:read'] },
  { area: 'ops', path: '/ops', anyOf: ['metrics:read', 'audit:read'] },
] as const satisfies readonly { area: string; path: string; anyOf: readonly Permission[] }[];

export type StaffArea = (typeof STAFF_AREAS)[number]['area'];

/**
 * Landing page: CUSTOMER -> "/", staff -> first area they can use (CRM, then CMS, then Ops).
 * Accepts a role (uses the matrix) or a user (uses the server permissions).
 */
export function homePathFor(roleOrUser: Role | Pick<AuthUser, 'role' | 'permissions'>): string {
  const user = typeof roleOrUser === 'string' ? { role: roleOrUser, permissions: [...ROLE_PERMISSIONS[roleOrUser]] } : roleOrUser;
  if (user.role === 'CUSTOMER') return '/';
  const first = STAFF_AREAS.find((a) => hasAnyPermission(user, a.anyOf));
  return first ? first.path : '/cms';
}

/** Whether `path` (pathname, optionally with search/hash) is a page this user may open (used for `?next=`). */
export function canAccessPath(user: Pick<AuthUser, 'role' | 'permissions'>, path: string): boolean {
  const pathname = path.split(/[?#]/)[0] ?? '/';
  if (pathname.startsWith('/knowledge/')) return true;
  if (pathname === '/' || pathname === '') return user.role === 'CUSTOMER';
  const area = STAFF_AREAS.find((a) => pathname === a.path || pathname.startsWith(`${a.path}/`));
  if (!area) return false;
  return isStaffRole(user.role) && hasAnyPermission(user, area.anyOf);
}

/** A safe in-app redirect target from `?next=` (relative path only, never protocol-relative). */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  if (next.startsWith('/login')) return null;
  return next;
}
