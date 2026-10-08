import type { ReactNode } from 'react';
import { useAuth } from '../../../lib/auth';
import { formatNumber, formatRupiah } from '../../../lib/format';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { Badge, Icon, LinkButton, Panel } from '../../../ui';
import { BarList, Meter, SplitBar, Stat, StatGrid, type BarDatum } from '../components/Figures';
import { opsMessages } from '../i18n';
import { labelFor } from '../labels';
import { VERTICALS, type OpsMetrics, type VerticalMetrics } from '../types';
import {
  ASSIST_ORDER,
  assistAcceptance,
  csatSummary,
  formatCompact,
  formatCsat,
  formatMinutes,
  formatMs,
  formatPercent,
  formatScore,
  formatUsd,
  llmHealth,
  orderedOutcomes,
  ragLatency,
  ragQueriesWithHits,
  ragTopScore,
  ratio,
  sortedIntents,
} from './metricsModel';
import styles from './Dashboard.module.css';

const RAG_MIN_SCORE = 0.12;

function useFigures() {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const num = (n: number) => formatNumber(n, lang);
  return { t, lang, num, noData: t('stat.noData') };
}

export function ConversationsPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const c = m.conversations;
  const hasSplit = c.automation_rate !== null && c.escalation_rate !== null;
  return (
    <Panel title={t('conv.title')} headingLevel={3} className={styles.panel}>
      <div className={styles.stack}>
        <StatGrid columns={3}>
          <Stat label={t('conv.total')} value={num(c.total)} emptyValue={noData} hint={t('conv.totalHint')} />
          <Stat label={t('conv.aiResolved')} value={num(c.ai_resolved)} emptyValue={noData} hint={t('conv.aiResolvedHint')} />
          <Stat label={t('conv.gotCase')} value={num(c.human_escalated)} emptyValue={noData} hint={t('conv.gotCaseHint')} />
        </StatGrid>
        <div className={styles.subBlock}>
          <h4 className={styles.subTitle}>{t('conv.splitTitle')}</h4>
          {hasSplit ? (
            <SplitBar
              label={t('conv.splitTitle')}
              parts={[
                { key: 'ai', label: t('conv.splitAi'), fraction: c.automation_rate ?? 0, display: formatPercent(c.automation_rate ?? 0, lang), variant: 'brand' },
                { key: 'case', label: t('conv.splitCase'), fraction: c.escalation_rate ?? 0, display: formatPercent(c.escalation_rate ?? 0, lang), variant: 'muted' },
              ]}
            />
          ) : (
            <p className={styles.muted}>{t('conv.splitNone')}</p>
          )}
        </div>
        <p className={styles.footnote}>{t('conv.populationNote')}</p>
      </div>
    </Panel>
  );
}

