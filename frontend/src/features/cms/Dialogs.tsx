/**
 * Dialogs for version and document actions (contract 5.4). Each shows the consequence in plain words before
 * the person commits, validates on the client first and keeps server errors inline so they can retry.
 */
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { describeError } from '../../lib/api';
import { formatDateTime, useNow } from '../../lib/format';
import { commonMessages, useLang, useT } from '../../lib/i18n';
import { Button, Checkbox, Dialog, RadioGroup, Select, TextArea, TextField, toast } from '../../ui';
import {
  useArchiveDocument,
  useCategories,
  usePatchDocument,
  usePatchVersion,
  useVersionAction,
} from './api';
import {
  isHttpUrl,
  isoToWibInput,
  MAX_ARCHIVE_REASON,
  MAX_NOTE,
  MAX_SOURCE_URL,
  MAX_TITLE,
  MAX_VERSION_LABEL,
  wibInputToIso,
} from './forms';
import { hasInjectionWarning, publishPlan, timeOf, unpublishOutcome } from './lifecycle';
import { Mono, Notice, useCmsT } from './parts';
import { TagInput } from './TagInput';
import styles from './Forms.module.css';
import type { Audience, DocumentDetail, DocumentPatchRequest, DocumentVersion, VersionPatchRequest } from './types';

// ---------------------------------------------------------------------------------------------
// Generic form dialog
// ---------------------------------------------------------------------------------------------

export interface FormDialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  /** Return false to keep the dialog open without an error (client validation shown on fields). */
  onSubmit: () => Promise<unknown> | false;
  children?: ReactNode;
  confirmDisabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export function FormDialog({ open, onClose, title, description, confirmLabel, tone = 'primary', onSubmit, children, confirmDisabled, size = 'md' }: FormDialogProps) {
  const tc = useT(commonMessages);
  const { lang } = useLang();
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setError(null);
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || confirmDisabled) return;
    setError(null);
    const result = onSubmit();
    if (result === false) return;
    setBusy(true);
    try {
      await result;
      onClose();
    } catch (caught) {
      setError(describeError(caught, lang));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      title={title}
      description={description}
      size={size}
      error={error}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {tc('action.cancel')}
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} type="submit" form={formId} loading={busy} disabled={confirmDisabled}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
        {children}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Approve / reject
// ---------------------------------------------------------------------------------------------

export function ApproveDialog({ version, open, onClose }: { version: DocumentVersion; open: boolean; onClose: () => void }) {
  const t = useCmsT();
  const action = useVersionAction();
  const [note, setNote] = useState('');
  const label = version.version_label;
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('approve.title', { label })}
      description={t('approve.body')}
      confirmLabel={t('approve.confirm')}
      onSubmit={() =>
        action
          .mutateAsync({ versionId: version.id, action: 'approve', body: { note: note.trim() || null } })
          .then(() => toast.success(t('done.approve', { label })))
      }
    >
      {hasInjectionWarning(version) ? <Notice tone="attention">{t('approve.injection')}</Notice> : null}
      <TextArea
        label={t('approve.note')}
        hint={t('approve.noteHint')}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={MAX_NOTE}
        minRows={2}
      />
    </FormDialog>
  );
}

export function RejectDialog({ version, open, onClose }: { version: DocumentVersion; open: boolean; onClose: () => void }) {
  const t = useCmsT();
  const action = useVersionAction();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const label = version.version_label;
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('reject.title', { label })}
      description={t('reject.body')}
      confirmLabel={t('reject.confirm')}
      tone="danger"
      onSubmit={() => {
        if (!note.trim()) {
          setError(t('reject.required'));
          return false;
        }
        return action
          .mutateAsync({ versionId: version.id, action: 'reject', body: { note: note.trim() } })
          .then(() => toast.success(t('done.reject', { label })));
      }}
    >
      <TextArea
        label={t('reject.note')}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
          if (error) setError(null);
        }}
        required
        requiredMarker={t('common.required')}
        error={error}
        maxLength={MAX_NOTE}
        minRows={3}
        data-autofocus
      />
    </FormDialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Publish / unpublish
// ---------------------------------------------------------------------------------------------

type StartChoice = 'now' | 'version' | 'schedule';

