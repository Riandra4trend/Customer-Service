import { useId, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { describeError, isApiError, type UploadProgress } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import { commonMessages, useLabels, useLang, useT } from '../../lib/i18n';
import { Button, cx, Dialog, Icon, RadioGroup, Select, TextArea, TextField } from '../../ui';
import { useCategories, useSystemInfo, useUploadDocument, useUploadVersion } from './api';
import {
  ACCEPT_ATTRIBUTE,
  checkUploadFile,
  fileExtension,
  isHttpUrl,
  MAX_SOURCE_URL,
  MAX_TITLE,
  MAX_VERSION_LABEL,
  titleFromFilename,
  wibInputToIso,
  type FileProblem,
} from './forms';
import { ProgressBar, useCmsT } from './parts';
import { TagInput } from './TagInput';
import styles from './Forms.module.css';
import { DOC_TYPES, MAX_UPLOAD_MB, type Audience, type DocType, type UploadDocumentResponse, type UploadVersionResponse } from './types';

export type UploadTarget =
  | { kind: 'document' }
  | { kind: 'version'; documentId: string; documentTitle: string; nextLabel: string };

export interface UploadDialogProps {
  open: boolean;
  onClose: () => void;
  target: UploadTarget;
  onUploaded: (result: { documentId: string; versionId: string; label: string; title: string }) => void;
}

type FieldKey = 'file' | 'title' | 'docType' | 'category' | 'sourceUrl' | 'versionLabel' | 'effectiveFrom' | 'effectiveUntil';
type Errors = Partial<Record<FieldKey, string>>;

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];

/** Upload a new document, or a new version of one (contract 5.3). The dialog stays mounted only while open. */
export function UploadDialog(props: UploadDialogProps) {
  return props.open ? <UploadDialogBody {...props} /> : null;
}

