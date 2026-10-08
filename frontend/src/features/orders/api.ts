/**
 * Customer shop REST layer (/api/shop, api-core + api-commerce handoffs): typed fetchers, the query-key factory
 * and the query/mutation hooks used by Beranda, Pesanan, Komplain, Akun and the shell badges. The commerce
 * pages (catalog, cart, checkout) add their own fetchers next to theirs and invalidate `shopKeys.all` after a
 * checkout so every list here refreshes.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, isApiError } from '../../lib/api';
import type {
  OrderDetail,
  OrderListResponse,
  OrderStatus,
  OrderTab,
  ShopClaimsResponse,
  ShopProfile,
  ShopVouchersResponse,
  Vertical,
  VerticalFilter,
} from '../../lib/api/types';

export const shopKeys = {
  all: ['shop'] as const,
  orders: () => ['shop', 'orders'] as const,
  orderList: (params: { tab: OrderTab; vertical: VerticalFilter; q: string; limit: number }) => ['shop', 'orders', 'list', params] as const,
  order: (orderId: string) => ['shop', 'orders', 'detail', orderId.toUpperCase()] as const,
  claims: () => ['shop', 'claims'] as const,
  profile: () => ['shop', 'profile'] as const,
  vouchers: (vertical: Vertical | 'all') => ['shop', 'vouchers', vertical] as const,
};

/** Statuses the simulator / seller / restaurant still moves: detail polls fast while one of these. */
export const LIVE_ORDER_STATUSES: readonly OrderStatus[] = ['AWAITING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED'];

const LIST_POLL_MS = 20_000;
const DETAIL_POLL_MS = 5_000;

export interface OrderListParams {
  tab?: OrderTab;
  vertical?: VerticalFilter;
  q?: string;
  limit?: number;
  cursor?: string | null;
}

export function fetchOrders(params: OrderListParams, signal?: AbortSignal): Promise<OrderListResponse> {
  return apiFetch<OrderListResponse>('/api/shop/orders', {
    query: {
      tab: params.tab ?? 'all',
      vertical: params.vertical ?? 'all',
      q: params.q?.trim() || undefined,
      limit: params.limit ?? 20,
      cursor: params.cursor || undefined,
    },
    signal,
  });
}

export function fetchOrder(orderId: string, signal?: AbortSignal): Promise<OrderDetail> {
  return apiFetch<OrderDetail>(`/api/shop/orders/${encodeURIComponent(orderId)}`, { signal });
}

export type OrderActionKind = 'confirm' | 'pay' | 'cancel' | 'advance';

export function postOrderAction(orderId: string, kind: OrderActionKind, body?: { reason?: string }): Promise<OrderDetail> {
  return apiFetch<OrderDetail>(`/api/shop/orders/${encodeURIComponent(orderId)}/${kind}`, { method: 'POST', json: body ?? {} });
}

/**
 * Orders of one tab / vertical / search, newest first, with cursor paging ("Muat lebih banyak") and the per-tab
 * counts of the first page. Polls every 20 s while the page is visible (simulated orders move by themselves).
 */
export function useOrderList(params: { tab: OrderTab; vertical: VerticalFilter; q: string; limit?: number }, options: { enabled?: boolean } = {}) {
  const key = { tab: params.tab, vertical: params.vertical, q: params.q.trim(), limit: params.limit ?? 10 };
  return useInfiniteQuery({
    queryKey: shopKeys.orderList(key),
    queryFn: ({ pageParam, signal }) => fetchOrders({ ...key, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    refetchInterval: LIST_POLL_MS,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
    enabled: options.enabled ?? true,
  });
}

/** Order detail; polls every 5 s while the order still moves (payment, restaurant/seller, courier/driver). */
export function useOrderDetail(orderId: string | null | undefined) {
  return useQuery({
    queryKey: shopKeys.order(orderId ?? ''),
    queryFn: ({ signal }) => fetchOrder(orderId ?? '', signal),
    enabled: !!orderId,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status && LIVE_ORDER_STATUSES.includes(status) ? DETAIL_POLL_MS : false;
    },
    refetchIntervalInBackground: false,
  });
}

/** POST confirm / pay / cancel / advance: the answer is the fresh detail; every shop list refetches. */
export function useOrderAction(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { kind: OrderActionKind; reason?: string }) => postOrderAction(orderId, vars.kind, vars.reason ? { reason: vars.reason } : undefined),
    onSuccess: (detail) => {
      queryClient.setQueryData(shopKeys.order(detail.order_id), detail);
      void queryClient.invalidateQueries({ queryKey: shopKeys.all });
    },
    // The dialogs show the error inline (ConfirmDialog) and the pages decide what a 409 means.
    meta: { silentError: true },
  });
}

export function useClaims(options: { enabled?: boolean; poll?: boolean } = {}) {
  return useQuery({
    queryKey: shopKeys.claims(),
    queryFn: ({ signal }) => apiFetch<ShopClaimsResponse>('/api/shop/claims', { query: { limit: 100 }, signal }),
    enabled: options.enabled ?? true,
    refetchInterval: options.poll ? LIST_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

export function useProfile(options: { refetchInterval?: number | false } = {}) {
  return useQuery({
    queryKey: shopKeys.profile(),
    queryFn: ({ signal }) => apiFetch<ShopProfile>('/api/shop/profile', { signal }),
    staleTime: 30_000,
    refetchInterval: options.refetchInterval ?? false,
    refetchIntervalInBackground: false,
  });
}

/**
 * Vouchers the customer can see now (api-commerce). Resolves to null when the endpoint is not deployed (404/405),
 * so the promo strip simply hides on an older backend.
 */
export function useVouchers(vertical: Vertical | 'all' = 'all') {
  return useQuery({
    queryKey: shopKeys.vouchers(vertical),
    queryFn: async ({ signal }): Promise<ShopVouchersResponse | null> => {
      try {
        return await apiFetch<ShopVouchersResponse>('/api/shop/vouchers', { query: { vertical: vertical === 'all' ? undefined : vertical }, signal });
      } catch (error) {
        if (isApiError(error) && (error.status === 404 || error.status === 405)) return null;
        throw error;
      }
    },
    staleTime: 60_000,
  });
}
