import { useQueries } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { describeError, downloadAuthedFile } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useNow } from '../../lib/format';
import { useLabels, useLang } from '../../lib/i18n';
import { Badge, Button, EmptyState, ErrorState, Icon, IconButton, LinkButton, PageHeader, Skeleton, Tabs, toast } from '../../ui';
import { ACTIVE_DOCUMENTS, cmsKeys, fetchDocument, useDocuments, withDetailSlot } from './api';
import { ApproveDialog, PublishDialog, RejectDialog } from './Dialogs';
import { primaryAction, timeOf, versionActions } from './lifecycle';
import { AudienceBadge, ByWhen, Notice, ProcessingBadge, useCmsT } from './parts';
import { InjectionNotice } from './VersionCard';
import styles from './ReviewPage.module.css';
import type { DocumentDetailResponse, DocumentListItem, DocumentVersion } from './types';

interface ReviewItem {
  doc: DocumentListItem;
  detail: DocumentDetailResponse;
  version: DocumentVersion;
}

type Dialog = { kind: 'approve' | 'reject'; version: DocumentVersion } | { kind: 'publish'; item: DocumentListItem } | null;

function ReviewCard({ item, onDialog }: { item: ReviewItem; onDialog: (d: Dialog) => void }) {
  const t = useCmsT();
  const labels = useLabels();
  const { lang } = useLang();
  const { user, can } = useAuth();
  const now = useNow(30_000);
  const { doc, detail, version: v } = item;
  const actions = versionActions({ version: v, document: detail.document, jobs: detail.jobs, can, meId: user?.id ?? null, now });
  const approve = actions.find((a) => a.key === 'approve');
  const reject = actions.find((a) => a.key === 'reject');
  const primary = primaryAction(v, actions, detail.document.requires_approval);
  const headingId = `review-${v.id}`;

  const download = () =>
    downloadAuthedFile(`/api/cms/versions/${encodeURIComponent(v.id)}/file`, v.original_filename).catch((e: unknown) =>
      toast.error(describeError(e, lang)),
    );

  return (
    <li className={styles.card} aria-labelledby={headingId}>
      <div className={styles.cardHead}>
        <h2 id={headingId} className={styles.cardTitle}>
          <Link to={`/cms/d/${doc.id}`}>{doc.title}</Link>
        </h2>
        <span className={styles.versionLabel}>{t('common.version', { label: v.version_label })}</span>
      </div>
      <p className={styles.meta}>
        <Badge tone="neutral">{labels.docType(doc.doc_type)}</Badge>
        <AudienceBadge audience={doc.audience} />
        <ProcessingBadge version={v} />
        <span className={styles.muted}>
          <ByWhen when={v.created_at} who={v.created_by} idHint={v.created_by_id} />
        </span>
      </p>
      <InjectionNotice version={v} />
      {v.change_notes ? (
        <div className={styles.notes}>
          <span className={styles.notesLabel}>{t('fact.changeNotes')}</span>
          <p>{v.change_notes}</p>
        </div>
      ) : null}
      {v.summary ? <p className={styles.summary}>{v.summary}</p> : null}
      <div className={styles.actions}>
        {approve ? (
          <Button
            variant={primary === 'approve' ? 'primary' : 'secondary'}
            icon="check"
            disabled={!!approve.blocked}
            onClick={() => onDialog({ kind: 'approve', version: v })}
            aria-describedby={approve.blocked ? `${headingId}-blocked` : undefined}
          >
            {t('act.approve')}
          </Button>
        ) : null}
        {reject ? (
          <Button variant="secondary" onClick={() => onDialog({ kind: 'reject', version: v })}>
            {t('act.reject')}
          </Button>
        ) : null}
        {v.chunk_count > 0 ? (
          <LinkButton variant="ghost" icon="note" to={`/cms/v/${v.id}/chunks`}>
            {t('act.chunks')}
          </LinkButton>
        ) : null}
        <LinkButton variant="ghost" icon="eye" to={`/knowledge/${v.id}`}>
          {t('act.reader')}
        </LinkButton>
        <IconButton icon="download" label={`${t('act.download')}: ${v.original_filename}`} onClick={() => void download()} />
      </div>
      {approve?.blocked ? (
        <p id={`${headingId}-blocked`} className={approve.blocked === 'fourEyes' ? styles.blockedAttention : styles.blocked}>
          <Icon name={approve.blocked === 'fourEyes' ? 'shield' : 'info'} size={16} />
          {t(`blocked.${approve.blocked}`)}
        </p>
      ) : null}
    </li>
  );
}

function ApprovedCard({ doc, onPublish }: { doc: DocumentListItem; onPublish: () => void }) {
  const t = useCmsT();
  const labels = useLabels();
  const { can } = useAuth();
  const v = doc.latest_version;
  if (!v) return null;
  const headingId = `approved-${v.id}`;
  const ready = v.processing_status === 'READY';
  return (
    <li className={styles.card} aria-labelledby={headingId}>
      <div className={styles.cardHead}>
        <h2 id={headingId} className={styles.cardTitle}>
          <Link to={`/cms/d/${doc.id}`}>{doc.title}</Link>
        </h2>
        <span className={styles.versionLabel}>{t('common.version', { label: v.version_label })}</span>
      </div>
      <p className={styles.meta}>
        <Badge tone="neutral">{labels.docType(doc.doc_type)}</Badge>
        <AudienceBadge audience={doc.audience} />
        <ProcessingBadge version={v} />
        {v.approved_at ? (
          <span className={styles.muted}>
            <ByWhen when={v.approved_at} who={v.approved_by} />
          </span>
        ) : null}
      </p>
      <p className={styles.muted}>
        {doc.published_version ? t('publish.replaces', { label: doc.published_version.version_label }) : t('publish.first')}
      </p>
      <div className={styles.actions}>
        {can('knowledge:publish') ? (
          <Button variant="primary" onClick={onPublish} disabled={!ready}>
            {t('act.publish')}
          </Button>
        ) : null}
        <LinkButton variant="ghost" to={`/cms/d/${doc.id}`}>
          {t('review.openDocument')}
        </LinkButton>
      </div>
    </li>
  );
}

