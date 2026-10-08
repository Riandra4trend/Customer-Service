import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiFetch, type ReadyResponse } from '../../lib/api';
import type { AuditLogResponse, AuditQuery, OpsMetrics, OrderDetail, SystemInfo, ToolCatalogResponse } from './types';

/** Query keys of the Ops area (every key starts with 'ops' so invalidations never collide with other areas). */
export const opsKeys = {
  all: ['ops'] as const,
  metrics: (hours: number) => ['ops', 'metrics', hours] as const,
  navBadge: () => ['ops', 'navBadge'] as const,
  audit: (query: AuditQuery) => ['ops', 'audit', query] as const,
  tools: () => ['ops', 'tools'] as const,
  system: () => ['ops', 'system'] as const,
  ready: () => ['ops', 'ready'] as const,
  order: (orderId: string) => ['ops', 'order', orderId] as const,
};

export const METRICS_REFRESH_MS = 30_000;

export function fetchMetrics(hours: number, signal?: AbortSignal): Promise<OpsMetrics> {
  return apiFetch<OpsMetrics>('/api/ops/metrics', { query: { hours }, signal });
}

/**
 * Dashboard metrics. Polls every 30 s while the tab is visible (TanStack pauses interval refetches for hidden
 * tabs), keeps the previous window on screen while another loads, and never overlaps requests for one key.
 */
export function useOpsMetrics(hours: number) {
  return useQuery({
    queryKey: opsKeys.metrics(hours),
    queryFn: ({ signal }) => fetchMetrics(hours, signal),
    refetchInterval: METRICS_REFRESH_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
  });
}

/** Removes `%` (an SQL wildcard the server does not escape, contract 4.3) and trims. `_` stays. */
export function sanitizeActionPrefix(value: string): string {
  return value.replace(/%/g, '').trim().slice(0, 60);
}

/** Order ids are stored upper case; the filter is an exact match. */
export function normalizeOrderId(value: string): string {
  return value.trim().toUpperCase();
}

export function fetchAudit(query: AuditQuery, signal?: AbortSignal): Promise<AuditLogResponse> {
  return apiFetch<AuditLogResponse>('/api/ops/audit', {
    query: {
      action: query.action ? sanitizeActionPrefix(query.action) : undefined,
      actor_type: query.actor_type,
      order_id: query.order_id ? normalizeOrderId(query.order_id) : undefined,
      // Never below 1: a negative limit means "no limit" on SQLite and a 500 on PostgreSQL (contract 4.3).
      limit: Math.min(500, Math.max(1, Math.round(query.limit))),
    },
    signal,
  });
}

export function useAuditLog(query: AuditQuery, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: opsKeys.audit(query),
    queryFn: ({ signal }) => fetchAudit(query, signal),
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

export function useToolCatalog() {
  return useQuery({
    queryKey: opsKeys.tools(),
    queryFn: ({ signal }) => apiFetch<ToolCatalogResponse>('/api/ops/tools', { signal }),
    // Static per deploy (contract 4.4).
    staleTime: Infinity,
  });
}

export function useSystemInfo() {
  return useQuery({
    queryKey: opsKeys.system(),
    queryFn: ({ signal }) => apiFetch<SystemInfo>('/api/ops/system', { signal }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

/**
 * GET /ready (public): the LLM model check made at startup (`llm_status` ok | unverified | local | "error: ...").
 * The system page shows it beside the configuration, because "configured" alone says nothing about health.
 */
export function useReadiness() {
  return useQuery({
    queryKey: opsKeys.ready(),
    queryFn: ({ signal }) => apiFetch<ReadyResponse>('/ready', { signal, auth: false, handleUnauthorized: false }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useOrderDetail(orderId: string | null) {
  return useQuery({
    queryKey: opsKeys.order(orderId ?? ''),
    queryFn: ({ signal }) => apiFetch<OrderDetail>(`/api/crm/orders/${encodeURIComponent(orderId ?? '')}`, { signal }),
    enabled: !!orderId,
    staleTime: 30_000,
  });
}
