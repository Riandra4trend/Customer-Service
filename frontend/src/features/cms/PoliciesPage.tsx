import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../lib/auth';
import { formatDateTime, useNow } from '../../lib/format';
import { humanizeCode, useLabels, useLang } from '../../lib/i18n';
import { Badge, Button, ConfirmDialog, DataTable, ErrorState, Icon, Money, PageHeader, Skeleton, toast, type BadgeTone, type Column } from '../../ui';
import { ACTIVE_DOCUMENTS, useActivatePolicy, useDocuments, usePolicies } from './api';
import { timeOf } from './lifecycle';
import { ByWhen, fillSlots, Mono, Notice, Person, SLOTS, useCmsT } from './parts';
import { CreatePolicyDialog } from './PolicyForm';
import { activeRuleSet, changedRules, defaultsOf, effectiveRules, hasIncompleteClaimWindows, ruleKeys, ruleKind, sameValue } from './policyRules';
import styles from './PoliciesPage.module.css';
import { POLICY_KEYS, REFUND_REASONS, type PolicyKey, type PolicyRuleSet, type PolicyRuleSetStatus } from './types';

const STATUS_TONE: Record<PolicyRuleSetStatus, BadgeTone> = { ACTIVE: 'success', DRAFT: 'attention', INACTIVE: 'neutral' };

/** One rule value in words: Rp amounts, hours (and days), minutes, yes/no, order statuses, claim windows. */
function RuleValue({ policyKey, rule, value }: { policyKey: PolicyKey; rule: string; value: unknown }): ReactNode {
  const t = useCmsT();
  const labels = useLabels();
  const kind = ruleKind(policyKey, rule);
  const hours = (n: number) => (n > 0 && n % 24 === 0 ? t('rule.hoursDays', { n, days: n / 24 }) : t('rule.hours', { n }));
  if (kind === 'money' && typeof value === 'number') return <Money amount={value} />;
  if (kind === 'hours' && typeof value === 'number') return hours(value);
  if (kind === 'minutes' && typeof value === 'number') return t('rule.minutes', { n: value });
  if (kind === 'count' && typeof value === 'number') return t('rule.times', { n: value });
  if (kind === 'bool' && typeof value === 'boolean') return value ? t('rule.yes') : t('rule.no');
  if (kind === 'statuses' && Array.isArray(value)) {
    return value.length === 0 ? t('rule.none') : value.map((s) => labels.orderStatus(String(s))).join(', ');
  }
  if (kind === 'claimWindows' && value && typeof value === 'object' && !Array.isArray(value)) {
    const map = value as Record<string, unknown>;
    // Known reasons in their usual order, then anything else the server stored.
    const reasons = [...REFUND_REASONS, ...Object.keys(map).filter((r) => !(REFUND_REASONS as readonly string[]).includes(r))];
    return (
      <ul className={styles.windows}>
        {reasons.map((r) => {
          const n = map[r];
          const known = (REFUND_REASONS as readonly string[]).includes(r);
          return (
            <li key={r}>
              <span className={styles.windowReason}>{known ? t(`reason.${r as (typeof REFUND_REASONS)[number]}`) : humanizeCode(r)}</span>
              <span className={styles.windowValue}>{typeof n === 'number' ? hours(n) : <span className={styles.missing}>{t('rule.none')}</span>}</span>
            </li>
          );
        })}
      </ul>
    );
  }
  return <Mono>{JSON.stringify(value)}</Mono>;
}

interface RuleRow {
  rule: string;
  value: unknown;
  fallback: unknown;
  changed: boolean;
}

/**
 * Every rule of a policy and the value used. When the set changes something, the built-in default stands next to
 * each value and changed rules are marked; otherwise one line says it equals the defaults.
 */
function RulesTable({ policyKey, overrides, caption }: { policyKey: PolicyKey; overrides: Record<string, unknown>; caption: string }) {
  const t = useCmsT();
  const effective = effectiveRules(policyKey, overrides);
  const defaults = defaultsOf(policyKey);
  const rows: RuleRow[] = ruleKeys(policyKey).map((rule) => ({
    rule,
    value: effective[rule],
    fallback: defaults[rule],
    changed: rule in overrides && !sameValue(overrides[rule], defaults[rule]),
  }));
  const anyChanged = rows.some((r) => r.changed);
  const columns: Column<RuleRow>[] = [
    {
      id: 'rule',
      header: t('policies.colRule'),
      mobileLabel: '',
      rowHeader: true,
      width: anyChanged ? '38%' : '50%',
      cell: (r) => (
        <span className={styles.ruleName}>
          {t(`rule.${r.rule}` as 'rule.claim_window_hours')}
          {r.changed ? <Badge tone="brand">{t('policies.overridden')}</Badge> : null}
        </span>
      ),
    },
    {
      id: 'value',
      header: t('policies.colValue'),
      // Phones: without a default to compare with, the value needs no label of its own.
      mobileLabel: anyChanged ? t('policies.colValue') : '',
      cell: (r) => <RuleValue policyKey={policyKey} rule={r.rule} value={r.value} />,
    },
  ];
  if (anyChanged) {
    columns.push({
      id: 'default',
      header: t('policies.colDefault'),
      cell: (r) => (
        <span className={styles.defaultValue}>
          <RuleValue policyKey={policyKey} rule={r.rule} value={r.fallback} />
        </span>
      ),
    });
  }
  return <DataTable columns={columns} rows={rows} getRowId={(r) => r.rule} caption={caption} mobileLayout="stack" />;
}

