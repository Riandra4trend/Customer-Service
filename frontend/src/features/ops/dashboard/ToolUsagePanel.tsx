import { Link } from 'react-router';
import { formatNumber } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { Badge, DataTable, Panel, type Column } from '../../../ui';
import { opsMessages } from '../i18n';
import type { ToolMetrics, ToolUsageRow } from '../types';
import { formatMs, formatPercent, ratio } from './metricsModel';
import styles from './Dashboard.module.css';

/**
 * Tool calls in the window (AI and staff CRM actions together), sortable, calls descending by default. Errors
 * and denials are called out with labelled badges; each tool links to its catalog entry.
 */
export function ToolUsagePanel({ tools, windowLabel }: { tools: ToolMetrics; windowLabel: string }) {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const num = (n: number) => formatNumber(n, lang);

  const columns: Column<ToolUsageRow>[] = [
    {
      id: 'tool',
      header: t('usage.colTool'),
      rowHeader: true,
      sortValue: (r) => r.tool,
      cell: (r) => (
        <Link to={`/ops/tools#${encodeURIComponent(r.tool)}`} className={styles.toolLink} aria-label={t('usage.openInCatalog', { tool: r.tool })}>
          {r.tool}
        </Link>
      ),
    },
    { id: 'calls', header: t('usage.colCalls'), align: 'end', sortValue: (r) => r.calls, cell: (r) => <span className="mono">{num(r.calls)}</span> },
    {
      id: 'errors',
      header: t('usage.colErrors'),
      align: 'end',
      sortValue: (r) => r.errors,
      cell: (r) =>
        r.errors > 0 ? (
          <Badge tone="danger">{num(r.errors)}</Badge>
        ) : (
          <span className={`mono ${styles.muted}`}>{num(0)}</span>
        ),
    },
    {
      id: 'denied',
      header: t('usage.colDenied'),
      align: 'end',
      sortValue: (r) => r.denied,
      cell: (r) =>
        r.denied > 0 ? (
          <Badge tone="attention">{num(r.denied)}</Badge>
        ) : (
          <span className={`mono ${styles.muted}`}>{num(0)}</span>
        ),
    },
    {
      id: 'rate',
      header: t('usage.colErrorRate'),
      align: 'end',
      sortValue: (r) => ratio(r.errors, r.calls) ?? 0,
      cell: (r) => <span className="mono">{formatPercent(ratio(r.errors, r.calls) ?? 0, lang)}</span>,
    },
    { id: 'avg', header: t('usage.colAvg'), align: 'end', sortValue: (r) => r.avg_ms, cell: (r) => <span className="mono">{formatMs(r.avg_ms, lang)}</span> },
  ];

  return (
    <Panel
      title={t('usage.title')}
      description={t('usage.description')}
      headingLevel={3}
      flush
      className={styles.panel}
      actions={
        tools.by_tool.length > 0 ? (
          <span className={styles.usageTotals}>{t('usage.totals', { failed: tools.failed_calls, denied: tools.denied_calls })}</span>
        ) : null
      }
      footer={tools.by_tool.length > 0 ? <p className={styles.footnote}>{t('usage.avgNote')}</p> : undefined}
    >
      <DataTable
        columns={columns}
        rows={tools.by_tool}
        getRowId={(r) => r.tool}
        caption={t('usage.caption', { window: windowLabel.toLowerCase() })}
        defaultSort={{ columnId: 'calls', direction: 'desc' }}
        mobileLayout="stack"
        empty={<p className={styles.tableEmpty}>{t('usage.empty')}</p>}
      />
    </Panel>
  );
}