export function PublishDialog({
  version,
  versions,
  audience,
  open,
  onClose,
}: {
  version: DocumentVersion;
  versions: readonly DocumentVersion[];
  audience: Audience;
  open: boolean;
  onClose: () => void;
}) {
  const t = useCmsT();
  const { lang } = useLang();
  const now = useNow(30_000);
  const action = useVersionAction();
  const hasOwnStart = !!version.effective_from;
  const [choice, setChoice] = useState<StartChoice>(hasOwnStart ? 'version' : 'now');
  const [at, setAt] = useState('');
  const [atError, setAtError] = useState<string | null>(null);
  const label = version.version_label;

  const chosenIso = choice === 'schedule' ? wibInputToIso(at) : null;
  const chosenStart = choice === 'now' ? now : choice === 'schedule' ? (chosenIso ? Date.parse(chosenIso) : null) : null;
  const plan = publishPlan(versions, version, chosenStart, now);
  const blocked = plan.blocked !== null;

  const options = [
    { value: 'now' as const, label: t('publish.now') },
    ...(hasOwnStart ? [{ value: 'version' as const, label: t('publish.versionDate', { date: formatDateTime(version.effective_from ?? '', lang) }) }] : []),
    { value: 'schedule' as const, label: t('publish.schedule') },
  ];

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('publish.title', { label })}
      confirmLabel={plan.scheduled ? t('publish.confirmSchedule') : t('publish.confirm')}
      confirmDisabled={blocked}
      onSubmit={() => {
        if (choice === 'schedule' && !chosenIso) {
          setAtError(t('publish.pickTime'));
          return false;
        }
        // "Now" overrides a date stored on the version; otherwise the server picks version date or now.
        const effective_from = choice === 'schedule' ? chosenIso : choice === 'now' && hasOwnStart ? new Date().toISOString() : null;
        return action
          .mutateAsync({ versionId: version.id, action: 'publish', body: effective_from ? { effective_from } : {} })
          .then(() =>
            toast.success(
              plan.scheduled
                ? t('done.schedule', { label, date: formatDateTime(plan.start, lang) })
                : t('done.publish', { label }),
            ),
          );
      }}
    >
      <p>{plan.replaces ? t('publish.replaces', { label: plan.replaces.version_label }) : t('publish.first')}</p>
      {audience === 'INTERNAL' ? <Notice tone="neutral">{t('publish.internal')}</Notice> : null}
      {plan.blocked === 'windowEnded' ? (
        <Notice tone="danger">{t('blocked.windowEnded')}</Notice>
      ) : (
        <>
          <RadioGroup<StartChoice> legend={t('publish.when')} value={choice} onChange={setChoice} options={options} />
          {choice === 'schedule' ? (
            <TextField
              label={t('publish.startsAt')}
              type="datetime-local"
              value={at}
              onChange={(e) => {
                setAt(e.target.value);
                setAtError(null);
              }}
              error={atError}
            />
          ) : null}
          {plan.blocked === 'untilBeforeStart' ? <Notice tone="danger">{t('publish.untilBeforeStart')}</Notice> : null}
          {plan.scheduled && !blocked ? <Notice tone="info">{t('publish.scheduledNote')}</Notice> : null}
          {plan.backdated && !blocked ? <Notice tone="attention">{t('publish.backdated')}</Notice> : null}
          {plan.olderThanLive && plan.replaces ? (
            <Notice tone="attention">{t('publish.older', { n: version.version_number, live: plan.replaces.version_number })}</Notice>
          ) : null}
        </>
      )}
    </FormDialog>
  );
}

