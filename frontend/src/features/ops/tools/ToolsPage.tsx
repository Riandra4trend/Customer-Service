import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { formatNumber, formatRupiah } from '../../../lib/format';
import { useLabels, useLang, useT, type TFunction } from '../../../lib/i18n';
import { Badge, Button, EmptyState, ErrorState, Icon, PageHeader, SegmentedControl, Skeleton, TextField, cx } from '../../../ui';
import { useToolCatalog } from '../api';
import { OpsNav } from '../components/OpsNav';
import { opsMessages, type OpsMessageKey } from '../i18n';
import { isOpsKey, labelFor } from '../labels';
import type { JsonSchemaProperty, ToolDescriptor } from '../types';
import {
  CRM_ACTION_TOOLS,
  REFUND_LIMITS,
  RISK_ORDER,
  argumentsOf,
  constraintsOf,
  groupTools,
  rolesWithPermission,
  type Constraint,
  type RiskFilter,
} from './toolsModel';
import styles from './Tools.module.css';

const RISK_ICON = { financial: 'receipt', write: 'note', read: 'eye' } as const;

function typeLabel(t: TFunction<OpsMessageKey>, prop: JsonSchemaProperty): string {
  if (prop.type === 'array') return t('tools.type.array', { items: prop.items ? labelFor(t, 'tools.type.', prop.items.type) : '' }).trim();
  return labelFor(t, 'tools.type.', prop.type);
}

function constraintText(t: TFunction<OpsMessageKey>, c: Constraint, fmt: (n: number) => string): string {
  switch (c.kind) {
    case 'maxLength':
      return t('tools.c.maxLength', { n: c.n });
    case 'range':
      return t('tools.c.range', { min: fmt(c.min), max: fmt(c.max) });
    case 'min':
      return t('tools.c.min', { min: fmt(c.min) });
    case 'max':
      return t('tools.c.max', { max: fmt(c.max) });
    case 'maxItems':
      return t('tools.c.maxItems', { n: c.n });
  }
}

/** The tool's description in the UI language, or null for a tool the dictionary does not know yet. */
function localizedDescription(t: TFunction<OpsMessageKey>, tool: ToolDescriptor): string | null {
  const key = `toolDesc.${tool.name}`;
  return isOpsKey(key) ? t(key) : null;
}

