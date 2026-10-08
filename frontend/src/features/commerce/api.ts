/**
 * Catalog (/api/catalog) and checkout (/api/shop/checkout) REST layer of the commerce pages (api-commerce
 * handoff sections 1 and 4): query keys, typed fetchers and hooks. Orders, vouchers and the profile come from
 * features/orders/api (`shopKeys`, `useVouchers`, `useProfile`).
 */
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, isApiError } from '../../lib/api';
import type {
  CatalogHome,
  CheckoutIn,
  CheckoutResult,
  ProductDetail,
  ProductListResponse,
  ProductSort,
  Quote,
  StoreDetail,
  StoreListResponse,
  StoreSort,
  Vertical,
} from '../../lib/api/types';
import { useLang } from '../../lib/i18n';
import { shopKeys } from '../orders/api';
import { requestIdFor, type RequestAttempt } from './logic';

export interface ProductQuery {
  vertical?: Vertical;
  q?: string;
  category?: string;
  merchantId?: string;
  sort?: ProductSort;
  minPrice?: number | null;
  maxPrice?: number | null;
  available?: boolean;
  limit?: number;
}

export interface StoreQuery {
  vertical?: Vertical;
  q?: string;
  category?: string;
  sort?: StoreSort;
  limit?: number;
}

export const catalogKeys = {
  all: ['catalog'] as const,
  home: (vertical: Vertical, lang: string) => ['catalog', 'home', vertical, lang] as const,
  products: (params: ProductQuery) => ['catalog', 'products', params] as const,
  stores: (params: StoreQuery) => ['catalog', 'stores', params] as const,
  store: (id: string) => ['catalog', 'store', id.toUpperCase()] as const,
  product: (id: string) => ['catalog', 'product', id.toUpperCase()] as const,
  suggest: (vertical: Vertical, q: string) => ['catalog', 'suggest', vertical, q.toLowerCase()] as const,
};

export const checkoutKeys = {
  all: ['checkout'] as const,
  quote: (body: CheckoutIn, lang: string) => ['checkout', 'quote', lang, body] as const,
};

const CATALOG_STALE_MS = 60_000;

/** Catalog lists: no retry on 4xx, keep the previous page list while a filter changes. */
function productQueryString(params: ProductQuery, offset: number) {
  return {
    vertical: params.vertical,
    q: params.q?.trim() || undefined,
    category: params.category || undefined,
    merchant_id: params.merchantId || undefined,
    sort: params.sort && params.sort !== 'popular' ? params.sort : undefined,
    min_price: params.minPrice ?? undefined,
    max_price: params.maxPrice ?? undefined,
    available: params.available ? true : undefined,
    limit: params.limit ?? 20,
    offset,
  };
}

export function fetchProducts(params: ProductQuery, offset = 0, signal?: AbortSignal): Promise<ProductListResponse> {
  return apiFetch<ProductListResponse>('/api/catalog/products', { query: productQueryString(params, offset), signal });
}

export function fetchStores(params: StoreQuery, offset = 0, signal?: AbortSignal): Promise<StoreListResponse> {
  return apiFetch<StoreListResponse>('/api/catalog/stores', {
    query: {
      vertical: params.vertical,
      q: params.q?.trim() || undefined,
      category: params.category || undefined,
      sort: params.sort && params.sort !== 'popular' ? params.sort : undefined,
      limit: params.limit ?? 20,
      offset,
    },
    signal,
  });
}

/** Belanja / Makanan home: categories (cuisine chips for food), featured, stores, promos. */
export function useCatalogHome(vertical: Vertical) {
  const { lang } = useLang();
  return useQuery({
    queryKey: catalogKeys.home(vertical, lang),
    queryFn: ({ signal }) => apiFetch<CatalogHome>('/api/catalog/home', { query: { vertical, lang }, signal }),
    staleTime: CATALOG_STALE_MS,
  });
}

/** Offset-paged products ("Muat lebih banyak" / infinite scroll). */
export function useProductList(params: ProductQuery, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: catalogKeys.products(params),
    queryFn: ({ pageParam, signal }) => fetchProducts(params, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.products.length, 0);
      return loaded < last.total && last.products.length > 0 ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
    staleTime: CATALOG_STALE_MS,
    enabled: options.enabled ?? true,
  });
}

