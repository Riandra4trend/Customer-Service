import { Route, Routes } from 'react-router';
import { NotFoundContent } from '../../app/pages/StatusPages';
import { ComplaintPage } from './complaint/ComplaintPage';
import { OrderDetailPage } from './OrderDetailPage';
import { OrdersPage } from './OrdersPage';

/**
 * Customer orders, mounted at /orders/* inside <CustomerShell>:
 *   /orders                       list (?v=MARKET|FOOD&tab=<OrderTab>&q=)
 *   /orders/:orderId              detail (polls while the order moves)
 *   /orders/:orderId/complaint    complaint wizard (?reason=<RefundReason> preselects a reason)
 */
export function OrdersRoutes() {
  return (
    <Routes>
      <Route index element={<OrdersPage />} />
      <Route path=":orderId" element={<OrderDetailPage />} />
      <Route path=":orderId/complaint" element={<ComplaintPage />} />
      <Route path="*" element={<NotFoundContent />} />
    </Routes>
  );
}
