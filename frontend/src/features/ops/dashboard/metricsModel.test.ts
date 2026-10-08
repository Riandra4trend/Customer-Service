import { describe, expect, it } from 'vitest';
import type { ConversationMetrics } from '../types';
import { csatSummary, formatCsat } from './metricsModel';

const conversations = (patch: Partial<ConversationMetrics>): ConversationMetrics => ({
  total: 10,
  ai_resolved: 6,
  human_escalated: 4,
  automation_rate: 0.6,
  escalation_rate: 0.4,
  ...patch,
});

describe('csatSummary', () => {
  it('is null without ratings (or from an older backend without the fields)', () => {
    expect(csatSummary(conversations({}))).toBeNull();
    expect(csatSummary(conversations({ csat_avg: null, csat_count: 0, csat_distribution: {} }))).toBeNull();
  });

  it('lists every score from 5 to 1 with the share of happy customers', () => {
    const summary = csatSummary(conversations({ csat_avg: 4.25, csat_count: 4, csat_distribution: { '5': 2, '4': 1, '2': 1 } }));
    expect(summary).toEqual({
      avg: 4.25,
      count: 4,
      satisfied: 0.75,
      rows: [
        { score: '5', count: 2 },
        { score: '4', count: 1 },
        { score: '3', count: 0 },
        { score: '2', count: 1 },
        { score: '1', count: 0 },
      ],
    });
  });

  it('formats the average with one or two decimals', () => {
    expect(formatCsat(4, 'id')).toBe('4,0');
    expect(formatCsat(4.25, 'en')).toBe('4.25');
  });
});
