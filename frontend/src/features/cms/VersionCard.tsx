import { useId, useState } from 'react';
import { Link } from 'react-router';
import { describeError, downloadAuthedFile } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatBytes, formatNumber, useNow } from '../../lib/format';
import { useLabels, useLang } from '../../lib/i18n';
import { Badge, Button, cx, Icon, IconButton, LinkButton, Menu, toast, type MenuEntry } from '../../ui';
import { useReindexVersion, useVersionAction } from './api';
import { classifyProcessingError, parseWarning } from './forms';
import {
  hasInjectionWarning,
  inFlightJob,
  isProcessing,
  latestJob,
  primaryAction,
  versionActions,
  type ActionState,
  type BlockReason,
  type VersionActionKey,
} from './lifecycle';
import { ByWhen, Facts, LifecycleBadge, LiveStateTag, Mono, Notice, ProcessingBadge, useCmsT, WindowText } from './parts';
import { PipelineSteps } from './Pipeline';
import styles from './VersionCard.module.css';
import type { DocumentDetail, DocumentVersion, IngestionJob } from './types';

export type VersionDialogKind = 'approve' | 'reject' | 'publish' | 'unpublish' | 'edit' | 'archive' | 'delete';

export interface VersionCardProps {
  version: DocumentVersion;
  document: DocumentDetail;
  jobs: readonly IngestionJob[];
  currentEmbeddingModel: string | null;
  defaultExpanded: boolean;
  highlighted: boolean;
  onDialog: (kind: VersionDialogKind, version: DocumentVersion) => void;
}

const DIALOG_ACTIONS: readonly VersionActionKey[] = ['approve', 'reject', 'publish', 'unpublish', 'edit', 'archive', 'delete'];

