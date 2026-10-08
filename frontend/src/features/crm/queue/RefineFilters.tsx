import { useId, type ReactNode } from 'react';
import type { Priority, SlaState } from '../../../lib/api';
import { useLabels, useT } from '../../../lib/i18n';
import { Button, Icon, Select, cx } from '../../../ui';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { CrmGlyph } from '../shared';
import type { AgentSummary, QueueFacets } from '../types';
import {
  activeChips,
  CASE_STATUS_FILTERS,
  clearRefinements,
  countRefinements,
  DEFAULT_DAYS,
  MORE_KEYS,
  PERIOD_OPTIONS,
  PRIORITY_FILTERS,
  QUEUE_FILTERS,
  removeRefinement,
  SLA_FILTERS,
  toggleValue,
  type CaseStatusFilter,
  type FilterChip,
  type QueueFilters,
  type VerticalFilter,
} from './filters';
import styles from './Queue.module.css';

const MULTI = '__multi';

interface RefineProps {
  filters: QueueFilters;
  /** Option counts of the base set (view + search + period, before refinements). */
  facets: QueueFacets | undefined;
  agents: readonly AgentSummary[];
  meId: string | null;
  /** "Me" only makes sense for people who can take conversations. */
  canBeMine: boolean;
  /** Receives an update of the latest filters (quick successive changes compose instead of racing). */
  onChange: (update: (current: QueueFilters) => QueueFilters) => void;
  moreOpen: boolean;
  onMoreToggle: () => void;
  /** `bar`: the wrapping bar above the table; `sheet`: one column in the phone filter drawer. */
  layout?: 'bar' | 'sheet';
}

function useLabelHelpers() {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const withCount = (label: string, count: number | undefined) => (count === undefined ? label : t('filter.withCount', { label, count }));
  const slaLabel = (s: string) => t(`filter.sla.${s as SlaState}`);
  const caseStatusLabel = (s: string) => (s === 'NONE' ? t('filter.caseStatus.NONE') : labels.caseStatus(s as Exclude<CaseStatusFilter, 'NONE'>));
  const verticalLabel = (v: string) => (v === 'NONE' ? t('filter.vertical.NONE') : labels.vertical(v));
  const periodLabel = (days: number) => (days === 1 ? t('filter.period.day') : t('filter.period.days', { count: days }));
  return { t, labels, crm, withCount, slaLabel, caseStatusLabel, verticalLabel, periodLabel };
}

/**
 * The refine controls: service (Belanja / Makanan), case queue, priority, owner and SLA, plus Topic, Case
 * status and Period under "More filters". Every option shows how many conversations of the current view it
 * would leave (facets of the base set, so picking one never zeroes the others).
 */
