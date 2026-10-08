import { useId, useMemo, useState } from 'react';
import { isApiError } from '../../lib/api';
import { useNow } from '../../lib/format';
import { useLabels } from '../../lib/i18n';
import { Checkbox, Select, SegmentedControl, TextField, toast } from '../../ui';
import { useCreatePolicy } from './api';
import { FormDialog } from './Dialogs';
import { Notice, useCmsT } from './parts';
import {
  activeRuleSet,
  AI_AUTO_REFUND_LIMIT,
  changedRules,
  DEFAULT_RULES,
  effectiveRules,
  overridesFrom,
  ruleKeys,
  ruleKind,
  validateOverrides,
  type RuleError,
} from './policyRules';
import styles from './Forms.module.css';
import { POLICY_KEYS, POLICY_ORDER_STATUSES, REFUND_REASONS, type PolicyKey, type PolicyRuleSet } from './types';

/** Editable copy of a rule set: numbers as input strings, flags, status lists. */
interface RuleForm {
  numbers: Record<string, string>;
  bools: Record<string, boolean>;
  lists: Record<string, string[]>;
}

export function formFromRules(key: PolicyKey, rules: Record<string, unknown>): RuleForm {
  const form: RuleForm = { numbers: {}, bools: {}, lists: {} };
  for (const rule of ruleKeys(key)) {
    const kind = ruleKind(key, rule);
    const value = rules[rule];
    if (kind === 'bool') form.bools[rule] = value === true;
    else if (kind === 'statuses') form.lists[rule] = Array.isArray(value) ? value.map(String) : [];
    else if (kind === 'claimWindows') {
      const map = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
      for (const r of REFUND_REASONS) form.numbers[`${rule}.${r}`] = map[r] === undefined ? '' : String(map[r]);
    } else form.numbers[rule] = value === undefined ? '' : String(value);
  }
  return form;
}

function parseWhole(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return Number.isSafeInteger(n) ? n : null;
}

/** Effective rules from the form, or the paths of fields that are not whole numbers. */
export function rulesFromForm(key: PolicyKey, form: RuleForm): { rules: Record<string, unknown>; invalid: string[] } {
  const rules: Record<string, unknown> = {};
  const invalid: string[] = [];
  for (const rule of ruleKeys(key)) {
    const kind = ruleKind(key, rule);
    if (kind === 'bool') rules[rule] = form.bools[rule] ?? false;
    else if (kind === 'statuses') rules[rule] = POLICY_ORDER_STATUSES.filter((s) => (form.lists[rule] ?? []).includes(s));
    else if (kind === 'claimWindows') {
      const map: Record<string, number> = {};
      for (const r of REFUND_REASONS) {
        const n = parseWhole(form.numbers[`${rule}.${r}`] ?? '');
        if (n === null) invalid.push(`${rule}.${r}`);
        else map[r] = n;
      }
      rules[rule] = map;
    } else {
      const n = parseWhole(form.numbers[rule] ?? '');
      if (n === null) invalid.push(rule);
      else rules[rule] = n;
    }
  }
  return { rules, invalid };
}

export function useRuleErrorText(): (e: RuleError) => string {
  const t = useCmsT();
  return (e) => (e.kind === 'notObject' ? t('ruleError.notObject') : t(`ruleError.${e.kind}`, { rule: e.rule }));
}