export function AiPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const ai = m.ai;
  const noTurns = ai.turns === 0;
  const errorRate = ratio(ai.gemini_errors, ai.llm_calls);
  const fallbackRate = ratio(ai.fallback_turns, ai.turns);
  const health = llmHealth(ai);
  const stages: BarDatum[] =
    ai.avg_llm_ms === null || ai.avg_retrieval_ms === null || ai.avg_tool_ms === null
      ? []
      : [
          { key: 'llm', label: t('ai.stageLlm'), value: ai.avg_llm_ms, display: formatMs(ai.avg_llm_ms, lang) },
          { key: 'retrieval', label: t('ai.stageRetrieval'), value: ai.avg_retrieval_ms, display: formatMs(ai.avg_retrieval_ms, lang) },
          { key: 'tool', label: t('ai.stageTool'), value: ai.avg_tool_ms, display: formatMs(ai.avg_tool_ms, lang) },
        ];
  const provider =
    ai.provider === 'local' ? (
      <Badge tone="neutral" title={t('ai.providerNote')}>
        {t('ai.providerLocal')}
      </Badge>
    ) : (
      <Badge tone="brand" title={t('ai.providerNote')}>
        <span className="mono">{`${ai.provider} · ${ai.model}`}</span>
      </Badge>
    );

  return (
    <Panel title={t('ai.title')} headingLevel={3} actions={provider} className={styles.panel}>
      <div className={styles.aiLayout}>
        <StatGrid className={styles.aiStats}>
          <Stat label={t('ai.turns')} value={num(ai.turns)} emptyValue={noData} hint={t('ai.turnsHint')} />
          <Stat
            label={t('ai.latency')}
            value={ai.p50_latency_ms === null ? null : formatMs(ai.p50_latency_ms, lang)}
            emptyValue={noData}
            hint={
              ai.p50_latency_ms === null || ai.p95_latency_ms === null || ai.avg_latency_ms === null
                ? t('ai.noTurns')
                : t('ai.latencyDetail', { p95: formatMs(ai.p95_latency_ms, lang), avg: formatMs(ai.avg_latency_ms, lang) })
            }
          />
          <Stat
            label={t('ai.firstToken')}
            value={ai.p50_first_token_ms === null ? null : formatMs(ai.p50_first_token_ms, lang)}
            emptyValue={noData}
            hint={ai.p50_first_token_ms === null ? t('ai.noFirstToken') : t('ai.firstTokenHint')}
          />
          <Stat label={t('ai.llmCalls')} value={num(ai.llm_calls)} emptyValue={noData} />
          <Stat
            label={t('ai.llmErrors')}
            value={num(ai.gemini_errors)}
            emptyValue={noData}
            tone={ai.gemini_errors > 0 ? 'danger' : undefined}
            hint={errorRate === null ? undefined : t('ai.llmErrorRate', { rate: formatPercent(errorRate, lang) })}
          />
          <Stat
            label={t('ai.fallback')}
            value={num(ai.fallback_turns)}
            emptyValue={noData}
            hint={fallbackRate === null ? undefined : t('ai.fallbackRate', { rate: formatPercent(fallbackRate, lang, 0) })}
          />
          <Stat
            label={t('ai.failed')}
            value={num(ai.failed_turns)}
            emptyValue={noData}
            tone={ai.failed_turns > 0 ? 'danger' : undefined}
            hint={t('ai.failedHint')}
          />
          <Stat label={t('ai.tokensIn')} value={formatCompact(ai.input_tokens, lang)} emptyValue={noData} />
          <Stat label={t('ai.tokensOut')} value={formatCompact(ai.output_tokens, lang)} emptyValue={noData} hint={t('ai.tokensOutHint')} />
          <Stat label={t('ai.cost')} value={formatUsd(ai.est_cost_usd, lang)} emptyValue={noData} hint={t('ai.costHint')} />
        </StatGrid>
        <div className={styles.aiSide}>
          <h4 className={styles.subTitle}>{t('ai.stagesTitle')}</h4>
          {noTurns || stages.length === 0 ? (
            <p className={styles.muted}>{t('ai.noTurns')}</p>
          ) : (
            <>
              <BarList data={stages} label={t('ai.stagesTitle')} />
              <p className={styles.footnote}>{t('ai.stagesNote')}</p>
            </>
          )}
          {health ? (
            <p className={health === 'attention' ? styles.calloutAttention : styles.calloutCalm}>
              <Icon name={health === 'attention' ? 'warning' : 'check'} size={18} />
              <span>
                {t(health === 'attention' ? 'ai.healthAttention' : 'ai.healthOk', {
                  errors: formatPercent(errorRate ?? 0, lang),
                  fallback: formatPercent(fallbackRate ?? 0, lang, 0),
                })}
              </span>
            </p>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}

/** Ratings customers gave after a conversation was resolved (POST /api/chat/csat), in the window. */
export function CsatPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const csat = csatSummary(m.conversations);
  const data: BarDatum[] = (csat?.rows ?? []).map((r) => ({
    key: r.score,
    label: t('csat.score', { score: Number(r.score) }),
    value: r.count,
    display: num(r.count),
    note: formatPercent(r.count / Math.max(1, csat?.count ?? 1), lang, 0),
  }));
  return (
    <Panel title={t('csat.title')} headingLevel={3} className={styles.panel}>
      {csat === null ? (
        <p className={styles.muted}>{t('csat.empty')}</p>
      ) : (
        <div className={styles.stack}>
          <StatGrid columns={3}>
            <Stat label={t('csat.avg')} value={t('csat.avgValue', { avg: formatCsat(csat.avg, lang) })} emptyValue={noData} hint={t('csat.avgHint')} />
            <Stat label={t('csat.count')} value={num(csat.count)} emptyValue={noData} hint={t('csat.countHint')} />
            <Stat
              label={t('csat.satisfied')}
              value={formatPercent(csat.satisfied, lang, 0)}
              emptyValue={noData}
              hint={t('csat.satisfiedHint')}
            />
          </StatGrid>
          <div className={styles.subBlock}>
            <h4 className={styles.subTitle}>{t('csat.distribution')}</h4>
            <BarList data={data} label={t('csat.distribution')} max={csat.count} />
          </div>
        </div>
      )}
    </Panel>
  );
}

/**
 * Belanja (MARKET) beside Makanan (FOOD): orders placed, refunds and cases created in the window. The API counts
 * these per business line; conversations are not split (a chat can be about any order, or none).
 */
export function VerticalPanel({ m, windowLabel }: { m: OpsMetrics; windowLabel: string }) {
  const { t, num } = useFigures();
  const labels = useLabels();
  const by = m.by_vertical;
  const rows: { key: string; label: string; cell: (v: VerticalMetrics) => ReactNode }[] = [
    {
      key: 'orders',
      label: t('vertical.orders'),
      cell: (v) => (
        <>
          <span className={styles.cellValue}>{num(v.orders)}</span>
          {v.checkout_orders > 0 ? <span className={styles.cellNote}>{t('vertical.checkout', { count: v.checkout_orders })}</span> : null}
        </>
      ),
    },
    { key: 'refunds', label: t('vertical.refunds'), cell: (v) => <span className={styles.cellValue}>{num(v.refunds)}</span> },
    {
      key: 'amount',
      label: t('vertical.refundAmount'),
      cell: (v) => <span className={styles.cellValue}>{formatRupiah(v.refund_amount_completed)}</span>,
    },
    { key: 'cases', label: t('vertical.cases'), cell: (v) => <span className={styles.cellValue}>{num(v.cases)}</span> },
  ];
  return (
    <Panel title={t('vertical.title')} description={t('vertical.description')} headingLevel={3} className={styles.panel}>
      {by ? (
        <div className={styles.stack}>
          <table className={styles.verticalTable}>
            <caption className="visually-hidden">{t('vertical.caption', { window: windowLabel.toLowerCase() })}</caption>
            <thead>
              <tr>
                <th scope="col">
                  <span className="visually-hidden">{t('vertical.metric')}</span>
                </th>
                {VERTICALS.map((v) => (
                  <th key={v} scope="col">
                    {labels.vertical(v)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th>
                  {VERTICALS.map((v) => (
                    <td key={v}>{r.cell(by[v])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {by.cases_without_order > 0 ? (
            <p className={styles.footnote}>{t('vertical.casesWithoutOrder', { count: by.cases_without_order })}</p>
          ) : null}
        </div>
      ) : (
        <p className={styles.muted}>{t('vertical.unavailable')}</p>
      )}
    </Panel>
  );
}

export function CasesPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const c = m.cases;
  return (
    <Panel title={t('cases.title')} headingLevel={3} className={styles.panel}>
      <StatGrid columns={2}>
        <Stat label={t('cases.resolved')} value={num(c.resolved)} emptyValue={noData} hint={t('cases.resolvedHint')} wide />
        <Stat
          label={t('cases.avgResolution')}
          value={c.avg_resolution_min === null ? null : formatMinutes(c.avg_resolution_min, lang)}
          emptyValue={noData}
          hint={c.avg_resolution_min === null ? t('cases.noResolved') : undefined}
        />
        <Stat
          label={t('cases.medianFirstResponse')}
          value={c.median_first_response_min === null ? null : formatMinutes(c.median_first_response_min, lang)}
          emptyValue={noData}
          hint={c.median_first_response_min === null ? t('cases.noFirstResponse') : undefined}
        />
      </StatGrid>
    </Panel>
  );
}

export function RefundsPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const { can } = useAuth();
  const r = m.refunds;
  const aiShare = ratio(r.by_ai, r.count);
  return (
    <Panel title={t('refunds.title')} headingLevel={3} className={styles.panel}>
      <div className={styles.stack}>
        <StatGrid columns={2}>
          <Stat label={t('refunds.created')} value={num(r.count)} emptyValue={noData} />
          <Stat label={t('refunds.completed')} value={num(r.completed)} emptyValue={noData} />
          <Stat label={t('refunds.amount')} value={formatRupiah(r.amount_completed)} emptyValue={noData} wide />
          <Stat
            label={t('refunds.byAi')}
            value={num(r.by_ai)}
            emptyValue={noData}
            hint={aiShare === null ? undefined : t('refunds.byAiShare', { rate: formatPercent(aiShare, lang, 0) })}
          />
          <Stat
            label={t('refunds.pending')}
            value={num(r.pending_approval)}
            emptyValue={noData}
            tone={r.pending_approval > 0 ? 'attention' : undefined}
            hint={t('refunds.pendingHint')}
          />
        </StatGrid>
        {r.pending_approval > 0 && can('refund:approve') ? (
          <div>
            <LinkButton to="/crm/approvals" size="sm" variant="secondary" icon="receipt">
              {t('refunds.review')}
            </LinkButton>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

export function RagPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const rag = m.rag;
  const latency = ragLatency(rag);
  const score = ragTopScore(rag);
  return (
    <Panel title={t('rag.title')} headingLevel={3} className={styles.panel}>
      <div className={styles.stack}>
        <StatGrid columns={2}>
          <Stat label={t('rag.queries')} value={num(rag.queries)} emptyValue={noData} hint={t('rag.queriesHint')} wide />
          <Stat label={t('rag.failures')} value={num(rag.failures)} emptyValue={noData} tone={rag.failures > 0 ? 'danger' : undefined} />
          <Stat
            label={t('rag.empty')}
            value={num(rag.empty_results)}
            emptyValue={noData}
            tone={rag.empty_results > 0 ? 'attention' : undefined}
            hint={t('rag.emptyHint')}
          />
          <Stat
            label={t('rag.latency')}
            value={latency === null ? null : formatMs(latency, lang)}
            emptyValue={noData}
            hint={latency === null ? t('rag.noQueries') : undefined}
            wide
          />
        </StatGrid>
        <div className={styles.subBlock}>
          <div className={styles.meterHead}>
            <h4 className={styles.subTitle}>{t('rag.topScore')}</h4>
            <span className={score === null ? styles.muted : styles.meterValue}>{score === null ? noData : formatScore(score, lang)}</span>
          </div>
          {score === null ? (
            <p className={styles.muted}>{rag.queries === 0 ? t('rag.noQueries') : t('rag.noHits')}</p>
          ) : (
            <>
              <Meter
                value={score}
                max={1}
                label={t('rag.topScore')}
                valueText={formatScore(score, lang)}
                reference={{ value: RAG_MIN_SCORE, label: t('rag.minScore', { score: formatScore(RAG_MIN_SCORE, lang).replace(/0+$/, '') }) }}
              />
              <p className={styles.footnote}>{t('rag.topScoreHint', { count: ragQueriesWithHits(rag) })}</p>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

export function AssistPanel({ m }: { m: OpsMetrics }) {
  const { t, lang, num, noData } = useFigures();
  const assist = m.assist;
  const total = ASSIST_ORDER.reduce((sum, k) => sum + (assist[k] ?? 0), 0);
  const acceptance = assistAcceptance(assist);
  return (
    <Panel title={t('assist.title')} headingLevel={3} className={styles.panel}>
      {total === 0 ? (
        <p className={styles.muted}>{t('assist.empty')}</p>
      ) : (
        <div className={styles.stack}>
          <StatGrid columns={2}>
            {ASSIST_ORDER.map((k) => (
              <Stat key={k} label={t(`assist.${k}`)} value={num(assist[k] ?? 0)} emptyValue={noData} />
            ))}
          </StatGrid>
          {acceptance !== null ? (
            <div className={styles.subBlock}>
              <div className={styles.meterHead}>
                <h4 className={styles.subTitle}>{t('assist.acceptance')}</h4>
                <span className={styles.meterValue}>{formatPercent(Math.min(1, acceptance), lang, 0)}</span>
              </div>
              <Meter
                value={Math.min(1, acceptance)}
                max={1}
                label={t('assist.acceptance')}
                valueText={t('assist.acceptanceValue', { rate: formatPercent(acceptance, lang, 0) })}
              />
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

export function IntentsPanel({ m }: { m: OpsMetrics }) {
  const { t, lang } = useFigures();
  const rows = sortedIntents(m.intents);
  const total = rows.reduce((s, r) => s + r.count, 0);
  const data: BarDatum[] = rows.map((r) => ({
    key: r.key,
    label: labelFor(t, 'intent.', r.key),
    value: r.count,
    display: formatNumber(r.count, lang),
    note: formatPercent(r.count / Math.max(1, total), lang, 0),
  }));
  return (
    <Panel title={t('intents.title')} headingLevel={3} className={styles.panel}>
      {data.length === 0 ? (
        <p className={styles.muted}>{t('intents.empty')}</p>
      ) : (
        <BarList data={data} label={t('intents.caption')} />
      )}
    </Panel>
  );
}

export function OutcomesPanel({ m }: { m: OpsMetrics }) {
  const { t, lang } = useFigures();
  const rows = orderedOutcomes(m.outcomes);
  const total = rows.reduce((s, r) => s + r.count, 0);
  const data: BarDatum[] = rows.map((r) => {
    return {
      key: r.key,
      label: labelFor(t, 'outcome.', r.key),
      value: r.count,
      display: formatNumber(r.count, lang),
      note: formatPercent(r.count / Math.max(1, total), lang, 0),
      tone: r.key === 'failed' ? 'danger' : undefined,
    };
  });
  return (
    <Panel title={t('outcomes.title')} headingLevel={3} className={styles.panel}>
      {data.length === 0 ? (
        <p className={styles.muted}>{t('outcomes.empty')}</p>
      ) : (
        <BarList data={data} label={t('outcomes.caption')} />
      )}
    </Panel>
  );
}
