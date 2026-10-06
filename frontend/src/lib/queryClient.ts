import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { isApiError } from './api/client';
import { describeError } from './api/errors';
import { toast } from './toast';

/**
 * `meta` conventions understood by the global handlers:
 * - mutations: `meta: { successMessage?: string; errorMessage?: string; silentError?: boolean }`.
 *   Without `silentError`, every failed mutation shows an error toast (the server message for 400/409,
 *   a localized sentence otherwise). Set `silentError: true` when the component shows the error inline.
 * - queries: errors are rendered by the component (ErrorState); `meta: { errorToast: true }` also toasts.
 */
export interface MutationMeta extends Record<string, unknown> {
  successMessage?: string;
  errorMessage?: string;
  silentError?: boolean;
}

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: MutationMeta;
    queryMeta: { errorToast?: boolean } & Record<string, unknown>;
  }
}

/** No retry on 4xx (the answer won't change) or aborted auth; one retry on network errors and 5xx. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (isApiError(error)) {
    if (error.status >= 400 && error.status < 500) return false;
    return failureCount < 1;
  }
  return failureCount < 1;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.meta?.errorToast) toast.error(describeError(error), { id: `query-${query.queryHash}` });
      },
    }),
    mutationCache: new MutationCache({
      onSuccess: (_data, _vars, _ctx, mutation) => {
        const message = mutation.meta?.successMessage;
        if (message) toast.success(message);
      },
      onError: (error, _vars, _ctx, mutation) => {
        if (mutation.meta?.silentError) return;
        // A 401 already signs the user out; no toast on top of the redirect.
        if (isApiError(error) && error.status === 401) return;
        toast.error(mutation.meta?.errorMessage ?? describeError(error));
      },
    }),
    defaultOptions: {
      queries: {
        retry: shouldRetry,
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
        staleTime: 15_000,
        // Staff lists stay fresh when an agent comes back to the tab; the chat opts out per query.
        refetchOnWindowFocus: true,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

export const queryClient = createQueryClient();
