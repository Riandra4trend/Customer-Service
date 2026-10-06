import { useId } from 'react';
import { useLang } from '../../lib/i18n';
import { formatTime } from '../../lib/format';
import { cx, DataTable, Icon, Spinner, Timestamp, type Column } from '../../ui';
import { isRetrying } from './lifecycle';
import { JobStatusBadge, Mono, ProgressBar, useCmsT } from './parts';
import { useLiveProgress } from './realtime';
import styles from './Pipeline.module.css';
import { JOB_STAGE_KEYS, type IngestionJob, type JobStage, type JobStageKey, type JobStageStatus } from './types';

function StageMark({ status }: { status: JobStageStatus }) {
  if (status === 'running') return <Spinner size={16} />;
  if (status === 'done') return <Icon name="check" size={14} strokeWidth={2.5} />;
  if (status === 'failed') return <Icon name="close" size={14} strokeWidth={2.5} />;
  return null;
}

const MARK_CLASS: Record<JobStageStatus, string | undefined> = {
  pending: styles.markPending,
  running: styles.markRunning,
  done: styles.markDone,
  skipped: styles.markSkipped,
  failed: styles.markFailed,
};

/** The 8 ingestion steps of one job with status, server detail and time (contract 4.7). */
export function PipelineSteps({ job, versionLabel }: { job: IngestionJob; versionLabel: string }) {
  const t = useCmsT();
  const { lang } = useLang();
  const headingId = useId();
  const live = useLiveProgress(job.version_id);
  const progress = live && live.jobId === job.id ? Math.max(live.progress, job.progress) : job.progress;
  const byKey = new Map<JobStageKey, JobStage>(job.stages.map((s) => [s.key, s]));
  const retrying = isRetrying(job);
  const finished = job.status === 'SUCCEEDED' || job.status === 'FAILED';

  return (
    <section className={styles.pipeline} aria-labelledby={headingId}>
      <div className={styles.head}>
        <h4 id={headingId} className={styles.title}>
          {t('pipeline.title', { label: versionLabel })}
        </h4>
        <JobStatusBadge status={job.status} attempts={job.attempts} />
      </div>
      {!finished || progress < 100 ? (
        <div className={styles.progressRow}>
          <ProgressBar value={progress} label={t('pipeline.title', { label: versionLabel })} />
          <span className={styles.percent}>{t('pipeline.progress', { percent: Math.round(progress) })}</span>
        </div>
      ) : null}
      {retrying ? <p className={styles.retry}>{t('pipeline.retrying', { n: job.attempts + 1 })}</p> : null}
      <ol className={styles.steps} aria-label={t('pipeline.steps')}>
        {JOB_STAGE_KEYS.map((key) => {
          const stage = byKey.get(key);
          const status: JobStageStatus = stage?.status ?? 'pending';
          return (
            <li key={key} className={cx(styles.step, status === 'running' && styles.stepRunning, status === 'failed' && styles.stepFailed)}>
              <span className={cx(styles.mark, MARK_CLASS[status])} aria-hidden="true">
                <StageMark status={status} />
              </span>
              <div className={styles.stepBody}>
                <span className={styles.stepLabel}>
                  {t(`stage.${key}`)}
                  <span className={styles.stepStatus}>{t(`stageStatus.${status}`)}</span>
                </span>
                {stage?.detail ? <span className={styles.stepDetail}>{stage.detail}</span> : null}
              </div>
              {stage?.at && status !== 'pending' ? (
                <time className={styles.stepTime} dateTime={stage.at}>
                  {formatTime(stage.at, lang)}
                </time>
              ) : null}
            </li>
          );
        })}
      </ol>
      {job.attempts > 1 && !retrying ? <p className={styles.attempt}>{t('pipeline.attempt', { n: job.attempts })}</p> : null}
    </section>
  );
}

/** The document's 20 newest jobs. */
export function JobsHistory({ jobs, versionLabels }: { jobs: readonly IngestionJob[]; versionLabels: ReadonlyMap<string, string> }) {
  const t = useCmsT();
  const columns: Column<IngestionJob>[] = [
    {
      id: 'version',
      header: t('versions.title'),
      rowHeader: true,
      cell: (j) => (
        <span className={styles.jobVersion}>
          <Mono>v{versionLabels.get(j.version_id) ?? '?'}</Mono>
          <span className={styles.muted}>{t(`jobType.${j.job_type}`)}</span>
        </span>
      ),
    },
    {
      id: 'status',
      header: t('jobs.colStatus'),
      cell: (j) => <JobStatusBadge status={j.status} attempts={j.attempts} />,
    },
    {
      id: 'created',
      header: t('jobs.colCreated'),
      nowrap: true,
      cell: (j) => <Timestamp value={j.created_at} />,
    },
  ];
  if (jobs.length === 0) return <p className={styles.muted}>{t('jobsHistory.empty')}</p>;
  return (
    <DataTable
      columns={columns}
      rows={jobs}
      getRowId={(j) => j.id}
      caption={t('jobsHistory.caption')}
      mobileLayout="stack"
      renderExpanded={(j) => (j.error ? <p className={styles.jobError}>{j.error}</p> : null)}
      isRowExpanded={(j) => !!j.error && j.status === 'FAILED'}
    />
  );
}
