import { Navigate, Route, Routes } from 'react-router';
import { NotFoundContent, RequirePermission } from '../../app';
import { useAuth } from '../../lib/auth';
import { AuditPage } from './audit/AuditPage';
import { DashboardPage } from './dashboard/DashboardPage';
import { SystemPage } from './system/SystemPage';
import { ToolsPage } from './tools/ToolsPage';

/**
 * Landing route of /ops: the dashboard for metrics:read, else the audit log for audit:read, else the tool
 * catalog (contract 5.1). The shell's guard already requires metrics:read or audit:read for /ops/*.
 */
function OpsIndex() {
  const { can } = useAuth();
  if (can('metrics:read')) return <DashboardPage />;
  if (can('audit:read')) return <Navigate to="audit" replace />;
  return <Navigate to="tools" replace />;
}

/**
 * Everything under /ops/* (inside <StaffShell>, guarded by metrics:read OR audit:read):
 *   /ops          operations dashboard (metrics:read)
 *   /ops/audit    audit log (audit:read)
 *   /ops/tools    tool catalog (any staff user who can open Ops)
 *   /ops/system   system configuration (any staff user who can open Ops)
 */
export function OpsRoutes() {
  return (
    <Routes>
      <Route index element={<OpsIndex />} />
      <Route
        path="audit"
        element={
          <RequirePermission anyOf={['audit:read']}>
            <AuditPage />
          </RequirePermission>
        }
      />
      <Route path="tools" element={<ToolsPage />} />
      <Route path="system" element={<SystemPage />} />
      <Route path="*" element={<NotFoundContent />} />
    </Routes>
  );
}
