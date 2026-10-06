import { Route, Routes } from 'react-router';
import { NotFoundContent, RequirePermission } from '../../app';
import { ApprovalsPage } from './approvals/ApprovalsPage';
import { QueuePage } from './queue/QueuePage';
import { ConversationWorkspace } from './workspace/ConversationWorkspace';

/**
 * Everything under /crm/* (inside <StaffShell>, guarded by crm:read):
 *   /crm                    queue (filters, search, live SLA countdowns)
 *   /crm/c/:conversationId  conversation workspace (transcript, case, customer 360, AI assist, tools, history)
 *   /crm/approvals          pending refund approvals (refund:approve; 403 content for others)
 */
export function CrmRoutes() {
  return (
    <Routes>
      <Route index element={<QueuePage />} />
      <Route path="c/:conversationId" element={<ConversationWorkspace />} />
      <Route
        path="approvals"
        element={
          <RequirePermission anyOf={['refund:approve']}>
            <ApprovalsPage />
          </RequirePermission>
        }
      />
      <Route path="*" element={<NotFoundContent />} />
    </Routes>
  );
}
