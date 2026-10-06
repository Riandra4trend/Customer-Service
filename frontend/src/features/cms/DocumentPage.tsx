import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { isApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDateTime, useNow } from '../../lib/format';
import { useLabels, useLang } from '../../lib/i18n';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  LinkButton,
  Menu,
  PageHeader,
  Panel,
  Skeleton,
  Timestamp,
  toast,
  CopyButton,
} from '../../ui';
import { isDocumentMoving, useDeleteVersion, useDocumentDetail, useSystemInfo, useVersionAction } from './api';
import {
  ApproveDialog,
  ArchiveDocumentDialog,
  EditDocumentDialog,
  EditVersionDialog,
  PublishDialog,
  RejectDialog,
  UnpublishDialog,
} from './Dialogs';
import { nextVersionLabel } from './forms';
import { inFlightJob, nextStep, nextWindowChange, servingVersion, timeOf, type NextStep } from './lifecycle';
import { AudienceBadge, Facts, Mono, Notice, useCmsT, type NoticeTone } from './parts';
import { JobsHistory } from './Pipeline';
import { useCmsLive, useLiveProgress } from './realtime';
import { UploadDialog } from './UploadDialog';
import { VersionCard, type VersionDialogKind } from './VersionCard';
import styles from './DocumentPage.module.css';
import type { DocumentDetailResponse, DocumentVersion } from './types';

type DialogState =
  | { kind: VersionDialogKind; version: DocumentVersion }
  | { kind: 'editDoc' }
  | { kind: 'archiveDoc' }
  | { kind: 'upload' }
  | null;

function NextStepCard({ data }: { data: DocumentDetailResponse }) {
  const t = useCmsT();
  const { lang } = useLang();
  const { user, can } = useAuth();
  const now = useNow(30_000);
  const { document: doc, versions } = data;
  const serving = servingVersion(versions, now);
  const step: NextStep = nextStep(doc, versions, now);
  const processingVersion = step.kind === 'processing' ? step.version : null;
  const live = useLiveProgress(processingVersion?.id);
  const job = processingVersion ? inFlightJob(data.jobs, processingVersion.id) : null;
  const percent = live?.progress ?? job?.progress ?? null;

  let tone: NoticeTone = 'neutral';
  let text: string;
  let icon: 'clock' | 'warning' | 'check' | 'refresh' | 'shield' | 'info' | 'upload' = 'info';
  switch (step.kind) {
    case 'archived':
      text = t('next.archived');
      break;
    case 'empty':
      text = t('next.empty');
      icon = 'upload';
      break;
    case 'failed':
      text = t('next.failed', { label: step.version.version_label });
      tone = 'danger';
      icon = 'warning';
      break;
    case 'processing':
      text = t('next.processing', { label: step.version.version_label });
      tone = 'info';
      icon = 'refresh';
      break;
    case 'review': {
      const own = !!user && step.version.created_by_id === user.id;
      const mine = can('knowledge:approve');
      text = mine
        ? own
          ? t('next.reviewOwn', { label: step.version.version_label })
          : t('next.reviewYou', { label: step.version.version_label })
        : t('next.review', { label: step.version.version_label });
      tone = mine && !own ? 'attention' : 'neutral';
      icon = 'clock';
      break;
    }
    case 'publish':
      text = can('knowledge:publish')
        ? t('next.publish', { label: step.version.version_label })
        : t('next.publishWaiting', { label: step.version.version_label });
      tone = can('knowledge:publish') ? 'attention' : 'neutral';
      icon = 'check';
      break;
    case 'submit':
      text = t('next.submit', { label: step.version.version_label });
      tone = can('knowledge:edit') ? 'attention' : 'neutral';
      icon = 'clock';
      break;
    case 'rejected':
      text = t('next.rejected', { label: step.version.version_label });
      tone = can('knowledge:edit') ? 'attention' : 'neutral';
      icon = 'warning';
      break;
    case 'scheduled':
      text = t('next.scheduled', {
        label: step.version.version_label,
        date: formatDateTime(step.version.effective_from ?? '', lang),
      });
      tone = 'info';
      icon = 'clock';
      break;
    default:
      text = t('next.settled');
      icon = 'check';
  }

  const since = serving ? (timeOf(serving.effective_from) ?? timeOf(serving.published_at)) : null;
  return (
    <section className={styles.nextCard} aria-labelledby="cms-next-heading">
      <h2 id="cms-next-heading" className="visually-hidden">
        {t('next.heading')}
      </h2>
      <p className={styles.serving}>
        {serving ? (
          <>
            <span className={styles.liveDot} aria-hidden="true" />
            <span>
              <strong>{t('next.serving', { label: serving.version_label })}</strong>
              {since !== null ? <span className={styles.muted}> {t('next.servingSince', { date: formatDateTime(since, lang) })}</span> : null}
              {serving.lifecycle_status === 'SUPERSEDED' && serving.effective_until ? (
                <span className={styles.muted}> {t('next.servingUntil', { date: formatDateTime(serving.effective_until, lang) })}</span>
              ) : null}
            </span>
          </>
        ) : (
          <span className={styles.muted}>{t('next.nothingLive')}</span>
        )}
      </p>
      {step.kind !== 'settled' || !serving ? (
        <Notice tone={tone} icon={icon} className={styles.nextNotice}>
          <span className={styles.nextText}>{text}</span>
          {percent !== null && step.kind === 'processing' ? (
            <span className={styles.nextPercent}> {t('pipeline.progress', { percent: Math.round(percent) })}</span>
          ) : null}
        </Notice>
      ) : null}
    </section>
  );
}