export function CreatePolicyDialog({ policies, open, onClose }: { policies: readonly PolicyRuleSet[]; open: boolean; onClose: () => void }) {
  const t = useCmsT();
  const labels = useLabels();
  const now = useNow(60_000);
  const create = useCreatePolicy();
  const ruleErrorText = useRuleErrorText();
  const jsonId = useId();

  const initialFor = (k: PolicyKey) => effectiveRules(k, activeRuleSet(policies, k, now)?.rules ?? {});
  const [key, setKey] = useState<PolicyKey>('refund');
  const [label, setLabel] = useState('');
  const [linked, setLinked] = useState(activeRuleSet(policies, 'refund', now)?.linked_document_slug ?? '');
  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [form, setForm] = useState<RuleForm>(() => formFromRules('refund', initialFor('refund')));
  const [json, setJson] = useState('');
  const [labelError, setLabelError] = useState<string | null>(null);
  const [showInvalid, setShowInvalid] = useState(false);

  const fromForm = useMemo(() => rulesFromForm(key, form), [key, form]);
  const jsonState = useMemo((): { rules: Record<string, unknown> | null; errors: string[] } => {
    if (mode !== 'json') return { rules: null, errors: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(json || '{}');
    } catch (e) {
      return { rules: null, errors: [t('createPolicy.jsonInvalid', { message: e instanceof Error ? e.message : String(e) })] };
    }
    const errs = validateOverrides(key, parsed);
    return { rules: errs.length === 0 ? (parsed as Record<string, unknown>) : null, errors: errs.map(ruleErrorText) };
  }, [mode, json, key, t, ruleErrorText]);

  const overrides = mode === 'json' ? jsonState.rules : fromForm.invalid.length === 0 ? overridesFrom(key, fromForm.rules) : null;
  const changedCount = overrides ? changedRules(key, overrides).length : null;

  const switchKey = (k: PolicyKey) => {
    setKey(k);
    const rules = initialFor(k);
    setForm(formFromRules(k, rules));
    setJson(JSON.stringify(overridesFrom(k, rules), null, 2));
    setLinked(activeRuleSet(policies, k, now)?.linked_document_slug ?? '');
    setShowInvalid(false);
  };

  const switchMode = (m: 'form' | 'json') => {
    if (m === mode) return;
    if (m === 'json') {
      setJson(JSON.stringify(fromForm.invalid.length === 0 ? overridesFrom(key, fromForm.rules) : {}, null, 2));
    } else if (jsonState.rules) {
      setForm(formFromRules(key, effectiveRules(key, jsonState.rules)));
    }
    setMode(m);
  };

  const numberField = (path: string, text: string, unit?: string) => {
    const invalid = showInvalid && fromForm.invalid.includes(path);
    return (
      <TextField
        key={path}
        label={unit ? `${text} (${unit})` : text}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={form.numbers[path] ?? ''}
        onChange={(e) => setForm((f) => ({ ...f, numbers: { ...f.numbers, [path]: e.target.value.replace(/[^\d]/g, '') } }))}
        error={invalid ? t('ruleError.fieldWholeNumber') : undefined}
        className="mono"
      />
    );
  };

  const moneyHint = (rule: string): string | undefined => {
    if (key !== 'refund' || rule !== 'auto_approve_max_amount') return undefined;
    const n = parseWhole(form.numbers[rule] ?? '');
    if (n === null) return undefined;
    const rupiah = (value: number) => `Rp${new Intl.NumberFormat('id-ID').format(value)}`;
    return t('rule.aiLimit', { amount: rupiah(Math.min(n, AI_AUTO_REFUND_LIMIT)), cap: rupiah(AI_AUTO_REFUND_LIMIT) });
  };

  const formFields = ruleKeys(key).map((rule) => {
    const kind = ruleKind(key, rule);
    const text = t(`rule.${rule}` as 'rule.claim_window_hours');
    if (kind === 'bool') {
      return (
        <Checkbox
          key={rule}
          label={text}
          checked={form.bools[rule] ?? false}
          onChange={(e) => setForm((f) => ({ ...f, bools: { ...f.bools, [rule]: e.target.checked } }))}
        />
      );
    }
    if (kind === 'statuses') {
      const selected = form.lists[rule] ?? [];
      return (
        <fieldset key={rule} className={styles.fieldset}>
          <legend className={styles.legend}>{text}</legend>
          <div className={styles.checkGrid}>
            {POLICY_ORDER_STATUSES.map((s) => (
              <Checkbox
                key={s}
                label={labels.orderStatus(s)}
                checked={selected.includes(s)}
                onChange={(e) =>
                  setForm((f) => {
                    const cur = f.lists[rule] ?? [];
                    return { ...f, lists: { ...f.lists, [rule]: e.target.checked ? [...cur, s] : cur.filter((x) => x !== s) } };
                  })
                }
              />
            ))}
          </div>
        </fieldset>
      );
    }
    if (kind === 'claimWindows') {
      return (
        <fieldset key={rule} className={styles.fieldset}>
          <legend className={styles.legend}>
            {text} ({t('rule.unitHours')})
          </legend>
          <div className={styles.inlineInputs}>{REFUND_REASONS.map((r) => numberField(`${rule}.${r}`, t(`reason.${r}`)))}</div>
        </fieldset>
      );
    }
    const unit =
      kind === 'money' ? t('rule.unitRupiah') : kind === 'minutes' ? t('rule.unitMinutes') : kind === 'hours' ? t('rule.unitHours') : undefined;
    const hint = kind === 'money' ? moneyHint(rule) : undefined;
    return (
      <div key={rule}>
        {numberField(rule, text, unit)}
        {hint ? <p className={styles.hintLine}>{hint}</p> : null}
      </div>
    );
  });

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      size="lg"
      title={t('createPolicy.title')}
      description={t('createPolicy.description')}
      confirmLabel={t('createPolicy.submit')}
      onSubmit={() => {
        const l = label.trim();
        let ok = true;
        if (!l || l.length > 20) {
          setLabelError(t('createPolicy.labelRequired'));
          ok = false;
        }
        if (mode === 'form' && fromForm.invalid.length > 0) {
          setShowInvalid(true);
          ok = false;
        }
        if (!overrides || !ok) return false;
        return create
          .mutateAsync({ policy_key: key, version_label: l, rules: overrides, linked_document_slug: linked.trim() || null })
          .then(() => toast.success(t('createPolicy.success', { key: t(`policyKey.${key}`), label: l })))
          .catch((e: unknown) => {
            if (isApiError(e) && e.status === 409) setLabelError(e.message);
            throw e;
          });
      }}
    >
      <div className={styles.grid2}>
        <Select
          label={t('createPolicy.key')}
          options={POLICY_KEYS.map((k) => ({ value: k, label: t(`policyKey.${k}`) }))}
          value={key}
          onChange={(e) => switchKey(e.target.value as PolicyKey)}
        />
        <TextField
          label={t('createPolicy.label')}
          hint={t('createPolicy.labelHint')}
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
            setLabelError(null);
          }}
          maxLength={20}
          required
          requiredMarker={t('common.required')}
          error={labelError}
          className="mono"
        />
      </div>
      <TextField
        label={t('createPolicy.linkedDoc')}
        hint={t('createPolicy.linkedDocHint')}
        value={linked}
        onChange={(e) => setLinked(e.target.value)}
        maxLength={120}
        className="mono"
      />
      <SegmentedControl<'form' | 'json'>
        legend={t('createPolicy.mode')}
        value={mode}
        onChange={switchMode}
        options={[
          { value: 'form', label: t('createPolicy.modeForm') },
          { value: 'json', label: t('createPolicy.modeJson') },
        ]}
      />
      {mode === 'form' ? (
        <div className={styles.section}>{formFields}</div>
      ) : (
        <div className={styles.section}>
          <label htmlFor={jsonId} className={styles.legend}>
            {t('createPolicy.json')}
          </label>
          <span id={`${jsonId}-hint`} className={styles.hintLine}>
            {t('createPolicy.jsonHint')}
          </span>
          <textarea
            id={jsonId}
            className={styles.textarea}
            value={json}
            onChange={(e) => setJson(e.target.value)}
            spellCheck={false}
            aria-invalid={jsonState.errors.length > 0 || undefined}
            aria-describedby={`${jsonId}-hint${jsonState.errors.length > 0 ? ` ${jsonId}-errors` : ''}`}
            rows={10}
          />
          {jsonState.errors.length > 0 ? (
            <ul id={`${jsonId}-errors`} className={styles.fileError}>
              {jsonState.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : null}
          <p className={`${styles.hintLine} mono`}>{Object.keys(DEFAULT_RULES[key]).join(', ')}</p>
        </div>
      )}
      {changedCount !== null ? (
        <Notice tone={changedCount > 0 ? 'info' : 'neutral'} role="status">
          {t('createPolicy.changed', { count: changedCount })}
        </Notice>
      ) : null}
    </FormDialog>
  );
}