export function InjectionNotice({ version }: { version: DocumentVersion }) {
  const t = useCmsT();
  const warning = version.warnings.map(parseWarning).find((w) => w.kind === 'injection');
  if (!warning || warning.kind !== 'injection') return null;
  return (
    <Notice
      tone="attention"
      icon="shield"
      title={t('warn.injectionTitle')}
      actions={
        version.chunk_count > 0 ? (
          <Link to={`/cms/v/${version.id}/chunks?flagged=1`} className={styles.noticeLink}>
            {t('warn.viewFlagged')}
          </Link>
        ) : null
      }
    >
      <p>{t('warn.injectionBody')}</p>
      {warning.fragments.length > 0 ? (
        <div className={styles.fragments}>
          <span className={styles.fragmentsLabel}>{t('warn.injectionFragments')}</span>
          <ul className={styles.fragmentList}>
            {warning.fragments.map((f, i) => (
              <li key={i}>
                <q className={styles.fragment}>{f}</q>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Notice>
  );
}

function OtherWarnings({ version }: { version: DocumentVersion }) {
  const t = useCmsT();
  const others = version.warnings.map(parseWarning).filter((w) => w.kind !== 'injection');
  if (others.length === 0) return null;
  return (
    <Notice tone="neutral" title={t('warn.otherTitle')}>
      <ul className={styles.warningList}>
        {others.map((w, i) => (
          <li key={i}>
            {w.kind === 'blankPage'
              ? t('warn.blankPage', { page: w.page })
              : w.kind === 'ocrMissing'
                ? t('warn.ocrMissing', { page: w.page })
                : w.kind === 'ocrFailed'
                  ? t('warn.ocrFailed', { page: w.page, reason: w.reason })
                  : w.kind === 'other'
                    ? w.text
                    : null}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

function ProcessingError({ version }: { version: DocumentVersion }) {
  const t = useCmsT();
  if (!version.error) return null;
  const kind = classifyProcessingError(version.error);
  const live = version.processing_status === 'READY';
  return (
    <Notice tone={live ? 'attention' : 'danger'} title={t('err.title')} role={undefined}>
      <p>{t(`err.${kind}`)}</p>
      <p className={styles.serverMessage}>
        <span className={styles.serverLabel}>{t('err.serverMessage')}:</span> <Mono>{version.error}</Mono>
      </p>
    </Notice>
  );
}

export function VersionCard({ version: v, document: doc, jobs, currentEmbeddingModel, defaultExpanded, highlighted, onDialog }: VersionCardProps) {
  const t = useCmsT();
  const labels = useLabels();
  const { lang } = useLang();
  const { user, can } = useAuth();
  const now = useNow(30_000);
  const headingId = useId();
  const detailsId = useId();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const action = useVersionAction();
  const reindex = useReindexVersion();
  const label = v.version_label;

  const actions = versionActions({ version: v, document: doc, jobs, can, meId: user?.id ?? null, now });
  const primary = primaryAction(v, actions, doc.requires_approval);
  const find = (k: VersionActionKey): ActionState | undefined => actions.find((a) => a.key === k);
  const job = latestJob(jobs, v.id);
  const running = inFlightJob(jobs, v.id);
  const showPipeline = !!job && (!!running || isProcessing(v.processing_status) || (v.processing_status === 'FAILED' && job.status === 'FAILED'));

  const run = (key: VersionActionKey) => {
    if (DIALOG_ACTIONS.includes(key)) {
      onDialog(key as VersionDialogKind, v);
      return;
    }
    if (key === 'submit') {
      action.mutate(
        { versionId: v.id, action: 'submit' },
        {
          onSuccess: () => toast.success(t('done.submit', { label })),
          onError: (e) => toast.error(describeError(e, lang)),
        },
      );
    } else if (key === 'reindex') {
      reindex.mutate(
        { versionId: v.id, documentId: v.document_id },
        {
          onSuccess: () => toast.success(t('done.reindex', { label })),
          onError: (e) => toast.error(describeError(e, lang)),
        },
      );
    }
  };

  const download = () => {
    downloadAuthedFile(`/api/cms/versions/${encodeURIComponent(v.id)}/file`, v.original_filename).catch(() =>
      toast.error(t('download.failed')),
    );
  };

  const actionLabel = (key: VersionActionKey): string => {
    if (key === 'reindex' && v.processing_status === 'FAILED') return t('act.retry');
    return t(`act.${key}`);
  };

  const blockedText = (reason: BlockReason): string => t(`blocked.${reason}`);
  const primaryState = primary ? find(primary) : undefined;
  const inline: VersionActionKey[] = [];
  if (primary === 'approve' && find('reject')) inline.push('reject');
  if (find('unpublish')) inline.push('unpublish');
  if (primary !== 'submit' && find('submit') && v.lifecycle_status === 'REJECTED') inline.push('submit');

  const menuKeys: VersionActionKey[] = (['submit', 'edit', 'reindex', 'archive', 'delete'] as const).filter(
    (k) => k !== primary && !inline.includes(k) && !!find(k),
  );
  const menuItems: MenuEntry[] = [
    { type: 'link', id: 'reader', label: t('act.reader'), icon: 'eye', to: `/knowledge/${v.id}` },
    ...(menuKeys.length > 0 ? [{ type: 'separator' as const, id: 'sep' }] : []),
    ...menuKeys.map((k) => ({
      id: k,
      label: actionLabel(k),
      icon: k === 'reindex' ? ('refresh' as const) : k === 'edit' ? ('note' as const) : k === 'delete' ? ('close' as const) : k === 'archive' ? ('history' as const) : ('send' as const),
      disabled: !!find(k)?.blocked || (k === 'reindex' && reindex.isPending),
      tone: k === 'delete' || k === 'archive' ? ('danger' as const) : undefined,
      onSelect: () => run(k),
    })),
  ];

  const staleEmbedding = !!currentEmbeddingModel && !!v.embedding_model && v.embedding_model !== currentEmbeddingModel;
  const detectedMismatch = !!v.detected_type && v.detected_type !== doc.doc_type;
  const rejected = v.lifecycle_status === 'REJECTED';

  const facts = [
    { label: t('fact.window'), value: <WindowText from={v.effective_from} until={v.effective_until} /> },
    { label: t('fact.uploaded'), value: <ByWhen when={v.created_at} who={v.created_by} idHint={v.created_by_id} /> },
    ...(v.approved_at ? [{ label: t('fact.approved'), value: <ByWhen when={v.approved_at} who={v.approved_by} /> }] : []),
    ...(v.published_at ? [{ label: t('fact.published'), value: <ByWhen when={v.published_at} who={v.published_by} /> }] : []),
    {
      label: t('fact.content'),
      value:
        v.processing_status === 'READY' || v.chunk_count > 0 ? (
          <span>
            {[
              v.page_count !== null ? t('fact.pages', { count: v.page_count }) : null,
              t('fact.chars', { count: formatNumber(v.extracted_chars, lang) }),
              t('fact.chunks', { count: v.chunk_count }),
              v.ocr_used ? t('fact.ocrUsed', { count: v.ocr_pages }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ) : (
          <span className={styles.muted}>{t('fact.notProcessed')}</span>
        ),
    },
    {
      label: t('fact.embedding'),
      value: v.embedding_model ? (
        <span className={styles.stack}>
          <Mono>{v.embedding_model}</Mono>
          {staleEmbedding ? <span className={styles.warnText}>{t('fact.embeddingStale', { current: currentEmbeddingModel ?? '' })}</span> : null}
        </span>
      ) : (
        <span className={styles.muted}>-</span>
      ),
    },
    ...(v.detected_type || v.detected_domain
      ? [
          {
            label: t('fact.detected'),
            value: (
              <span className={styles.stack}>
                <span>
                  {[v.detected_type ? labels.docType(v.detected_type) : null, v.detected_domain ? t(`domain.${v.detected_domain}`) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {detectedMismatch ? <span className={styles.muted}>{t('fact.detectedMismatch', { type: labels.docType(doc.doc_type) })}</span> : null}
              </span>
            ),
          },
        ]
      : []),
    ...(v.summary ? [{ label: t('fact.summary'), value: <p className={styles.prose}>{v.summary}</p>, wide: true }] : []),
    ...(v.change_notes ? [{ label: t('fact.changeNotes'), value: <p className={styles.prose}>{v.change_notes}</p>, wide: true }] : []),
    ...(v.review_note && !rejected ? [{ label: t('fact.reviewNote'), value: <p className={styles.prose}>{v.review_note}</p>, wide: true }] : []),
  ];

  return (
    <article
      id={`version-${v.id}`}
      className={cx(styles.card, highlighted && styles.highlighted, v.lifecycle_status === 'ARCHIVED' && styles.archived)}
      aria-labelledby={headingId}
    >
      <header className={styles.head}>
        <div className={styles.titleRow}>
          <h3 id={headingId} className={styles.title}>
            {t('common.version', { label })}
          </h3>
          <span className={styles.number}>{t('version.number', { n: v.version_number })}</span>
          {highlighted ? <Badge tone="brand">{t('version.new')}</Badge> : null}
        </div>
        <div className={styles.badges}>
          <LifecycleBadge lifecycle={v.lifecycle_status} />
          <ProcessingBadge version={v} showReady={v.lifecycle_status !== 'ARCHIVED'} />
          <LiveStateTag version={v} />
          {hasInjectionWarning(v) ? (
            <Badge tone="attention" icon="shield">
              {t('cell.flagged')}
            </Badge>
          ) : null}
        </div>
      </header>

      <div className={styles.fileRow}>
        <Icon name={v.mime_type.startsWith('image/') ? 'image' : 'document'} size={18} />
        <span className={styles.fileName}>{v.original_filename}</span>
        <span className={styles.muted}>{formatBytes(v.file_size, lang)}</span>
        <IconButton icon="download" size="sm" label={`${t('act.download')}: ${v.original_filename}`} onClick={download} />
      </div>

      {rejected && v.review_note ? (
        <Notice tone="danger" title={t('fact.rejectionReason')}>
          <p className={styles.prose}>{v.review_note}</p>
        </Notice>
      ) : null}
      <ProcessingError version={v} />
      <InjectionNotice version={v} />
      {showPipeline && job ? <PipelineSteps job={job} versionLabel={label} /> : null}

      {expanded ? (
        <div id={detailsId} className={styles.details}>
          <Facts items={facts} />
          <OtherWarnings version={v} />
          {!showPipeline && job ? <PipelineSteps job={job} versionLabel={label} /> : null}
        </div>
      ) : null}

      <footer className={styles.actions}>
        <div className={styles.actionButtons}>
          {primary && primaryState ? (
            <Button
              variant="primary"
              onClick={() => run(primary)}
              disabled={!!primaryState.blocked}
              loading={(primary === 'submit' && action.isPending) || (primary === 'reindex' && reindex.isPending)}
              aria-describedby={primaryState.blocked ? `${headingId}-blocked` : undefined}
            >
              {actionLabel(primary)}
            </Button>
          ) : null}
          {inline.map((k) => (
            <Button
              key={k}
              variant="secondary"
              onClick={() => run(k)}
              disabled={!!find(k)?.blocked}
              loading={k === 'submit' && action.isPending}
            >
              {actionLabel(k)}
            </Button>
          ))}
          {v.chunk_count > 0 ? (
            <LinkButton to={`/cms/v/${v.id}/chunks`} variant="ghost" icon="note">
              {t('act.chunks')}
            </LinkButton>
          ) : null}
          <Button
            variant="ghost"
            iconEnd={expanded ? 'chevron-up' : 'chevron-down'}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            onClick={() => setExpanded((x) => !x)}
          >
            {t('version.showDetails')}
            <span className="visually-hidden"> {t('common.version', { label })}</span>
          </Button>
          <span className={styles.menuSlot}>
            <Menu
              label={t('act.more', { label })}
              align="end"
              items={menuItems}
              trigger={(props) => <IconButton {...props} icon="more" label={t('act.more', { label })} />}
            />
          </span>
        </div>
        {primaryState?.blocked ? (
          <p id={`${headingId}-blocked`} className={cx(styles.blocked, primaryState.blocked === 'fourEyes' && styles.blockedAttention)}>
            <Icon name={primaryState.blocked === 'fourEyes' ? 'shield' : 'info'} size={16} />
            {blockedText(primaryState.blocked)}
          </p>
        ) : null}
      </footer>
    </article>
  );
}