/** Offset-paged stores / restaurants. */
export function useStoreList(params: StoreQuery, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: catalogKeys.stores(params),
    queryFn: ({ pageParam, signal }) => fetchStores(params, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.stores.length, 0);
      return loaded < last.total && last.stores.length > 0 ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
    staleTime: CATALOG_STALE_MS,
    enabled: options.enabled ?? true,
  });
}

export function useStoreDetail(merchantId: string | undefined) {
  return useQuery({
    queryKey: catalogKeys.store(merchantId ?? ''),
    queryFn: ({ signal }) => apiFetch<StoreDetail>(`/api/catalog/stores/${encodeURIComponent(merchantId ?? '')}`, { signal }),
    enabled: !!merchantId,
    staleTime: CATALOG_STALE_MS,
  });
}

export function useProductDetail(productId: string | null | undefined) {
  return useQuery({
    queryKey: catalogKeys.product(productId ?? ''),
    queryFn: ({ signal }) => apiFetch<ProductDetail>(`/api/catalog/products/${encodeURIComponent(productId ?? '')}`, { signal }),
    enabled: !!productId,
    staleTime: CATALOG_STALE_MS,
  });
}

export interface Suggestions {
  products: ProductListResponse['products'];
  stores: StoreListResponse['stores'];
}

/** Search-as-you-type: a few products and stores for the query (≥ 2 characters). */
export function useSuggestions(vertical: Vertical, q: string) {
  const query = q.trim();
  return useQuery({
    queryKey: catalogKeys.suggest(vertical, query),
    queryFn: async ({ signal }): Promise<Suggestions> => {
      const [products, stores] = await Promise.all([
        fetchProducts({ vertical, q: query, limit: 5 }, 0, signal),
        fetchStores({ vertical, q: query, limit: 3 }, 0, signal),
      ]);
      return { products: products.products, stores: stores.stores };
    },
    enabled: query.length >= 2,
    staleTime: CATALOG_STALE_MS,
    placeholderData: keepPreviousData,
  });
}

/** Keeps the last value that stayed unchanged for `delay` ms (quotes while a stepper is tapped quickly). */
export function useDebouncedValue<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * Live quote of the checkout (the server is the source of truth for prices, fees and vouchers). Re-quotes
 * whenever the body changes; the previous quote stays on screen meanwhile (`isPlaceholderData`).
 */
export function useQuote(body: CheckoutIn | null) {
  const { lang } = useLang();
  return useQuery({
    queryKey: body ? checkoutKeys.quote(body, lang) : ['checkout', 'quote', 'none'],
    queryFn: ({ signal }) => apiFetch<Quote>('/api/shop/checkout/quote', { method: 'POST', json: body, query: { lang }, signal }),
    enabled: !!body,
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

const RETRY_DELAY_MS = 1200;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * "Buat Pesanan" / "Pesan Sekarang": POST /api/shop/checkout with a client_request_id that is reused while the
 * body stays the same. A network failure or a 409 `checkout_in_progress` is retried once with the same id (the
 * server then answers with the orders it already created). On success every shop list and the catalog
 * (stock, sold counts) refresh.
 */
export function usePlaceOrder() {
  const { lang } = useLang();
  const queryClient = useQueryClient();
  const attempt = useRef<RequestAttempt | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const place = useCallback(
    async (body: CheckoutIn): Promise<CheckoutResult> => {
      attempt.current = requestIdFor(attempt.current, body);
      const send = () =>
        apiFetch<CheckoutResult>('/api/shop/checkout', { method: 'POST', json: { ...body, client_request_id: attempt.current?.id }, query: { lang } });
      setPending(true);
      setError(null);
      try {
        let result: CheckoutResult;
        try {
          result = await send();
        } catch (first) {
          const retriable = isApiError(first) && (first.code === 'network' || first.code === 'checkout_in_progress' || first.status >= 500);
          if (!retriable) throw first;
          await sleep(RETRY_DELAY_MS);
          result = await send();
        }
        attempt.current = null;
        void queryClient.invalidateQueries({ queryKey: shopKeys.all });
        void queryClient.invalidateQueries({ queryKey: catalogKeys.all });
        queryClient.removeQueries({ queryKey: checkoutKeys.all });
        return result;
      } catch (caught) {
        setError(caught);
        throw caught;
      } finally {
        setPending(false);
      }
    },
    [lang, queryClient],
  );

  return { place, pending, error, resetError: () => setError(null) };
}
