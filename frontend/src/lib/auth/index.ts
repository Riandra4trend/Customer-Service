export { AuthProvider, useAuth, useCurrentUser, usePermission, type AuthContextValue } from './AuthProvider';
export {
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  STAFF_AREAS,
  isStaffRole,
  permissionsOf,
  hasPermission,
  hasAnyPermission,
  homePathFor,
  canAccessPath,
  safeNextPath,
  type StaffArea,
} from './permissions';
export { sessionStore, SessionStore, SESSION_STORAGE_KEY, type Session, type SignOutReason } from './session';
