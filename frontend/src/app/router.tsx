import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, type RouteObject } from 'react-router';
import { commonMessages } from '../lib/i18n/common';
import { useT } from '../lib/i18n/I18nProvider';
import { Spinner } from '../ui';
import { RequireAuth, RequireCustomer, RequirePermission, RequireStaff } from './guards';
import { LoginPage } from './pages/login/LoginPage';
import { NotFoundPage, RouteErrorBoundary, RouteErrorContent } from './pages/StatusPages';
import { CustomerShell } from './shell/CustomerShell';
import { StaffShell } from './shell/StaffShell';

// Each feature (and the markdown-heavy knowledge viewer) is its own chunk.
const HomeRoute = lazy(() => import('../features/home').then((m) => ({ default: m.HomeRoute })));
const OrdersRoutes = lazy(() => import('../features/orders').then((m) => ({ default: m.OrdersRoutes })));
const ClaimsRoute = lazy(() => import('../features/claims').then((m) => ({ default: m.ClaimsRoute })));
const AccountRoute = lazy(() => import('../features/account').then((m) => ({ default: m.AccountRoute })));
const ChatRoute = lazy(() => import('../features/chat').then((m) => ({ default: m.ChatRoute })));
// Commerce (catalog, cart, checkout): one chunk; features/commerce/index.tsx owns everything below these paths.
const ShopRoutes = lazy(() => import('../features/commerce').then((m) => ({ default: m.ShopRoutes })));
const FoodRoutes = lazy(() => import('../features/commerce').then((m) => ({ default: m.FoodRoutes })));
const CartRoute = lazy(() => import('../features/commerce').then((m) => ({ default: m.CartRoute })));
const CheckoutRoute = lazy(() => import('../features/commerce').then((m) => ({ default: m.CheckoutRoute })));
const CrmRoutes = lazy(() => import('../features/crm').then((m) => ({ default: m.CrmRoutes })));
const CmsRoutes = lazy(() => import('../features/cms').then((m) => ({ default: m.CmsRoutes })));
const OpsRoutes = lazy(() => import('../features/ops').then((m) => ({ default: m.OpsRoutes })));
const KnowledgeViewerPage = lazy(() => import('./pages/KnowledgeViewerPage').then((m) => ({ default: m.KnowledgeViewerPage })));
// Development only: shared overlays and realtime hooks on one page for the foundation e2e (never in a build).
const UiHarnessPage = import.meta.env.DEV ? lazy(() => import('./pages/dev/UiHarnessPage').then((m) => ({ default: m.UiHarnessPage }))) : null;

function RouteLoading() {
  const t = useT(commonMessages);
  return (
    <div aria-busy="true" style={{ display: 'grid', placeItems: 'center', flex: 1, minHeight: 240 }}>
      <Spinner size={24} label={t('state.loading')} />
    </div>
  );
}

function Lazy({ children }: { children: ReactNode }) {
  return <Suspense fallback={<RouteLoading />}>{children}</Suspense>;
}

/**
 * Route map. Features own everything below their prefix through descendant <Routes> in their index.tsx.
 *   /login                  LoginPage (redirects home when already signed in)
 *   Customer app (CUSTOMER, inside CustomerShell; staff are redirected to their landing page):
 *   /                       Beranda (features/home)
 *   /shop/*                 Belanja: /shop, /shop/store/:merchantId, /shop/product/:productId (features/commerce ShopRoutes)
 *   /food/*                 Makanan: /food, /food/restaurant/:merchantId, /food/checkout (features/commerce FoodRoutes)
 *   /cart                   Keranjang (features/commerce CartRoute)
 *   /checkout               marketplace checkout (features/commerce CheckoutRoute)
 *   /orders/*               Pesanan: /orders, /orders/:orderId, /orders/:orderId/complaint (features/orders)
 *   /claims                 Komplain (features/claims)
 *   /help                   Bantuan, the AI help chat; ?order=<id>[&topic=cancel|status] and ?conversation=<id> (features/chat)
 *   /account                Akun (features/account)
 *   Staff:
 *   /crm/*                  crm:read
 *   /cms/*                  knowledge:read
 *   /ops/*                  metrics:read or audit:read
 *   /knowledge/:versionId   public knowledge viewer (any signed-in user), #chunk_id highlights a section
 *   /__dev/ui               development builds only: shared overlays + realtime hooks (foundation e2e)
 *   *                       404
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    errorElement: <RouteErrorBoundary />,
    children: [
      { path: 'login', element: <LoginPage /> },
      {
        element: <RequireAuth />,
        children: [
          {
            element: (
              <RequireCustomer>
                <CustomerShell />
              </RequireCustomer>
            ),
            children: [
              { index: true, element: <Lazy><HomeRoute /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'shop/*', element: <Lazy><ShopRoutes /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'food/*', element: <Lazy><FoodRoutes /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'cart', element: <Lazy><CartRoute /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'checkout', element: <Lazy><CheckoutRoute /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'orders/*', element: <Lazy><OrdersRoutes /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'claims', element: <Lazy><ClaimsRoute /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'help', element: <Lazy><ChatRoute /></Lazy>, errorElement: <RouteErrorContent /> },
              { path: 'account', element: <Lazy><AccountRoute /></Lazy>, errorElement: <RouteErrorContent /> },
            ],
          },
          {
            element: (
              <RequireStaff>
                <StaffShell />
              </RequireStaff>
            ),
            children: [
              {
                path: 'crm/*',
                element: (
                  <RequirePermission anyOf={['crm:read']}>
                    <Lazy>
                      <CrmRoutes />
                    </Lazy>
                  </RequirePermission>
                ),
                errorElement: <RouteErrorContent />,
              },
              {
                path: 'cms/*',
                element: (
                  <RequirePermission anyOf={['knowledge:read']}>
                    <Lazy>
                      <CmsRoutes />
                    </Lazy>
                  </RequirePermission>
                ),
                errorElement: <RouteErrorContent />,
              },
              {
                path: 'ops/*',
                element: (
                  <RequirePermission anyOf={['metrics:read', 'audit:read']}>
                    <Lazy>
                      <OpsRoutes />
                    </Lazy>
                  </RequirePermission>
                ),
                errorElement: <RouteErrorContent />,
              },
            ],
          },
          {
            path: 'knowledge/:versionId',
            element: (
              <Lazy>
                <KnowledgeViewerPage />
              </Lazy>
            ),
          },
        ],
      },
      ...(UiHarnessPage
        ? [
            {
              path: '__dev/ui',
              element: (
                <Lazy>
                  <UiHarnessPage />
                </Lazy>
              ),
            },
          ]
        : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