export function RefineFilters({ filters, facets, agents, meId, canBeMine, onChange, moreOpen, onMoreToggle, layout = 'bar' }: RefineProps) {
  const { t, labels, crm, withCount, slaLabel, caseStatusLabel, periodLabel } = useLabelHelpers();
  const moreId = useId();
  const verticalLegendId = useId();
  const moreCount = countRefinements(filters, MORE_KEYS);
  const f = facets ?? {};

  const verticalValue = filters.vertical.length === 0 ? '' : filters.vertical.length === 1 ? filters.vertical[0] : MULTI;
  const verticalOptions: { value: '' | VerticalFilter; label: ReactNode; count?: number }[] = [
    { value: '', label: t('filter.vertical.all') },
    { value: 'MARKET', label: labels.vertical('MARKET'), count: f.vertical?.MARKET ?? 0 },
    { value: 'FOOD', label: labels.vertical('FOOD'), count: f.vertical?.FOOD ?? 0 },
  ];

  const queueValue = filters.queue.length === 0 ? '' : filters.queue.length === 1 ? (filters.queue[0] ?? '') : MULTI;
  const queueOptions = [
    ...(queueValue === MULTI ? [{ value: MULTI, label: t('filter.multiple', { count: filters.queue.length }), disabled: true }] : []),
    ...QUEUE_FILTERS.map((q) => ({ value: q, label: withCount(labels.queue(q), f.queue?.[q] ?? 0) })),
  ];

  const agentIds = new Set(agents.map((a) => a.id));
  const assigneeOptions = [
    ...(canBeMine && meId ? [{ value: 'me', label: withCount(t('filter.assignee.me'), f.assignee?.me ?? 0) }] : []),
    { value: 'unassigned', label: withCount(t('filter.assignee.unassigned'), f.assignee?.unassigned ?? 0) },
    ...agents.map((a) => ({ value: a.id, label: withCount(a.id === meId ? t('filter.assignee.meNamed', { name: a.name }) : a.name, f.assignee?.[a.id] ?? 0) })),
    ...(filters.assignee.startsWith('usr_') && !agentIds.has(filters.assignee) ? [{ value: filters.assignee, label: t('filter.assignee.other') }] : []),
  ];

  const slaDisabled = filters.view === 'sla_breached';
  const slaValue = slaDisabled ? 'breached' : filters.sla.length === 0 ? '' : filters.sla.length === 1 ? (filters.sla[0] ?? '') : MULTI;
  const slaOptions = [
    ...(slaValue === MULTI ? [{ value: MULTI, label: t('filter.multiple', { count: filters.sla.length }), disabled: true }] : []),
    ...SLA_FILTERS.map((s) => ({ value: s, label: withCount(slaLabel(s), f.sla?.[s] ?? 0) })),
  ];

  // Topics: the ones present in this view (most common first) plus any chosen one.
  const intentCodes = [...new Set([...Object.keys(f.intent ?? {}), ...filters.intent])];
  const intentValue = filters.intent.length === 0 ? '' : filters.intent.length === 1 ? (filters.intent[0] ?? '') : MULTI;
  const intentOptions = [
    ...(intentValue === MULTI ? [{ value: MULTI, label: t('filter.multiple', { count: filters.intent.length }), disabled: true }] : []),
    ...intentCodes.map((code) => ({ value: code, label: withCount(crm.intent(code), f.intent?.[code] ?? 0) })),
  ];

  const caseStatusValue = filters.caseStatus.length === 0 ? '' : filters.caseStatus.length === 1 ? (filters.caseStatus[0] ?? '') : MULTI;
  const caseStatusOptions = [
    ...(caseStatusValue === MULTI ? [{ value: MULTI, label: t('filter.multiple', { count: filters.caseStatus.length }), disabled: true }] : []),
    ...CASE_STATUS_FILTERS.map((s) => ({ value: s, label: withCount(caseStatusLabel(s), f.case_status?.[s] ?? 0) })),
  ];

  const periodOptions = [...new Set<number>([...PERIOD_OPTIONS, filters.days])]
    .sort((a, b) => a - b)
    .map((d) => ({ value: String(d), label: d === DEFAULT_DAYS ? t('filter.period.default', { label: periodLabel(d) }) : periodLabel(d) }));

  const set = (patch: Partial<QueueFilters>) => onChange((current) => ({ ...current, ...patch }));

  return (
    <div className={cx(styles.refine, layout === 'sheet' && styles.refineSheet)}>
      <div className={styles.refineRow}>
        <div className={styles.verticalGroup} role="group" aria-labelledby={verticalLegendId}>
          <span id={verticalLegendId} className={styles.refineLabel}>
            {t('filter.vertical')}
          </span>
          <div className={styles.verticalOptions}>
            {verticalOptions.map((o) => {
              const checked = verticalValue === o.value;
              return (
                <button
                  key={o.value || 'all'}
                  type="button"
                  aria-pressed={checked}
                  className={styles.verticalOption}
                  onClick={() => set({ vertical: o.value ? [o.value] : [] })}
                >
                  {o.value === 'MARKET' ? <Icon name="bag" size={16} /> : o.value === 'FOOD' ? <CrmGlyph name="food" size={16} /> : null}
                  <span>{o.label}</span>
                  {o.count !== undefined ? <span className={styles.optionCount}>{o.count}</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        <fieldset className={styles.priorityGroup}>
          <legend className={styles.refineLabel}>
            {t('filter.priority')}
          </legend>
          <div className={styles.chipRow}>
            {PRIORITY_FILTERS.map((p: Priority) => (
              <button
                key={p}
                type="button"
                className={cx(styles.toggleChip, p === 'urgent' && styles.toggleUrgent)}
                aria-pressed={filters.priority.includes(p)}
                onClick={() => onChange((current) => ({ ...current, priority: toggleValue(current.priority, p, PRIORITY_FILTERS) }))}
              >
                <span>{labels.priority(p)}</span>
                <span className={styles.optionCount}>{f.priority?.[p] ?? 0}</span>
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      <div className={styles.refineGrid}>
        <Select
          label={t('filter.queue')}
          placeholder={t('filter.queue.all')}
          options={queueOptions}
          value={queueValue}
          onChange={(e) => (e.target.value !== MULTI ? set({ queue: e.target.value ? [e.target.value] : [] }) : undefined)}
          fieldClassName={styles.refineField}
        />
        <Select
          label={t('filter.assignee')}
          placeholder={t('filter.assignee.any')}
          options={assigneeOptions}
          value={filters.assignee}
          onChange={(e) => set({ assignee: e.target.value })}
          fieldClassName={styles.refineField}
        />
        <Select
          label={t('filter.sla')}
          placeholder={t('filter.sla.any')}
          options={slaOptions}
          value={slaValue}
          disabled={slaDisabled}
          hint={slaDisabled ? t('filter.sla.fromView') : undefined}
          onChange={(e) => (e.target.value !== MULTI ? set({ sla: e.target.value ? [e.target.value as SlaState] : [] }) : undefined)}
          fieldClassName={styles.refineField}
        />
        <div className={styles.moreToggleWrap}>
          <Button
            variant="ghost"
            icon="filter"
            iconEnd={moreOpen ? 'chevron-up' : 'chevron-down'}
            aria-expanded={moreOpen}
            aria-controls={moreId}
            onClick={onMoreToggle}
            className={styles.moreToggle}
          >
            {moreCount ? t('filter.moreCount', { count: moreCount }) : t('filter.more')}
          </Button>
        </div>
      </div>

      <div id={moreId} className={styles.refineGrid} hidden={!moreOpen}>
        <Select
          label={t('filter.intent')}
          placeholder={t('filter.intent.all')}
          options={intentOptions}
          value={intentValue}
          onChange={(e) => (e.target.value !== MULTI ? set({ intent: e.target.value ? [e.target.value] : [] }) : undefined)}
          fieldClassName={styles.refineField}
        />
        <Select
          label={t('filter.caseStatus')}
          placeholder={t('filter.caseStatus.all')}
          options={caseStatusOptions}
          value={caseStatusValue}
          onChange={(e) =>
            e.target.value !== MULTI ? set({ caseStatus: e.target.value ? [e.target.value as CaseStatusFilter] : [] }) : undefined
          }
          fieldClassName={styles.refineField}
        />
        <Select
          label={t('filter.period')}
          options={periodOptions}
          value={String(filters.days)}
          onChange={(e) => set({ days: Number(e.target.value) })}
          fieldClassName={styles.refineField}
        />
      </div>
    </div>
  );
}

/** "Prioritas: Mendesak, Tinggi" for one active refinement. */
export function useChipLabel(agents: readonly AgentSummary[], meId: string | null) {
  const { t, labels, crm, slaLabel, caseStatusLabel, verticalLabel, periodLabel } = useLabelHelpers();
  return (chip: FilterChip): string => {
    const name = t(`chip.${chip.key}`);
    let values: string[];
    switch (chip.key) {
      case 'vertical':
        values = chip.values.map(verticalLabel);
        break;
      case 'queue':
        values = chip.values.map((q) => labels.queue(q));
        break;
      case 'priority':
        values = chip.values.map((p) => labels.priority(p as Priority));
        break;
      case 'assignee':
        values = chip.values.map((a) =>
          a === 'me' ? t('filter.assignee.me') : a === 'unassigned' ? t('filter.assignee.unassigned') : a === meId ? t('filter.assignee.me') : (agents.find((x) => x.id === a)?.name ?? t('filter.assignee.other')),
        );
        break;
      case 'sla':
        values = chip.values.map(slaLabel);
        break;
      case 'caseStatus':
        values = chip.values.map(caseStatusLabel);
        break;
      case 'intent':
        values = chip.values.map((i) => crm.intent(i));
        break;
      case 'days':
        values = [periodLabel(Number(chip.values[0]))];
        break;
      default:
        values = chip.values;
    }
    return `${name}: ${values.join(', ')}`;
  };
}

/** Removable chips for the active refinements plus "Clear filters" (keeps the view, search and sort). */
export function ActiveChips({
  filters,
  agents,
  meId,
  onChange,
}: {
  filters: QueueFilters;
  agents: readonly AgentSummary[];
  meId: string | null;
  onChange: (update: (current: QueueFilters) => QueueFilters) => void;
}) {
  const t = useT(crmMessages);
  const chipLabel = useChipLabel(agents, meId);
  const chips = activeChips(filters);
  if (chips.length === 0) return null;
  return (
    <div className={styles.activeChips} role="group" aria-label={t('filter.active')}>
      {chips.map((chip) => {
        const label = chipLabel(chip);
        return (
          <button
            key={chip.key}
            type="button"
            className={styles.activeChip}
            aria-label={t('filter.remove', { label })}
            onClick={() => onChange((current) => removeRefinement(current, chip.key))}
          >
            <span>{label}</span>
            <Icon name="close" size={14} />
          </button>
        );
      })}
      <Button variant="ghost" size="sm" onClick={() => onChange(clearRefinements)}>
        {t('filter.clear')}
      </Button>
    </div>
  );
}