function OtherSet({ set, onActivate }: { set: PolicyRuleSet; onActivate: (set: PolicyRuleSet) => void }) {
  const t = useCmsT();
  const { user, can } = useAuth();
  const [open, setOpen] = useState(false);
  const changes = changedRules(set.policy_key, set.rules).length;
  const own = !!user && set.created_by === user.id;
  const canActivate = can('knowledge:approve');
  const detailsId = `policy-set-${set.id}`;
  return (
    <li className={styles.set}>
      <div className={styles.setHead}>
        <span className={styles.setTitle}>{t('common.version', { label: set.version_label })}</span>
        <Badge tone={STATUS_TONE[set.status]}>{t(`policyStatus.${set.status}`)}</Badge>
        <span className={styles.setChanges}>{changes > 0 ? t('policies.changes', { count: changes }) : t('policies.noChanges')}</span>
      </div>
      <p className={styles.setMeta}>
        <ByWhen when={set.created_at} who={set.created_by} />
        {set.approved_by && set.status !== 'DRAFT' ? (
          <span>{fillSlots(t('policies.activatedBy', { who: SLOTS[0] }), [<Person key="who" value={set.approved_by} />])}</span>
        ) : null}
      </p>
      {hasIncompleteClaimWindows(set) ? <Notice tone="attention">{t('policies.incomplete')}</Notice> : null}
      <div className={styles.setActions}>
        <Button
          variant="ghost"
          size="sm"
          iconEnd={open ? 'chevron-up' : 'chevron-down'}
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen((o) => !o)}
        >
          {t('policies.showRules', { label: set.version_label })}
        </Button>
        {canActivate && set.status !== 'ACTIVE' ? (
          <Button
            variant={set.status === 'DRAFT' ? 'primary' : 'secondary'}
            size="sm"
            disabled={own}
            aria-describedby={own ? `${detailsId}-own` : undefined}
            onClick={() => onActivate(set)}
          >
            {set.status === 'INACTIVE' ? t('policies.reactivate') : t('policies.activate')}
          </Button>
        ) : null}
      </div>
      {canActivate && own && set.status !== 'ACTIVE' ? (
        <p id={`${detailsId}-own`} className={styles.fourEyes}>
          <Icon name="shield" size={16} />
          {t('policies.fourEyes')}
        </p>
      ) : null}
      {open ? (
        <div id={detailsId} className={styles.setRules}>
          <RulesTable policyKey={set.policy_key} overrides={set.rules} caption={t('policies.showRules', { label: set.version_label })} />
        </div>
      ) : null}
    </li>
  );
}

