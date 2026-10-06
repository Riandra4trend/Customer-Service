import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { describeError, KNOWN_CASE_QUEUES, type Priority, type ResolutionCode } from '../../../lib/api';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { Button, ConfirmDialog, Dialog, Select, TextArea } from '../../../ui';
import { useAgents } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { useAssignCase, useEscalateCase, useRejectClaim, useResolveCase, useReturnToAi } from '../mutations';
import { Notice } from '../shared';
import styles from '../Panels.module.css';
import type { CrmCase, ManualResolutionCode } from '../types';

const MANUAL_CODES: readonly ManualResolutionCode[] = [
  'RESOLVED_INFO_PROVIDED',
  'RESOLVED_REFUNDED',
  'RESOLVED_REPLACED',
  'RESOLVED_COMPENSATED',
  'NO_RESPONSE',
  'DUPLICATE',
  'OTHER',
];
const PRIORITIES: readonly Priority[] = ['urgent', 'high', 'medium', 'low'];
/** Queues whose cases can never be returned to the AI (contract: HUMAN_ONLY_QUEUES). */
const HUMAN_ONLY_QUEUES = new Set(['fraud_review', 'account_security', 'legal_safety', 'payment']);

function useLengthCheck() {
  const t = useT(crmMessages);
  return (value: string, { min = 0, max, required }: { min?: number; max: number; required?: boolean }): string | null => {
    const text = value.trim();
    if (!text) return required ? t('validation.required') : null;
    if (text.length < min) return t('validation.min', { min });
    if (text.length > max) return t('validation.max', { max });
    return null;
  };
}

interface FormDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  submitLabel: string;
  submitTone?: 'primary' | 'danger';
  busy: boolean;
  error: string | null;
  onSubmit: () => void;
  children: ReactNode;
}

/** Dialog with a real <form>: Enter in a field submits, the footer button submits the same form. */
function FormDialog({ open, onClose, title, description, submitLabel, submitTone = 'primary', busy, error, onSubmit, children }: FormDialogProps) {
  const t = useT(crmMessages);
  const formId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      title={title}
      description={description}
      error={error}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('tool.close')}
          </Button>
          <Button type="submit" form={formId} variant={submitTone === 'danger' ? 'danger' : 'primary'} loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        {children}
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------
export function ResolveDialog({
  open,
  onClose,
  caseData,
  conversationId,
  composerDraft,
}: {
  open: boolean;
  onClose: () => void;
  caseData: CrmCase;
  conversationId: string;
  composerDraft: string;
}) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  const { lang } = useLang();
  const check = useLengthCheck();
  const resolve = useResolveCase(conversationId);
  const [code, setCode] = useState<ManualResolutionCode | ''>('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const next = {
      code: code ? null : t('validation.required'),
      note: check(note, { max: 2000 }),
      message: check(message, { max: 4000 }),
    };
    setErrors(next);
    if (next.code || next.note || next.message || !code) return;
    setError(null);
    resolve
      .mutateAsync({
        caseId: caseData.id,
        vars: { resolution_code: code as ResolutionCode, note: note.trim() || null, customer_message: message.trim() || null },
      })
      .then(onClose)
      .catch((err: unknown) => setError(describeError(err, lang)));
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('resolve.title', { ref: caseData.reference })}
      description={t('resolve.description')}
      submitLabel={t('action.resolve')}
      busy={resolve.isPending}
      error={error}
      onSubmit={submit}
    >
      <Select
        label={t('resolve.code')}
        placeholder={t('field.reasonPick')}
        options={MANUAL_CODES.map((c) => ({ value: c, label: crm.resolution(c) }))}
        value={code}
        onChange={(e) => setCode(e.target.value as ManualResolutionCode | '')}
        required
        error={errors.code ?? undefined}
        data-autofocus
      />
      <TextArea label={t('resolve.note')} hint={t('resolve.noteHint')} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} error={errors.note ?? undefined} />
      <TextArea
        label={t('resolve.message')}
        hint={t('resolve.messageHint')}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        maxLength={4000}
        error={errors.message ?? undefined}
      />
      {composerDraft.trim() && !message ? (
        <div>
          <Button size="sm" variant="ghost" icon="chat" onClick={() => setMessage(composerDraft.trim())}>
            {t('resolve.useDraft')}
          </Button>
        </div>
      ) : null}
    </FormDialog>
  );
}

// ------------------------------------------------------------------------------------------------
export function RejectClaimDialog({ open, onClose, caseData, conversationId }: { open: boolean; onClose: () => void; caseData: CrmCase; conversationId: string }) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const check = useLengthCheck();
  const reject = useRejectClaim(conversationId);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const next = { reason: check(reason, { min: 3, max: 1000, required: true }), message: check(message, { min: 3, max: 4000, required: true }) };
    setErrors(next);
    if (next.reason || next.message) return;
    setError(null);
    reject
      .mutateAsync({ caseId: caseData.id, vars: { reason: reason.trim(), customer_message: message.trim() } })
      .then(onClose)
      .catch((err: unknown) => setError(describeError(err, lang)));
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('reject.title', { ref: caseData.reference })}
      submitLabel={t('action.rejectClaim')}
      submitTone="danger"
      busy={reject.isPending}
      error={error}
      onSubmit={submit}
    >
      <Notice tone="attention" icon="warning">
        {t('reject.description')}
      </Notice>
      <TextArea
        label={t('reject.reason')}
        hint={t('reject.reasonHint')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={1000}
        required
        error={errors.reason ?? undefined}
        data-autofocus
      />
      <TextArea
        label={t('reject.message')}
        hint={t('reject.messageHint')}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        maxLength={4000}
        required
        error={errors.message ?? undefined}
      />
    </FormDialog>
  );
}