function AboutPanel({ data }: { data: DocumentDetailResponse }) {
  const t = useCmsT();
  const labels = useLabels();
  const doc = data.document;
  const source = doc.source_url && doc.source_url.trim() ? doc.source_url : null;
  return (
    <Panel title={t('doc.aboutTitle')} headingLevel={2}>
      <Facts
        className={styles.aboutFacts}
        items={[
          {
            label: t('doc.slug'),
            value: (
              <span className={styles.slugRow}>
                <Mono>{doc.slug}</Mono>
                <CopyButton value={doc.slug} />
              </span>
            ),
            wide: true,
          },
          { label: t('doc.type'), value: labels.docType(doc.doc_type) },
          { label: t('doc.category'), value: doc.category?.name ?? <span className={styles.muted}>{t('cell.noCategory')}</span> },
          { label: t('doc.audience'), value: <AudienceBadge audience={doc.audience} /> },
          { label: t('doc.approval'), value: doc.requires_approval ? t('doc.approvalRequired') : t('doc.approvalOptional') },
          {
            label: t('doc.source'),
            wide: true,
            value: source ? (
              <a href={source} target="_blank" rel="noopener noreferrer" className={styles.sourceLink}>
                {source}
                <Icon name="external" size={14} />
              </a>
            ) : (
              <span className={styles.muted}>{t('doc.noSource')}</span>
            ),
          },
          {
            label: t('doc.tags'),
            wide: true,
            value:
              doc.tags.length > 0 ? (
                <span className={styles.tags}>
                  {doc.tags.map((tag) => (
                    <span key={tag} className={styles.tag}>
                      {tag}
                    </span>
                  ))}
                </span>
              ) : (
                <span className={styles.muted}>{t('doc.noTags')}</span>
              ),
          },
          { label: t('doc.created'), value: <Timestamp value={doc.created_at} mode="datetime" /> },
        ]}
      />
    </Panel>
  );
}

function DocumentSkeleton() {
  return (
    <div aria-busy="true" className={styles.skeleton}>
      <Skeleton width="30%" height={14} />
      <Skeleton width="60%" height={28} />
      <Skeleton height={72} radius="md" />
      <Skeleton height={220} radius="md" />
    </div>
  );
}