function PolicySection({
  policyKey,
  policies,
  docLinks,
  onActivate,
}: {
  policyKey: PolicyKey;
  policies: readonly PolicyRuleSet[];
  docLinks: ReadonlyMap<string, { id: string; title: string }>;
  onActivate: (set: PolicyRuleSet) => void;
}) {
  const t = useCmsT();
  const { lang } = useLang();
  const now = useNow(60_000);
  const current = activeRuleSet(policies, policyKey, now);
  const others = policies
    .filter((p) => p.policy_key === policyKey && p.id !== current?.id)
    .sort((a, b) => (timeOf(b.created_at) ?? 0) - (timeOf(a.created_at) ?? 0));
  const slug = current?.linked_document_slug ?? null;
  const doc = slug ? docLinks.get(slug) : undefined;
  const headingId = `policy-${policyKey}`;
  return (
    <section className={styles.policy} aria-labelledby={headingId}>
      <div className={styles.policyHead}>
        {/* Focus lands here after an activation (the button that opened it moves away with the set). */}
        <h2 id={headingId} className={styles.policyTitle} tabIndex={-1}>
          {t(`policyKey.${policyKey}`)}
        </h2>
        {current ? (
          <Badge tone="success" dot>
            {t('common.version', { label: current.version_label })}
          </Badge>
        ) : (
          <Badge tone="neutral">{t('policies.defaults')}</Badge>
        )}
      </div>
      <p className={styles.policyMeta}>
        {current ? (
          <span>{t('policies.inForce', { label: current.version_label, date: formatDateTime(current.effective_from, lang) })}</span>
        ) : null}
        {slug ? (
          <span className={styles.linked}>
            {t('policies.linkedDoc')}:{' '}
            {doc ? (
              <Link to={`/cms/d/${doc.id}`} className={styles.docLink}>
                {doc.title}
              </Link>
            ) : (
              <Mono>{slug}</Mono>
            )}
          </span>
        ) : null}
      </p>
      {current && hasIncompleteClaimWindows(current) ? <Notice tone="attention">{t('policies.incomplete')}</Notice> : null}
      {changedRules(policyKey, current?.rules ?? {}).length === 0 ? (
        <p className={styles.sameAsDefaults}>
          <Icon name="check" size={16} />
          {t('policies.noChanges')}
        </p>
      ) : null}
      <div className={styles.tableWrap}>
        <RulesTable
          policyKey={policyKey}
          overrides={current?.rules ?? {}}
          caption={t('policies.rulesCaption', { key: t(`policyKey.${policyKey}`) })}
        />
      </div>
      <div className={styles.others}>
        <h3 className={styles.othersTitle}>
          {t('policies.otherSets')} <span className={styles.count}>{others.length}</span>
        </h3>
        {others.length === 0 ? (
          <p className={styles.muted}>{t('policies.noOther')}</p>
        ) : (
          <ul className={styles.sets}>
            {others.map((set) => (
              <OtherSet key={set.id} set={set} onActivate={onActivate} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/**
 * /cms/policies: the numbers the policy engine decides with (refund and complaint windows, cancellation, double
 * payments). Knowledge managers draft a new set; a supervisor or admin activates it (never the person who made it).
 */
export function PoliciesPage() {
  const t = useCmsT();
  const { can } = useAuth();
  const now = useNow(60_000);
  const policies = usePolicies();
  const docs = useDocuments(ACTIVE_DOCUMENTS);
  const activate = useActivatePolicy();
  const [createOpen, setCreateOpen] = useState(false);
  const [activating, setActivating] = useState<PolicyRuleSet | null>(null);
  const list = useMemo(() => policies.data?.policies ?? [], [policies.data]);
  const docLinks = useMemo(
    () => new Map((docs.data?.documents ?? []).map((d) => [d.slug, { id: d.id, title: d.title }] as const)),
    [docs.data],
  );
  const canCreate = can('policy_rules:manage');
  const current = activating ? activeRuleSet(list, activating.policy_key, now) : null;

  // After an activation the set moves into its section header and its button is gone: continue at the section.
  const focusAfterActivation = useRef<PolicyKey | null>(null);
  useEffect(() => {
    if (activating || !focusAfterActivation.current) return;
    document.getElementById(`policy-${focusAfterActivation.current}`)?.focus();
    focusAfterActivation.current = null;
  }, [activating]);

  return (
    <>
      <PageHeader
        title={t('policies.title')}
        description={t('policies.description')}
        actions={
          canCreate ? (
            <Button variant="primary" icon="note" onClick={() => setCreateOpen(true)} disabled={!policies.data}>
              {t('policies.create')}
            </Button>
          ) : null
        }
      />
      {canCreate && !can('knowledge:approve') ? (
        <p className={styles.hint}>
          <Icon name="info" size={16} />
          {t('policies.activateHint')}
        </p>
      ) : null}

      {policies.isPending ? (
        <div className={styles.stack} aria-busy="true">
          {[0, 1].map((i) => (
            <Skeleton key={i} height={260} radius="md" />
          ))}
        </div>
      ) : policies.isError ? (
        <ErrorState error={policies.error} title={t('policies.errorTitle')} onRetry={() => void policies.refetch()} retrying={policies.isFetching} />
      ) : (
        <div className={styles.stack}>
          {POLICY_KEYS.map((key) => (
            <PolicySection key={key} policyKey={key} policies={list} docLinks={docLinks} onActivate={setActivating} />
          ))}
        </div>
      )}

      {createOpen ? <CreatePolicyDialog open policies={list} onClose={() => setCreateOpen(false)} /> : null}
      {activating ? (
        <ConfirmDialog
          open
          onClose={() => setActivating(null)}
          title={t('policies.activateTitle', { key: t(`policyKey.${activating.policy_key}`), label: activating.version_label })}
          description={[
            t('policies.activateBody', {
              current: current ? t('policies.currentSet', { label: current.version_label }) : t('policies.currentDefaults'),
            }),
            activating.status === 'INACTIVE' ? t('policies.rollback') : null,
          ]
            .filter(Boolean)
            .join(' ')}
          confirmLabel={activating.status === 'INACTIVE' ? t('policies.reactivate') : t('policies.activate')}
          onConfirm={() =>
            activate.mutateAsync(activating.id).then(() => {
              focusAfterActivation.current = activating.policy_key;
              toast.success(t('policies.activated', { key: t(`policyKey.${activating.policy_key}`), label: activating.version_label }));
            })
          }
        />
      ) : null}
    </>
  );
}
