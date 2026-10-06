/**
 * App-level pieces feature code may use (features must not edit files in app/).
 * Do not import the router from here (it imports the features).
 */
export { RequireAuth, RequireStaff, RequireCustomer, RequirePermission } from './guards';
export { NotFoundContent, ForbiddenContent, RouteErrorContent } from './pages/StatusPages';
export { useSetNavBadge, type NavBadgeHook, type NavBadgeValue, type NavBadgeInfo } from './shell/navBadges';
export { useStaffShellLayout, type StaffShellLayout } from './shell/shellLayout';
export { SettingsMenu } from './shell/SettingsMenu';
export { ConnectionIndicator } from './shell/ConnectionIndicator';
