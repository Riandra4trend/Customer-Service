import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../lib/auth';
import { Button, ConfirmDialog, DataTable, EmptyState, ErrorState, Icon, PageHeader, SegmentedControl, Timestamp, toast, type Column } from '../../ui';
import { useReindexAll, useJobs, useSystemInfo } from './api';
import { isProcessing } from './lifecycle';
import { JobStatusBadge, ProgressBar, useCmsT } from './parts';
import { useLiveProgress } from './realtime';
import styles from './JobsPage.module.css';
import { JOB_STATUSES, type JobListItem, type JobStatus, type JobsResponse } from './types';

/** The server returns the newest 100 jobs. */
const SERVER_CAP = 100;

type StatusFilter = JobStatus | 'ALL';

function isMoving(job: Pick<JobListItem, 'status'>): boolean {
  return job.status === 'QUEUED' || job.status === 'RUNNING';
}

/** Poll every 3 s while something runs (live events patch progress in between); stop when all are done. */
function pollWhileMoving(data: JobsResponse | undefined): number | false {
  return data?.jobs.some(isMoving) ? 3000 : false;
}

function JobProgress({ job }: { job: JobListItem }) {
  const t = useCmsT();
  const live = useLiveProgress(job.version_id);
  const progress = live && live.jobId === job.id ? Math.max(live.progress, job.progress) : job.progress;
  const stage = live?.jobId === job.id && live.stage ? live.stage : job.stage;
  if (job.status === 'SUCCEEDED') return <span className={styles.progressText}>100%</span>;
  if (job.status === 'FAILED') {
    // Name the step that failed (from the job's stage list), else the processing state it stopped in.
    const failed = job.stages.find((s) => s.status === 'failed');
    return <span className={styles.failedStage}>{t('jobs.stage', { stage: failed ? t(`stage.${failed.key}`) : t(`processing.${stage}`) })}</span>;
  }
  return (
    <div className={styles.progressCell}>
      <ProgressBar value={progress} label={t('jobs.colProgress')} />
      <span className={styles.progressText}>
        {Math.round(progress)}% {isProcessing(stage) ? `· ${t(`processing.${stage}`)}` : ''}
      </span>
    </div>
  );
}

/**
 * /cms/jobs: every upload and re-index as a processing job, newest first, with live progress, the failure text
 * of failed jobs and a "re-index everything" action for people allowed to run it.
 */
export function JobsPage() {
  const t = useCmsT();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const raw = params.get('status');
  const filter: StatusFilter = (JOB_STATUSES as readonly string[]).includes(raw ?? '') ? (raw as JobStatus) : 'ALL';
  const jobs = useJobs(filter === 'ALL' ? null : filter, { refetchInterval: pollWhileMoving });
  const reindexAll = useReindexAll();
  const system = useSystemInfo();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const rows = jobs.data?.jobs ?? [];
  const moving = rows.filter(isMoving).length;
  const canReindex = can('knowledge:reindex');

  const setFilter = (value: StatusFilter) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === 'ALL') next.delete('status');
        else next.set('status', value);
        return next;
      },
      { replace: true },
    );

  const columns: Column<JobListItem>[] = [
    {
      id: 'document',
      header: t('jobs.colDocument'),
      mobileLabel: '',
      rowHeader: true,
      cell: (j) => (
        <div className={styles.docCell}>
          <Link to={`/cms/d/${j.document_id}?v=${j.version_id}`} className={styles.docLink}>
            {j.document_title}
          </Link>
          <span className={styles.muted}>{t(`jobType.${j.job_type}`)}</span>
        </div>
      ),
    },
    {
      id: 'status',
      header: t('jobs.colStatus'),
      // Wrapped so the badge keeps its own width inside the stacked phone layout's grid cell.
      cell: (j) => (
        <span>
          <JobStatusBadge status={j.status} attempts={j.attempts} />
        </span>
      ),
    },
    { id: 'progress', header: t('jobs.colProgress'), cell: (j) => <JobProgress job={j} /> },
    {
      id: 'attempts',
      header: t('jobs.colAttempts'),
      align: 'end',
      className: styles.desktopOnly,
      cell: (j) => <span className={styles.num}>{j.attempts}</span>,
    },
    { id: 'created', header: t('jobs.colCreated'), nowrap: true, cell: (j) => <Timestamp value={j.created_at} /> },
    {
      id: 'finished',
      header: t('jobs.colFinished'),
      nowrap: true,
      className: styles.desktopOnly,
      cell: (j) => (j.finished_at ? <Timestamp value={j.finished_at} /> : <span className={styles.muted}>-</span>),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('jobs.title')}
        description={t('jobs.description')}
        actions={
          canReindex ? (
            <Button variant="secondary" icon="refresh" onClick={() => setConfirmOpen(true)}>
              {t('jobs.reindexAll')}
            </Button>
          ) : null
        }
      />

      <div className={styles.toolbar}>
        <SegmentedControl<StatusFilter>
          legend={t('jobs.filter')}
          hideLegend
          value={filter}
          onChange={setFilter}
          options={[{ value: 'ALL', label: t('jobs.all') }, ...JOB_STATUSES.map((s) => ({ value: s, label: t(`jobStatus.${s}`) }))]}
        />
        <p className={styles.summary} aria-live="polite">
          {moving > 0 ? (
            <>
              <Icon name="refresh" size={16} />
              {t('jobs.running', { count: moving })}. {t('jobs.polling')}
            </>
          ) : null}
        </p>
      </div>

      {jobs.isError ? (
        <ErrorState error={jobs.error} title={t('jobs.errorTitle')} onRetry={() => void jobs.refetch()} retrying={jobs.isFetching} />
      ) : (
        <div className={styles.tableWrap}>
          <DataTable
            columns={columns}
            rows={rows}
            getRowId={(j) => j.id}
            caption={t('jobs.caption')}
            loading={jobs.isPending}
            loadingRows={6}
            mobileLayout="stack"
            renderExpanded={(j) => (j.error ? <p className={styles.error}>{j.error}</p> : null)}
            isRowExpanded={(j) => j.status === 'FAILED' && !!j.error}
            empty={
              <EmptyState
                icon="refresh"
                title={filter === 'ALL' ? t('jobs.emptyTitle') : t('jobs.emptyFilteredTitle')}
                body={filter === 'ALL' ? t('jobs.emptyBody') : undefined}
                action={
                  filter === 'ALL' ? null : (
                    <Button variant="secondary" onClick={() => setFilter('ALL')}>
                      {t('jobs.all')}
                    </Button>
                  )
                }
              />
            }
          />
        </div>
      )}
      {rows.length >= SERVER_CAP ? <p className={styles.cap}>{t('jobs.cap')}</p> : null}

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={t('reindexAll.title')}
        description={t('reindexAll.body')}
        confirmLabel={t('reindexAll.confirm')}
        onConfirm={() => reindexAll.mutateAsync().then((res) => toast.success(t('reindexAll.done', { count: res.jobs.length })))}
      >
        <ul className={styles.confirmList}>
          <li>{t('reindexAll.scope')}</li>
          {system.data ? <li>{t('reindexAll.model', { model: system.data.embeddings })}</li> : null}
        </ul>
      </ConfirmDialog>
    </>
  );
}