export function ReviewPage() {
  const t = useCmsT();
  const { can } = useAuth();
  const canApprove = can('knowledge:approve');
  const [tab, setTab] = useState<'waiting' | 'approved'>('waiting');
  const [dialog, setDialog] = useState<Dialog>(null);
  const docs = useDocuments(ACTIVE_DOCUMENTS);
  const pending = useMemo(() => (docs.data?.documents ?? []).filter((d) => d.status === 'ACTIVE' && d.pending_review > 0), [docs.data]);
  const approved = useMemo(
    () => (docs.data?.documents ?? []).filter((d) => d.status === 'ACTIVE' && d.latest_version?.lifecycle_status === 'APPROVED'),
    [docs.data],
  );

  // No review-queue endpoint (contract 6 Q4): one detail per document with pending versions, 4 at a time.
  const details = useQueries({
    queries: pending.map((d) => ({
      queryKey: cmsKeys.document(d.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => withDetailSlot(() => fetchDocument(d.id, signal)),
    })),
  });

  const items: ReviewItem[] = [];
  const failures: { doc: DocumentListItem; error: unknown; retry: () => void }[] = [];
  pending.forEach((doc, i) => {
    const q = details[i];
    if (!q) return;
    if (q.isError) failures.push({ doc, error: q.error, retry: () => void q.refetch() });
    for (const v of q.data?.versions ?? []) {
      if (v.lifecycle_status === 'IN_REVIEW' && q.data) items.push({ doc, detail: q.data, version: v });
    }
  });
  items.sort((a, b) => (timeOf(a.version.created_at) ?? 0) - (timeOf(b.version.created_at) ?? 0));
  const detailsLoading = details.some((q) => q.isPending);
  const waitingCount = pending.reduce((n, d) => n + d.pending_review, 0);

  const publishTarget = dialog?.kind === 'publish' ? dialog.item : null;

  const waitingPanel = docs.isPending || (detailsLoading && items.length === 0) ? (
    <div className={styles.list} aria-busy="true">
      {[0, 1].map((i) => (
        <Skeleton key={i} height={140} radius="md" />
      ))}
    </div>
  ) : items.length === 0 && failures.length === 0 ? (
    <EmptyState icon="check" title={t('review.emptyWaitingTitle')} body={t('review.emptyWaitingBody')} />
  ) : (
    <>
      {failures.map((f) => (
        <Notice
          key={f.doc.id}
          tone="danger"
          role="alert"
          actions={
            <Button size="sm" icon="refresh" onClick={f.retry}>
              {t('act.retry')}
            </Button>
          }
        >
          {t('review.detailError', { title: f.doc.title })} {describeError(f.error)}
        </Notice>
      ))}
      <ul className={styles.list}>
        {items.map((item) => (
          <ReviewCard key={item.version.id} item={item} onDialog={setDialog} />
        ))}
      </ul>
    </>
  );

  const approvedPanel = docs.isPending ? (
    <Skeleton height={120} radius="md" />
  ) : approved.length === 0 ? (
    <EmptyState icon="check" title={t('review.emptyApprovedTitle')} body={t('review.emptyApprovedBody')} />
  ) : (
    <>
      <p className={styles.note}>{t('review.approvedNote')}</p>
      <ul className={styles.list}>
        {approved.map((d) => (
          <ApprovedCard key={d.id} doc={d} onPublish={() => setDialog({ kind: 'publish', item: d })} />
        ))}
      </ul>
    </>
  );

  return (
    <>
      <PageHeader title={t('review.title')} description={canApprove ? t('review.descriptionApprover') : t('review.descriptionOther')} />
      {docs.isError ? (
        <ErrorState error={docs.error} title={t('review.errorTitle')} onRetry={() => void docs.refetch()} retrying={docs.isFetching} />
      ) : (
        <Tabs
          label={t('review.tabs')}
          value={tab}
          onChange={(id) => setTab(id === 'approved' ? 'approved' : 'waiting')}
          items={[
            {
              id: 'waiting',
              label: t('review.tabWaiting'),
              badge: waitingCount > 0 ? <span className={styles.tabCount}>{waitingCount}</span> : null,
              panel: waitingPanel,
            },
            {
              id: 'approved',
              label: t('review.tabApproved'),
              badge: approved.length > 0 ? <span className={styles.tabCountNeutral}>{approved.length}</span> : null,
              panel: approvedPanel,
            },
          ]}
        />
      )}

      {dialog?.kind === 'approve' ? <ApproveDialog open version={dialog.version} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'reject' ? <RejectDialog open version={dialog.version} onClose={() => setDialog(null)} /> : null}
      {publishTarget?.latest_version ? (
        <PublishDialog
          open
          version={publishTarget.latest_version}
          versions={[publishTarget.latest_version, ...(publishTarget.published_version ? [publishTarget.published_version] : [])]}
          audience={publishTarget.audience}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}