// ------------------------------------------------------------------------------------------------
export function EscalateDialog({
  open,
  onClose,
  caseData,
  conversationId,
  handsBack,
  onEscalated,
}: {
  open: boolean;
  onClose: () => void;
  caseData: CrmCase;
  conversationId: string;
  /** The case is assigned to me and I lack crm:assign: escalating hands it back to supervisors. */
  handsBack: boolean;
  onEscalated: (handedBack: boolean) => void;
}) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const check = useLengthCheck();
  const escalate = useEscalateCase(conversationId);
  const [note, setNote] = useState('');
  const [priority, setPriority] = useState<Priority | ''>('');
  const [queue, setQueue] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const err = check(note, { min: 3, max: 2000, required: true });
    setNoteError(err);
    if (err) return;
    setError(null);
    escalate
      .mutateAsync({ caseId: caseData.id, vars: { note: note.trim(), priority: priority || null, queue: queue || null } })
      .then(() => {
        onEscalated(handsBack);
        onClose();
      })
      .catch((e: unknown) => setError(describeError(e, lang)));
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('escalate.title', { ref: caseData.reference })}
      description={t('escalate.description')}
      submitLabel={t('action.escalate')}
      busy={escalate.isPending}
      error={error}
      onSubmit={submit}
    >
      <TextArea
        label={t('escalate.note')}
        hint={t('escalate.noteHint')}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={2000}
        required
        error={noteError ?? undefined}
        data-autofocus
      />
      <div className={styles.formRow}>
        <Select
          label={t('escalate.priority')}
          options={[
            { value: '', label: t('escalate.keep', { value: labels.priority(caseData.priority) }) },
            ...PRIORITIES.filter((p) => p !== caseData.priority).map((p) => ({ value: p, label: labels.priority(p) })),
          ]}
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority | '')}
        />
        <Select
          label={t('escalate.queue')}
          options={[
            { value: '', label: t('escalate.keep', { value: labels.queue(caseData.queue) }) },
            ...KNOWN_CASE_QUEUES.filter((q) => q !== caseData.queue).map((q) => ({ value: q, label: labels.queue(q) })),
          ]}
          value={queue}
          onChange={(e) => setQueue(e.target.value)}
        />
      </div>
      {priority ? <Notice icon="clock">{t('escalate.sla')}</Notice> : null}
      {queue && HUMAN_ONLY_QUEUES.has(queue) ? <Notice icon="lock">{t('escalate.locked', { queue: labels.queue(queue) })}</Notice> : null}
      {handsBack ? (
        <Notice tone="brand" icon="info">
          {t('escalate.handback')}
        </Notice>
      ) : null}
    </FormDialog>
  );
}

// ------------------------------------------------------------------------------------------------
export function AssignDialog({ open, onClose, caseData, conversationId }: { open: boolean; onClose: () => void; caseData: CrmCase; conversationId: string }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const agents = useAgents();
  const assign = useAssignCase(conversationId);
  const [agentId, setAgentId] = useState(caseData.assigned_agent_id ?? '');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (!agentId) {
      setFieldError(t('validation.required'));
      return;
    }
    setFieldError(null);
    setError(null);
    assign
      .mutateAsync({ caseId: caseData.id, vars: agentId })
      .then(onClose)
      .catch((e: unknown) => setError(describeError(e, lang)));
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={t('assign.title', { ref: caseData.reference })}
      description={t('assign.description')}
      submitLabel={t('action.assign')}
      busy={assign.isPending}
      error={error ?? (agents.isError ? t('assign.loadError') : null)}
      onSubmit={submit}
    >
      <Select
        label={t('assign.agent')}
        placeholder={t('assign.pick')}
        options={(agents.data ?? []).map((a) => ({
          value: a.id,
          label:
            a.id === caseData.assigned_agent_id
              ? t('assign.current', { name: `${a.name}, ${labels.role(a.role)}` })
              : `${a.name}, ${labels.role(a.role)}`,
        }))}
        value={agentId}
        onChange={(e) => setAgentId(e.target.value)}
        required
        disabled={agents.isPending}
        error={fieldError ?? undefined}
        data-autofocus
      />
    </FormDialog>
  );
}

// ------------------------------------------------------------------------------------------------
export function ReturnToAiDialog({ open, onClose, caseData, conversationId }: { open: boolean; onClose: () => void; caseData: CrmCase | null; conversationId: string }) {
  const t = useT(crmMessages);
  const back = useReturnToAi(conversationId);
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={() => back.mutateAsync()}
      title={t('return.title')}
      description={caseData ? t('return.body', { ref: caseData.reference }) : t('return.bodyNoCase')}
      confirmLabel={t('action.returnToAi')}
    />
  );
}