/** /ops/tools: the 20 registered tools, financial first, with permissions, arguments and idempotency notes. */
export function ToolsPage() {
  const t = useT(opsMessages);
  const query = useToolCatalog();
  const location = useLocation();
  const target = decodeURIComponent(location.hash.replace(/^#/, ''));
  const [q, setQ] = useState('');
  const [risk, setRisk] = useState<RiskFilter>('all');
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(target ? [target] : []));
  const [lastTarget, setLastTarget] = useState(target);
  if (lastTarget !== target) {
    setLastTarget(target);
    if (target) setOpen((prev) => new Set(prev).add(target));
  }

  const tools = useMemo(() => query.data?.tools ?? [], [query.data]);
  const groups = useMemo(() => groupTools(tools, risk, q, (tool) => localizedDescription(t, tool)), [tools, risk, q, t]);
  const shown = groups.reduce((n, g) => n + g.tools.length, 0);

  // Deep link from the dashboard (/ops/tools#create_refund_request): bring that tool into view once loaded.
  useEffect(() => {
    if (!target || tools.length === 0) return;
    const el = document.getElementById(`tool-${target}`);
    if (!el) return;
    el.scrollIntoView({ block: 'start' });
    el.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
  }, [target, tools.length]);

  const setToolOpen = (name: string, isOpen: boolean) =>
    setOpen((prev) => {
      if (prev.has(name) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.add(name);
      else next.delete(name);
      return next;
    });

  return (
    <>
      <OpsNav />
      <PageHeader title={t('tools.title')} description={t('tools.description')} />
      {query.isPending ? (
        <div className={styles.loading} aria-busy="true" aria-label={t('tools.loading')} role="status">
          <Skeleton height={48} radius="md" />
          <Skeleton height={180} radius="md" />
          <Skeleton height={180} radius="md" />
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <>
          <div className={styles.toolbar}>
            <TextField
              label={t('tools.search')}
              hint={t('tools.searchHint')}
              type="search"
              startIcon="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              fieldClassName={styles.search}
            />
            <SegmentedControl
              legend={t('tools.risk')}
              options={[
                { value: 'all', label: t('tools.riskAll') },
                ...RISK_ORDER.map((r) => ({ value: r, label: t(`tools.risk.${r}`) })),
              ]}
              value={risk}
              onChange={(v) => setRisk(v)}
            />
            <p className={styles.count} aria-live="polite">
              {t('tools.count', { count: shown })}
            </p>
          </div>

          {groups.length === 0 ? (
            <EmptyState
              icon="search"
              title={t('tools.emptyTitle')}
              body={t('tools.emptyBody')}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setQ('');
                    setRisk('all');
                  }}
                >
                  {t('tools.showAll')}
                </Button>
              }
            />
          ) : (
            <div className={styles.groups}>
              {groups.map((group) => (
                <section key={group.risk} className={styles.group} aria-labelledby={`group-${group.risk}`}>
                  <h2 id={`group-${group.risk}`} className={styles.groupTitle}>
                    <Icon name={RISK_ICON[group.risk]} size={20} />
                    {t(`tools.group.${group.risk}`)}
                    <span className={styles.groupCount}>{t('tools.count', { count: group.tools.length })}</span>
                  </h2>
                  {group.risk === 'financial' ? <RefundLimits /> : null}
                  <div className={styles.toolList}>
                    {group.tools.map((tool) => (
                      <ToolCard
                        key={tool.name}
                        tool={tool}
                        open={open.has(tool.name)}
                        targeted={tool.name === target}
                        onToggle={(isOpen) => setToolOpen(tool.name, isOpen)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

function RefundLimits() {
  const t = useT(opsMessages);
  return (
    <aside className={styles.limits} aria-labelledby="refund-limits-title">
      <h3 id="refund-limits-title" className={styles.limitsTitle}>
        <Icon name="shield" size={18} />
        {t('tools.limitsTitle')}
      </h3>
      <ul className={styles.limitsList}>
        <li>
          {t('tools.limitAi', { market: formatRupiah(REFUND_LIMITS.aiAutoRefund), food: formatRupiah(REFUND_LIMITS.aiAutoRefundFood) })}
        </li>
        <li>{t('tools.limitAgent', { amount: formatRupiah(REFUND_LIMITS.agent) })}</li>
        <li>{t('tools.limitSupervisor', { amount: formatRupiah(REFUND_LIMITS.supervisor) })}</li>
        <li>
          {t('tools.limitHighValue', {
            market: formatRupiah(REFUND_LIMITS.highValueMarket),
            food: formatRupiah(REFUND_LIMITS.highValueFood),
          })}
        </li>
        <li>{t('tools.limitFourEyes')}</li>
        <li>
          {t('tools.limitCompensation', {
            min: formatRupiah(REFUND_LIMITS.compensationMin),
            max: formatRupiah(REFUND_LIMITS.compensationMax),
          })}
        </li>
      </ul>
    </aside>
  );
}

function ToolCard({ tool, open, targeted, onToggle }: { tool: ToolDescriptor; open: boolean; targeted: boolean; onToggle: (open: boolean) => void }) {
  const t = useT(opsMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const fmt = (n: number) => formatNumber(n, lang);
  const description = localizedDescription(t, tool);
  const args = argumentsOf(tool);
  const outputs = Object.entries(tool.output_schema ?? {});
  const aiOnly = tool.actors.length === 1 && tool.actors[0] === 'ai';
  const headingId = `tool-${tool.name}-title`;

  return (
    <article id={`tool-${tool.name}`} className={cx(styles.tool, targeted && styles.targeted)} aria-labelledby={headingId}>
      <header className={styles.toolHead}>
        <h3 id={headingId} className={styles.toolName} tabIndex={-1}>
          {tool.name}
        </h3>
        <ul className={styles.badges}>
          <li>
            <Badge tone="neutral" icon={RISK_ICON[tool.risk_level] ?? 'info'}>
              {labelFor(t, 'tools.risk.', tool.risk_level)}
            </Badge>
          </li>
          {tool.actors.map((a) => (
            <li key={a}>
              <Badge tone={a === 'ai' ? 'brand' : 'neutral'}>{labelFor(t, 'tools.actor.', a)}</Badge>
            </li>
          ))}
          {tool.audited ? (
            <li>
              <Badge tone="neutral" icon="history">
                {t('tools.audited')}
              </Badge>
            </li>
          ) : null}
          {tool.llm_exposed ? (
            <li>
              <Badge tone="neutral">{t('tools.llm')}</Badge>
            </li>
          ) : null}
          {CRM_ACTION_TOOLS.has(tool.name) ? (
            <li>
              <Badge tone="success" icon="headset">
                {t('tools.crm')}
              </Badge>
            </li>
          ) : null}
        </ul>
      </header>

      {description ? (
        <p className={styles.description}>{description}</p>
      ) : (
        <p className={styles.description} lang="en">
          {tool.description}
        </p>
      )}

      <dl className={styles.meta}>
        <div>
          <dt>{t('tools.permission')}</dt>
          <dd>
            {tool.permission ? (
              <>
                <span className="mono">{tool.permission}</span>
                <span className={styles.heldBy}>
                  {t('tools.heldBy', { roles: rolesWithPermission(tool.permission).map((r) => labels.role(r)).join(', ') })}
                </span>
              </>
            ) : aiOnly ? (
              t('tools.noPermissionAi')
            ) : (
              t('tools.noPermission')
            )}
          </dd>
        </div>
        <div>
          <dt>{t('tools.idempotency')}</dt>
          <dd>
            <span lang="en">{tool.idempotency}</span>
            {!tool.audited ? <span className={styles.heldBy}>{t('tools.deniedAudited')}</span> : null}
          </dd>
        </div>
      </dl>

      <details className={styles.schema} open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
        <summary className={styles.summary}>
          <Icon name="chevron-down" size={16} className={styles.summaryIcon} />
          {t('tools.showSchema')}
        </summary>
        <div className={styles.schemaBody}>
          {description ? (
            <p className={styles.original}>
              <span className={styles.muted}>{t('tools.descriptionOriginal')}: </span>
              <span lang="en">{tool.description}</span>
            </p>
          ) : null}
          {args.length === 0 ? (
            <p className={styles.muted}>{t('tools.noArgs')}</p>
          ) : (
            <div className={styles.argsWrap} role="region" aria-label={t('tools.argsCaption', { name: tool.name })} tabIndex={0}>
              <table className={styles.args}>
                <caption className="visually-hidden">{t('tools.argsCaption', { name: tool.name })}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('tools.colArg')}</th>
                    <th scope="col">{t('tools.colType')}</th>
                    <th scope="col">{t('tools.colRequired')}</th>
                    <th scope="col">{t('tools.colConstraints')}</th>
                    <th scope="col">{t('tools.colDescription')}</th>
                  </tr>
                </thead>
                <tbody>
                  {args.map(({ name, prop, required }) => {
                    const constraints = constraintsOf(prop);
                    return (
                      <tr key={name}>
                        <th scope="row" className="mono">
                          {name}
                        </th>
                        <td data-label={t('tools.colType')}>{typeLabel(t, prop)}</td>
                        <td data-label={t('tools.colRequired')}>
                          {required ? <Badge tone="brand">{t('tools.required')}</Badge> : <span className={styles.muted}>{t('tools.optional')}</span>}
                        </td>
                        <td data-label={t('tools.colConstraints')}>
                          {constraints.length === 0 && !prop.enum ? <span className={styles.muted}>-</span> : null}
                          {constraints.map((c) => (
                            <span key={c.kind} className={styles.constraint}>
                              {constraintText(t, c, fmt)}
                            </span>
                          ))}
                          {prop.enum ? (
                            <span className={styles.enumBlock}>
                              <span className={styles.muted}>{t('tools.c.enum')}</span>
                              <span className={styles.enums}>
                                {prop.enum.map((v) => (
                                  <code key={v} className={styles.enumChip}>
                                    {v}
                                  </code>
                                ))}
                              </span>
                            </span>
                          ) : null}
                        </td>
                        <td data-label={t('tools.colDescription')} lang="en">
                          {prop.description ?? <span className={styles.muted}>-</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {outputs.length > 0 ? (
            <div className={styles.outputs}>
              <h4 className={styles.outputsTitle}>{t('tools.output')}</h4>
              <dl className={styles.outputList}>
                {outputs.map(([key, hint]) => (
                  <div key={key}>
                    <dt className="mono">{key}</dt>
                    <dd className="mono">{hint}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
        </div>
      </details>
    </article>
  );
}