export function UnpublishDialog({
  version,
  versions,
  open,
  onClose,
}: {
  version: DocumentVersion;
  versions: readonly DocumentVersion[];
  open: boolean;
  onClose: () => void;
}) {
  const t = useCmsT();
  const action = useVersionAction();
  const [reason, setReason] = useState('');
  const outcome = unpublishOutcome(versions, version);
  const label = version.version_label;
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('unpublish.title', { label })}
      confirmLabel={t('unpublish.confirm')}
      tone="danger"
      onSubmit={() =>
        action
          .mutateAsync({ versionId: version.id, action: 'unpublish', body: { note: reason.trim() || null } })
          .then(() => toast.success(t('done.unpublish', { label })))
      }
    >
      {outcome.restored ? (
        <Notice tone="info">{t('unpublish.restores', { label: outcome.restored.version_label })}</Notice>
      ) : outcome.candidateNotReady ? (
        <Notice tone="attention">{t('unpublish.notReady', { label: outcome.candidateNotReady.version_label })}</Notice>
      ) : (
        <Notice tone="attention">{t('unpublish.nothing')}</Notice>
      )}
      <TextArea
        label={t('unpublish.reason')}
        hint={t('unpublish.reasonHint')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={MAX_ARCHIVE_REASON}
        minRows={2}
      />
    </FormDialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Edit version
// ---------------------------------------------------------------------------------------------

export function EditVersionDialog({ version, open, onClose }: { version: DocumentVersion; open: boolean; onClose: () => void }) {
  const t = useCmsT();
  const patch = usePatchVersion();
  const [label, setLabel] = useState(version.version_label);
  const [from, setFrom] = useState(isoToWibInput(version.effective_from));
  const [until, setUntil] = useState(isoToWibInput(version.effective_until));
  const [notes, setNotes] = useState(version.change_notes ?? '');
  const [errors, setErrors] = useState<{ label?: string; from?: string; until?: string }>({});
  const [nothing, setNothing] = useState(false);

  const build = (): VersionPatchRequest | null => {
    const next: typeof errors = {};
    const body: VersionPatchRequest = {};
    const l = label.trim();
    if (!l || l.length > MAX_VERSION_LABEL) next.label = t('field.versionLabelTooLong');
    else if (l !== version.version_label) body.version_label = l;
    const fromIso = wibInputToIso(from);
    const untilIso = wibInputToIso(until);
    if (!from && version.effective_from) next.from = t('editVersion.keepDates');
    if (!until && version.effective_until) next.until = t('editVersion.keepDates');
    if (fromIso && from !== isoToWibInput(version.effective_from)) body.effective_from = fromIso;
    if (untilIso && until !== isoToWibInput(version.effective_until)) body.effective_until = untilIso;
    const effFrom = timeOf(fromIso ?? version.effective_from);
    const effUntil = timeOf(untilIso ?? version.effective_until);
    if (effFrom !== null && effUntil !== null && effUntil <= effFrom) next.until = t('field.effectiveOrder');
    if (notes.trim() !== (version.change_notes ?? '').trim()) body.change_notes = notes.trim();
    setErrors(next);
    if (Object.keys(next).length > 0) return null;
    return body;
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('editVersion.title', { label: version.version_label })}
      confirmLabel={t('editVersion.save')}
      onSubmit={() => {
        const body = build();
        if (!body) return false;
        if (Object.keys(body).length === 0) {
          setNothing(true);
          return false;
        }
        return patch.mutateAsync({ versionId: version.id, body }).then(() => toast.success(t('done.saved')));
      }}
    >
      {version.lifecycle_status === 'APPROVED' ? <Notice tone="attention">{t('editVersion.approvedWarning')}</Notice> : null}
      <TextField
        label={t('field.versionLabel')}
        value={label}
        onChange={(e) => {
          setLabel(e.target.value);
          setNothing(false);
        }}
        maxLength={MAX_VERSION_LABEL}
        error={errors.label}
        className="mono"
      />
      <div className={styles.grid2}>
        <TextField
          label={t('field.effectiveFrom')}
          type="datetime-local"
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            setNothing(false);
          }}
          error={errors.from}
        />
        <TextField
          label={t('field.effectiveUntil')}
          type="datetime-local"
          value={until}
          onChange={(e) => {
            setUntil(e.target.value);
            setNothing(false);
          }}
          error={errors.until}
        />
      </div>
      <TextArea
        label={t('field.changeNotes')}
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          setNothing(false);
        }}
        maxLength={MAX_NOTE}
        minRows={2}
      />
      {nothing ? <p className={styles.hintLine} role="status">{t('editVersion.nothing')}</p> : null}
    </FormDialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Document: edit details, archive
// ---------------------------------------------------------------------------------------------

