import { useId, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { describeError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { formatTime } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { ErrorState, IconButton, PageHeader, SegmentedControl, Skeleton, Spinner, cx } from '../../../ui';
import { useOpsMetrics } from '../api';
import { OpsNav } from '../components/OpsNav';
import { UpdatedAgo } from '../components/UpdatedAgo';
import { opsMessages } from '../i18n';
import { WINDOW_HOURS, type OpsMetrics, type WindowHours } from '../types';
import { DEFAULT_WINDOW, parseWindowParam, rebuildSeries } from './metricsModel';
import { NowStrip } from './NowStrip';
import {
  AiPanel,
  AssistPanel,
  CasesPanel,
  ConversationsPanel,
  CsatPanel,
  IntentsPanel,
  OutcomesPanel,
  RagPanel,
  RefundsPanel,
  VerticalPanel,
} from './Panels';
import { SeriesChart } from './SeriesChart';
import { ToolUsagePanel } from './ToolUsagePanel';
import { useDashboardLive } from './useDashboardLive';
import { windowLastLabel, windowShortLabel } from './windowLabels';
import styles from './Dashboard.module.css';

/** /ops: metrics for a chosen window, refreshed every 30 s and nudged by CRM events. */
export function DashboardPage() {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const hours = parseWindowParam(params.get('hours'));
  const query = useOpsMetrics(hours);
  useDashboardLive(can('crm:read'));

  const setWindow = (next: WindowHours) => {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === DEFAULT_WINDOW) p.delete('hours');
        else p.set('hours', String(next));
        return p;
      },
      { replace: true },
    );
  };

  const data = query.data;
  const switching = query.isPlaceholderData;
  const refreshing = query.isFetching && !switching;

  const header = (
    <PageHeader
      title={t('dash.title')}
      description={t('dash.description')}
      actions={
        <div className={styles.controls}>
          <SegmentedControl
            legend={t('window.legend')}
            hideLegend
            options={WINDOW_HOURS.map((h) => ({ value: String(h), label: windowShortLabel(t, h) }))}
            value={String(hours)}
            onChange={(v) => setWindow(parseWindowParam(v))}
          />
          <div className={styles.freshness}>
            {switching ? (
              <span className={styles.freshText} role="status">
                <Spinner size={14} /> {t('window.loading', { window: windowShortLabel(t, hours) })}
              </span>
            ) : data ? (
              <span className={styles.freshText}>
                {refreshing ? t('dash.refreshing') : <UpdatedAgo at={query.dataUpdatedAt} />}
              </span>
            ) : null}
            <IconButton
              label={t('dash.refresh')}
              icon="refresh"
              variant="secondary"
              onClick={() => void query.refetch()}
              loading={query.isFetching}
            />
          </div>
        </div>
      }
    />
  );

  return (
    <>
      <OpsNav />
      {header}
      {data ? (
        <>
          {query.isError && query.isRefetchError ? (
            <p className={styles.staleBanner} role="alert">
              {t('dash.staleError', { reason: describeError(query.error, lang), time: formatTime(query.dataUpdatedAt, lang, { withZone: true }) })}
            </p>
          ) : null}
          <DashboardBody data={data} fetchedAt={query.dataUpdatedAt} dimmed={switching} />
          <p className={styles.autoNote}>{t('dash.autoRefresh')}</p>
        </>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <DashboardSkeleton />
      )}
    </>
  );
}

function DashboardBody({ data, fetchedAt, dimmed }: { data: OpsMetrics; fetchedAt: number; dimmed: boolean }) {
  const t = useT(opsMessages);
  const windowHeadingId = useId();
  const hours = data.window_hours;
  const windowLabel = windowLastLabel(t, hours);
  const slots = useMemo(() => rebuildSeries(data.series, hours, fetchedAt), [data.series, hours, fetchedAt]);
  const chartTitle = hours <= 48 ? t('chart.titleHourly') : t('chart.titleDaily');
  const totals = slots.reduce((a, s) => ({ turns: a.turns + s.turns, escalated: a.escalated + s.escalated }), { turns: 0, escalated: 0 });

  return (
    <div className={cx(styles.body, dimmed && styles.dimmed)} aria-busy={dimmed || undefined}>
      <NowStrip cases={data.cases} realtime={data.realtime} />

      <section aria-labelledby={windowHeadingId} className={styles.windowSection}>
        <h2 id={windowHeadingId} className={styles.windowTitle}>
          {windowLabel}
        </h2>

        <div className={styles.rowTop}>
          <ConversationsPanel m={data} />
          <div className={cx(styles.panel, styles.chartPanel)}>
            {slots.length === 0 ? (
              <div className={styles.chartEmpty}>
                <h3 className={styles.chartEmptyTitle}>{t('chart.empty', { window: windowLabel.toLowerCase() })}</h3>
                <p className={styles.muted}>{t('chart.emptyBody')}</p>
              </div>
            ) : slots.length === 1 ? (
              <div className={styles.chartEmpty}>
                <h3 className={styles.chartEmptyTitle}>{chartTitle}</h3>
                <p className={styles.muted}>{t('chart.singleBucket', { turns: totals.turns, escalated: totals.escalated })}</p>
              </div>
            ) : (
              <SeriesChart slots={slots} hours={hours} windowLabel={windowLabel} title={chartTitle} />
            )}
          </div>
        </div>

        <AiPanel m={data} />

        <div className={styles.rowTwo}>
          <CsatPanel m={data} />
          <VerticalPanel m={data} windowLabel={windowLabel} />
        </div>

        <div className={styles.rowThree}>
          <CasesPanel m={data} />
          <RefundsPanel m={data} />
          <RagPanel m={data} />
        </div>

        <div className={styles.rowTwo}>
          <IntentsPanel m={data} />
          <div className={styles.column}>
            <OutcomesPanel m={data} />
            <AssistPanel m={data} />
          </div>
        </div>

        <ToolUsagePanel tools={data.tools} windowLabel={windowLabel} />
      </section>
    </div>
  );
}

function DashboardSkeleton() {
  const t = useT(opsMessages);
  return (
    <div className={styles.body} aria-busy="true" aria-label={t('dash.loadingLabel')} role="status">
      <div className={styles.skeletonNow}>
        <Skeleton height={120} radius="md" />
      </div>
      <Skeleton width={180} height={22} />
      <div className={styles.rowTop}>
        <Skeleton height={220} radius="md" />
        <Skeleton height={220} radius="md" />
      </div>
      <Skeleton height={260} radius="md" />
    </div>
  );
}