export function DocumentPage() {
  const t = useCmsT();
  const labels = useLabels();
  const navigate = useNavigate();
  const { documentId } = useParams();
  const [params] = useSearchParams();
  const highlight = params.get('v');
  const { can } = useAuth();
  const live = useCmsLive();
  const system = useSystemInfo();
  const [dialog, setDialog] = useState<DialogState>(null);
  const action = useVersionAction();
  const del = useDeleteVersion();

  const detail = useDocumentDetail(documentId, { live });
  const data = detail.data;
  const refetch = detail.refetch;
  const moving = !!data && isDocumentMoving(data);

  // No event fires when a scheduled version goes live or expires: refetch at that moment.
  useEffect(() => {
    if (!data) return undefined;
    const next = nextWindowChange(data.versions, Date.now());
    if (next === null) return undefined;
    const delay = Math.min(Math.max(next - Date.now() + 1500, 1000), 2_000_000_000);
    const timer = window.setTimeout(() => void refetch(), delay);
    return () => window.clearTimeout(timer);
  }, [data, refetch]);

  // Bring a freshly uploaded version into view once.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!data || !highlight || scrolled.current) return;
    scrolled.current = true;
    document.getElementById(`version-${highlight}`)?.scrollIntoView({ block: 'start' });
  }, [data, highlight]);

  const versionLabels = useMemo(() => new Map((data?.versions ?? []).map((v) => [v.id, v.version_label])), [data]);

  if (detail.isPending) return <DocumentSkeleton />;
  if (detail.isError || !data) {
    if (isApiError(detail.error) && detail.error.status === 404) {
      return (
        <EmptyState
          headingLevel={1}
          icon="document"
          title={t('doc.notFoundTitle')}
          body={t('doc.notFoundBody')}
          action={
            <LinkButton to="/cms" variant="primary" icon="chevron-left">
              {t('doc.back')}
            </LinkButton>
          }
        />
      );
    }
    return (
      <>
        <PageHeader title={t('doc.errorTitle')} back={{ to: '/cms', label: t('doc.back') }} />
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
      </>
    );
  }

  const { document: doc, versions, jobs } = data;
  const active = doc.status === 'ACTIVE';
  const canEdit = can('knowledge:edit') && active;
  const canUpload = can('knowledge:upload') && active;
  const canArchive = can('knowledge:archive') && active;
  const liveVersion = versions.find((v) => v.lifecycle_status === 'PUBLISHED') ?? null;
  const maxNumber = versions.reduce((m, v) => Math.max(m, v.version_number), 0);
  const close = () => setDialog(null);

  const headerActions = (
    <>
      {canUpload ? (
        <Button variant="secondary" icon="upload" onClick={() => setDialog({ kind: 'upload' })}>
          {t('doc.uploadVersion')}
        </Button>
      ) : null}
      {canEdit ? (
        <Button variant="secondary" icon="note" onClick={() => setDialog({ kind: 'editDoc' })}>
          {t('doc.edit')}
        </Button>
      ) : null}
      {canArchive ? (
        <Menu
          label={t('doc.more')}
          align="end"
          items={[{ id: 'archive', label: t('doc.archive'), icon: 'history', tone: 'danger', onSelect: () => setDialog({ kind: 'archiveDoc' }) }]}
          trigger={(props) => <IconButton {...props} icon="more" variant="secondary" label={t('doc.more')} />}
        />
      ) : null}
    </>
  );

  return (
    <>
      <PageHeader
        back={{ to: '/cms', label: t('doc.back') }}
        title={doc.title}
        meta={
          <span className={styles.meta}>
            <Badge tone="neutral">{labels.docType(doc.doc_type)}</Badge>
            <AudienceBadge audience={doc.audience} />
            {doc.category ? <span className={styles.muted}>{doc.category.name}</span> : null}
            {doc.status === 'ARCHIVED' ? <Badge tone="neutral">{t('docStatus.ARCHIVED')}</Badge> : null}
          </span>
        }
        actions={canUpload || canEdit || canArchive ? headerActions : null}
      />

      {doc.status === 'ARCHIVED' ? (
        <Notice tone="neutral" icon="lock" className={styles.banner}>
          {t('doc.archivedBanner')}
        </Notice>
      ) : null}

      <NextStepCard data={data} />

      {!live && moving ? <p className={styles.offline}>{t('common.liveOffline')}</p> : null}

      <div className={styles.layout}>
        <section className={styles.main} aria-labelledby="cms-versions-heading">
          <div className={styles.sectionHead}>
            <h2 id="cms-versions-heading" className={styles.sectionTitle}>
              {t('versions.title')}
            </h2>
            <span className={styles.muted}>{t('versions.count', { count: versions.length })}</span>
          </div>
          {versions.length === 0 ? (
            <EmptyState
              compact
              headingLevel={3}
              icon="document"
              title={t('versions.empty')}
              body={t('versions.emptyBody')}
              action={
                canUpload ? (
                  <Button variant="primary" icon="upload" onClick={() => setDialog({ kind: 'upload' })}>
                    {t('doc.uploadVersion')}
                  </Button>
                ) : null
              }
            />
          ) : (
            versions.map((v, i) => (
              <VersionCard
                key={v.id}
                version={v}
                document={doc}
                jobs={jobs}
                currentEmbeddingModel={system.data?.embeddings ?? null}
                defaultExpanded={(i === 0 && v.lifecycle_status !== 'ARCHIVED') || v.id === highlight}
                highlighted={v.id === highlight}
                onDialog={(kind, version) => setDialog({ kind, version })}
              />
            ))
          )}
        </section>

        <aside className={styles.aside}>
          <AboutPanel data={data} />
          <Panel title={t('jobsHistory.title')} headingLevel={2} flush>
            <JobsHistory jobs={jobs} versionLabels={versionLabels} />
          </Panel>
        </aside>
      </div>

      {dialog?.kind === 'approve' ? <ApproveDialog open version={dialog.version} onClose={close} /> : null}
      {dialog?.kind === 'reject' ? <RejectDialog open version={dialog.version} onClose={close} /> : null}
      {dialog?.kind === 'publish' ? (
        <PublishDialog open version={dialog.version} versions={versions} audience={doc.audience} onClose={close} />
      ) : null}
      {dialog?.kind === 'unpublish' ? <UnpublishDialog open version={dialog.version} versions={versions} onClose={close} /> : null}
      {dialog?.kind === 'edit' ? <EditVersionDialog open version={dialog.version} onClose={close} /> : null}
      {dialog?.kind === 'archive' ? (
        <ConfirmDialog
          open
          onClose={close}
          title={t('archiveVersion.title', { label: dialog.version.version_label })}
          description={
            dialog.version.lifecycle_status === 'SUPERSEDED'
              ? `${t('archiveVersion.body')} ${t('archiveVersion.superseded')}`
              : t('archiveVersion.body')
          }
          confirmLabel={t('archiveVersion.confirm')}
          tone="danger"
          onConfirm={() =>
            action
              .mutateAsync({ versionId: dialog.version.id, action: 'archive' })
              .then(() => toast.success(t('done.archive', { label: dialog.version.version_label })))
          }
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          open
          onClose={close}
          title={t('delete.title', { label: dialog.version.version_label })}
          description={t('delete.body')}
          confirmLabel={t('delete.confirm')}
          tone="danger"
          onConfirm={() =>
            del
              .mutateAsync({ versionId: dialog.version.id, documentId: doc.id })
              .then(() => toast.success(t('done.delete', { label: dialog.version.version_label })))
          }
        />
      ) : null}
      {dialog?.kind === 'editDoc' ? <EditDocumentDialog open document={doc} onClose={close} /> : null}
      {dialog?.kind === 'archiveDoc' ? <ArchiveDocumentDialog open document={doc} liveVersion={liveVersion} onClose={close} /> : null}
      <UploadDialog
        open={dialog?.kind === 'upload'}
        onClose={close}
        target={{ kind: 'version', documentId: doc.id, documentTitle: doc.title, nextLabel: nextVersionLabel(versions.length, maxNumber) }}
        onUploaded={({ versionId, label }) => {
          close();
          toast.success(t('upload.versionSuccess', { label }));
          void navigate(`/cms/d/${doc.id}?v=${versionId}`, { replace: true });
        }}
      />
    </>
  );
}