export function EditDocumentDialog({ document: doc, open, onClose }: { document: DocumentDetail; open: boolean; onClose: () => void }) {
  const t = useCmsT();
  const patch = usePatchDocument(doc.id);
  const categories = useCategories();
  const [title, setTitle] = useState(doc.title);
  const [sourceUrl, setSourceUrl] = useState(doc.source_url ?? '');
  const [tags, setTags] = useState<string[]>(doc.tags);
  const [audience, setAudience] = useState<Audience>(doc.audience);
  const [category, setCategory] = useState(doc.category?.slug ?? '');
  const [requiresApproval, setRequiresApproval] = useState(doc.requires_approval);
  const [errors, setErrors] = useState<{ title?: string; sourceUrl?: string }>({});
  const [nothing, setNothing] = useState(false);

  const build = (): DocumentPatchRequest | null => {
    const next: typeof errors = {};
    const body: DocumentPatchRequest = {};
    const tt = title.trim();
    if (!tt) next.title = t('field.titleRequired');
    else if (tt.length > MAX_TITLE) next.title = t('field.titleTooLong');
    else if (tt !== doc.title) body.title = tt;
    const url = sourceUrl.trim();
    if (url.length > MAX_SOURCE_URL) next.sourceUrl = t('field.sourceUrlTooLong');
    else if (url && !isHttpUrl(url)) next.sourceUrl = t('field.sourceUrlInvalid');
    else if (url !== (doc.source_url ?? '')) body.source_url = url;
    if (tags.join('\u0000') !== doc.tags.join('\u0000')) body.tags = tags;
    if (audience !== doc.audience) body.audience = audience;
    if (category && category !== (doc.category?.slug ?? '')) body.category_slug = category;
    if (requiresApproval !== doc.requires_approval) body.requires_approval = requiresApproval;
    setErrors(next);
    return Object.keys(next).length > 0 ? null : body;
  };

  const categoryOptions = (categories.data?.categories ?? []).map((c) => ({ value: c.slug, label: c.name }));

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('editDoc.title')}
      confirmLabel={t('editVersion.save')}
      size="lg"
      onSubmit={() => {
        const body = build();
        if (!body) return false;
        if (Object.keys(body).length === 0) {
          setNothing(true);
          return false;
        }
        return patch.mutateAsync(body).then(() => toast.success(t('done.saved')));
      }}
    >
      <TextField
        label={t('field.title')}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setNothing(false);
        }}
        maxLength={MAX_TITLE}
        required
        requiredMarker={t('common.required')}
        error={errors.title}
      />
      <div className={styles.grid2}>
        <Select
          label={t('field.category')}
          hint={t('editDoc.categoryHint')}
          options={categoryOptions}
          placeholder={doc.category ? undefined : t('field.categoryAuto')}
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setNothing(false);
          }}
        />
        <TextField
          label={t('field.sourceUrl')}
          hint={t('editDoc.sourceClear')}
          type="url"
          inputMode="url"
          value={sourceUrl}
          onChange={(e) => {
            setSourceUrl(e.target.value);
            setNothing(false);
          }}
          maxLength={MAX_SOURCE_URL}
          error={errors.sourceUrl}
          placeholder="https://"
        />
      </div>
      <RadioGroup<Audience>
        legend={t('field.audience')}
        value={audience}
        onChange={(v) => {
          setAudience(v);
          setNothing(false);
        }}
        options={[
          { value: 'PUBLIC', label: t('audience.PUBLIC'), hint: t('field.audiencePublicHint') },
          { value: 'INTERNAL', label: t('audience.INTERNAL'), hint: t('field.audienceInternalHint') },
        ]}
      />
      {audience === 'INTERNAL' && doc.audience === 'PUBLIC' ? <Notice tone="attention">{t('editDoc.internalWarning')}</Notice> : null}
      <TagInput
        label={t('field.tags')}
        hint={t('field.tagsHint')}
        value={tags}
        onChange={(v) => {
          setTags(v);
          setNothing(false);
        }}
      />
      <Checkbox
        label={t('editDoc.requiresApproval')}
        description={t('editDoc.requiresApprovalHint')}
        checked={requiresApproval}
        onChange={(e) => {
          setRequiresApproval(e.target.checked);
          setNothing(false);
        }}
      />
      {nothing ? <p className={styles.hintLine} role="status">{t('editVersion.nothing')}</p> : null}
    </FormDialog>
  );
}

export function ArchiveDocumentDialog({
  document: doc,
  liveVersion,
  open,
  onClose,
}: {
  document: DocumentDetail;
  liveVersion: DocumentVersion | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useCmsT();
  const archive = useArchiveDocument(doc.id);
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('archiveDoc.title')}
      description={doc.title}
      confirmLabel={t('archiveDoc.confirm')}
      tone="danger"
      onSubmit={() =>
        archive.mutateAsync({ reason: reason.trim() || null }).then(() => toast.success(t('done.docArchived')))
      }
    >
      <Notice tone="danger">{t('archiveDoc.body')}</Notice>
      {liveVersion ? (
        <p>
          {t('archiveDoc.live', { label: liveVersion.version_label })} <Mono>{liveVersion.original_filename}</Mono>
        </p>
      ) : null}
      <TextArea
        label={t('archiveDoc.reason')}
        hint={t('archiveDoc.reasonHint')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={MAX_ARCHIVE_REASON}
        minRows={2}
      />
    </FormDialog>
  );
}
