import type { QueueFilter, QueueView } from '../types';

export const STATUS_VIEWS = ['all', 'waiting', 'human_active', 'ai_active', 'resolved'] as const satisfies readonly QueueView[];
export const ATTENTION_VIEWS = ['escalated', 'sla_breached', 'high_priority', 'mine'] as const satisfies readonly QueueView[];
export const QUEUE_VIEWS = ['payment', 'refund', 'delivery', 'fraud_review'] as const satisfies readonly QueueView[];

const ALL_VIEWS: readonly string[] = [...STATUS_VIEWS, ...ATTENTION_VIEWS, ...QUEUE_VIEWS];

export function parseView(value: string | null): QueueView {
  return value && ALL_VIEWS.includes(value) ? (value as QueueView) : 'all';
}

/** The server filter behind a view (SLA breached is computed locally over `all`). */
export function serverFilterOf(view: QueueView): QueueFilter {
  return view === 'sla_breached' ? 'all' : view;
}

export function isQueueView(view: QueueView): view is (typeof QUEUE_VIEWS)[number] {
  return (QUEUE_VIEWS as readonly string[]).includes(view);
}