function UploadDialogBody({ open, onClose, target, onUploaded }: UploadDialogProps) {
  const t = useCmsT();
  const tc = useT(commonMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const formId = useId();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isDoc = target.kind === 'document';

  const categories = useCategories();
  const system = useSystemInfo();
  const uploadDoc = useUploadDocument();
  const uploadVersion = useUploadVersion(target.kind === 'version' ? target.documentId : '');

  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [docType, setDocType] = useState<DocType | ''>('');
  const [category, setCategory] = useState('');
  const [audience, setAudience] = useState<Audience>('PUBLIC');
  const [sourceUrl, setSourceUrl] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [versionLabel, setVersionLabel] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveUntil, setEffectiveUntil] = useState('');
  const [changeNotes, setChangeNotes] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const uploading = uploadDoc.isPending || uploadVersion.isPending;

  const fileProblemText = (problem: FileProblem, f: File): string => {
    if (problem === 'empty') return t('file.empty');
    if (problem === 'tooLarge') return t('file.tooLarge', { max: MAX_UPLOAD_MB });
    const ext = fileExtension(f.name);
    return ext ? t('file.unsupported', { ext }) : t('file.noExtension');
  };

  const pickFile = (f: File | null | undefined) => {
    if (!f) return;
    setFile(f);
    setFormError(null);
    const problem = checkUploadFile(f);
    setErrors((e) => ({ ...e, file: problem ? fileProblemText(problem, f) : undefined }));
    if (isDoc && (!titleTouched || !title.trim())) setTitle(titleFromFilename(f.name));
  };

  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragging(false);
    if (uploading) return;
    pickFile(e.dataTransfer.files?.[0]);
  };

  const validate = (): Errors => {
    const next: Errors = {};
    if (!file) next.file = t('file.required');
    else {
      const problem = checkUploadFile(file);
      if (problem) next.file = fileProblemText(problem, file);
    }
    if (isDoc) {
      if (!title.trim()) next.title = t('field.titleRequired');
      else if (title.trim().length > MAX_TITLE) next.title = t('field.titleTooLong');
      if (!docType) next.docType = t('field.docTypeRequired');
      const url = sourceUrl.trim();
      if (url && url.length > MAX_SOURCE_URL) next.sourceUrl = t('field.sourceUrlTooLong');
      else if (url && !isHttpUrl(url)) next.sourceUrl = t('field.sourceUrlInvalid');
    }
    if (versionLabel.trim().length > MAX_VERSION_LABEL) next.versionLabel = t('field.versionLabelTooLong');
    const from = wibInputToIso(effectiveFrom);
    const until = wibInputToIso(effectiveUntil);
    if (from && until && Date.parse(until) <= Date.parse(from)) next.effectiveUntil = t('field.effectiveOrder');
    return next;
  };

  /** Server errors land on the field they concern (contract 3.3); the rest show above the buttons. */
  const applyServerError = (error: unknown) => {
    if (!isApiError(error)) {
      setFormError(describeError(error, lang));
      return;
    }
    const msg = error.message;
    if (error.status === 413 || error.status === 415 || error.code === 'empty_file' || error.code === 'duplicate_version') {
      setErrors((e) => ({ ...e, file: msg }));
      return;
    }
    if (error.status === 429) {
      setFormError(t('upload.rateLimited'));
      return;
    }
    if (error.status === 400) {
      if (msg.startsWith('Invalid date')) setErrors((e) => ({ ...e, effectiveFrom: msg }));
      else if (msg.startsWith('effective_until')) setErrors((e) => ({ ...e, effectiveUntil: t('field.effectiveOrder') }));
      else if (msg.startsWith('title')) setErrors((e) => ({ ...e, title: t('field.titleRequired') }));
      else if (msg.startsWith('Unknown category')) setErrors((e) => ({ ...e, category: msg }));
      else setFormError(msg);
      return;
    }
    if (error.status === 422 && error.fieldErrors.length > 0) {
      const map: Record<string, FieldKey> = { file: 'file', title: 'title', doc_type: 'docType', version_label: 'versionLabel' };
      const next: Errors = {};
      for (const fe of error.fieldErrors) {
        const key = map[fe.field];
        if (key) next[key] = fe.message;
      }
      if (Object.keys(next).length > 0) {
        setErrors((e) => ({ ...e, ...next }));
        return;
      }
    }
    setFormError(describeError(error, lang));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (uploading) return;
    const found = validate();
    setErrors(found);
    setFormError(null);
    if (Object.values(found).some(Boolean) || !file) return;

    const form = new FormData();
    form.append('file', file);
    if (isDoc) {
      form.append('title', title.trim());
      form.append('doc_type', docType);
      if (category) form.append('category', category);
      form.append('audience', audience);
      if (sourceUrl.trim()) form.append('source_url', sourceUrl.trim());
      if (tags.length > 0) form.append('tags', tags.join(','));
    }
    if (versionLabel.trim()) form.append('version_label', versionLabel.trim());
    const from = wibInputToIso(effectiveFrom);
    const until = wibInputToIso(effectiveUntil);
    if (from) form.append('effective_from', from);
    if (until) form.append('effective_until', until);
    if (changeNotes.trim()) form.append('change_notes', changeNotes.trim());

    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ loaded: 0, total: file.size, fraction: 0 });
    const input = { form, onProgress: setProgress, signal: controller.signal };
    const done = (documentId: string, res: UploadDocumentResponse | UploadVersionResponse) => {
      abortRef.current = null;
      onUploaded({ documentId, versionId: res.version.id, label: res.version.version_label, title: isDoc ? title.trim() : target.documentTitle });
    };
    const failed = (error: unknown) => {
      abortRef.current = null;
      setProgress(null);
      if (error instanceof DOMException && error.name === 'AbortError') return;
      applyServerError(error);
    };
    if (target.kind === 'document') {
      uploadDoc.mutate(input, { onSuccess: (res) => done(res.document_id, res), onError: failed });
    } else {
      uploadVersion.mutate(input, { onSuccess: (res) => done(target.documentId, res), onError: failed });
    }
  };

  const close = () => {
    abortRef.current?.abort();
    onClose();
  };

  const percent = progress?.fraction !== null && progress?.fraction !== undefined ? Math.round(progress.fraction * 100) : null;
  const ext = file ? fileExtension(file.name) : '';
  const showOcrNote = !!file && system.data?.ocr === 'none' && IMAGE_EXTENSIONS.includes(ext);
  const categoryOptions = (categories.data?.categories ?? []).map((c) => ({ value: c.slug, label: c.name }));

  const fileField = (
    <div className={styles.section}>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        className={cx('visually-hidden', styles.fileInput)}
        aria-describedby={`${inputId}-hint${errors.file ? ` ${inputId}-error` : ''}`}
        aria-invalid={errors.file ? true : undefined}
        aria-label={t('file.label')}
        disabled={uploading}
        onChange={(e) => {
          pickFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {file ? (
        <div className={styles.fileCard}>
          <span className={styles.fileIcon}>
            <Icon name={IMAGE_EXTENSIONS.includes(ext) ? 'image' : 'document'} size={20} />
          </span>
          <span className={styles.fileMeta}>
            <span className={styles.fileName}>{file.name}</span>
            <span className={styles.fileSub}>
              {formatBytes(file.size, lang)}
              {ext ? ` · ${ext.slice(1).toUpperCase()}` : ''}
            </span>
          </span>
          <span className={styles.fileActions}>
            <label htmlFor={inputId} className={styles.changeFile} aria-disabled={uploading || undefined}>
              {t('file.change')}
            </label>
          </span>
        </div>
      ) : (
        <label
          htmlFor={inputId}
          className={cx(styles.dropzone, dragging && styles.dropzoneActive, errors.file && styles.dropzoneInvalid)}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <span className={styles.dropzoneIcon}>
            <Icon name="upload" size={22} />
          </span>
          <span className={styles.dropzoneText}>
            {t('file.drop')} <span className={styles.browse}>{t('file.browse')}</span>
          </span>
        </label>
      )}
      <span id={`${inputId}-hint`} className={styles.hintLine}>
        {t('file.hint', { max: MAX_UPLOAD_MB })}
      </span>
      {errors.file ? (
        <span id={`${inputId}-error`} className={styles.fileError} role="alert">
          <Icon name="warning" size={14} />
          <span>{errors.file}</span>
        </span>
      ) : null}
      {showOcrNote ? <span className={styles.hintLine}>{t('file.ocrNote')}</span> : null}
    </div>
  );

  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title={isDoc ? t('upload.title') : t('upload.versionTitle')}
      description={isDoc ? t('upload.description') : t('upload.versionDescription', { title: target.documentTitle })}
      error={formError}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {tc('action.cancel')}
          </Button>
          <Button variant="primary" type="submit" form={formId} icon="upload" loading={uploading}>
            {uploading && percent !== null ? t('upload.uploading', { percent }) : t('upload.submit')}
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        {fileField}
        {uploading && percent !== null ? (
          <div className={styles.uploadProgress}>
            <ProgressBar value={percent} label={t('upload.progress')} />
          </div>
        ) : null}

        {isDoc ? (
          <fieldset className={styles.section} disabled={uploading}>
            <legend className={styles.sectionTitle}>{t('upload.sectionDocument')}</legend>
            <TextField
              label={t('field.title')}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleTouched(true);
              }}
              maxLength={MAX_TITLE}
              required
              requiredMarker={t('common.required')}
              error={errors.title}
            />
            <div className={styles.grid2}>
              <Select
                label={t('field.docType')}
                hint={t('field.docTypeHint')}
                options={DOC_TYPES.map((d) => ({ value: d, label: labels.docType(d) }))}
                placeholder=""
                value={docType}
                onChange={(e) => setDocType(e.target.value as DocType | '')}
                required
                requiredMarker={t('common.required')}
                error={errors.docType}
              />
              <Select
                label={t('field.category')}
                hint={t('field.categoryHint')}
                options={categoryOptions}
                placeholder={t('field.categoryAuto')}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                error={errors.category}
              />
            </div>
            <RadioGroup<Audience>
              legend={t('field.audience')}
              value={audience}
              onChange={setAudience}
              options={[
                { value: 'PUBLIC', label: t('audience.PUBLIC'), hint: t('field.audiencePublicHint') },
                { value: 'INTERNAL', label: t('audience.INTERNAL'), hint: t('field.audienceInternalHint') },
              ]}
            />
            <TextField
              label={
                <>
                  {t('field.sourceUrl')} <span className={styles.hintLine}>{t('common.optional')}</span>
                </>
              }
              hint={t('field.sourceUrlHint')}
              type="url"
              inputMode="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              maxLength={MAX_SOURCE_URL}
              error={errors.sourceUrl}
              placeholder="https://"
            />
            <TagInput label={t('field.tags')} hint={t('field.tagsHint')} value={tags} onChange={setTags} disabled={uploading} />
          </fieldset>
        ) : null}

        <fieldset className={styles.section} disabled={uploading}>
          {isDoc ? <legend className={styles.sectionTitle}>{t('upload.sectionVersion')}</legend> : null}
          <div className={styles.grid2}>
            <TextField
              label={
                <>
                  {t('field.versionLabel')} <span className={styles.hintLine}>{t('common.optional')}</span>
                </>
              }
              hint={t('field.versionLabelHint')}
              value={versionLabel}
              onChange={(e) => setVersionLabel(e.target.value)}
              placeholder={target.kind === 'version' ? target.nextLabel : '1.0'}
              maxLength={MAX_VERSION_LABEL}
              error={errors.versionLabel}
              className="mono"
            />
          </div>
          <div className={styles.grid2}>
            <TextField
              label={t('field.effectiveFrom')}
              type="datetime-local"
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
              error={errors.effectiveFrom}
              hint={t('field.effectiveHint')}
            />
            <TextField
              label={t('field.effectiveUntil')}
              type="datetime-local"
              value={effectiveUntil}
              onChange={(e) => setEffectiveUntil(e.target.value)}
              error={errors.effectiveUntil}
            />
          </div>
          <TextArea
            label={
              <>
                {t('field.changeNotes')} <span className={styles.hintLine}>{t('common.optional')}</span>
              </>
            }
            hint={t('field.changeNotesHint')}
            value={changeNotes}
            onChange={(e) => setChangeNotes(e.target.value)}
            minRows={2}
            maxRows={6}
          />
        </fieldset>
      </form>
    </Dialog>
  );
}
