import { useState } from 'react';
import { useAuth } from '../../../lib/auth';
import { useT } from '../../../lib/i18n';
import { Icon } from '../../../ui';
import { crmMessages } from '../i18n';
import panelStyles from '../Panels.module.css';
import { Notice, Section } from '../shared';
import { ToolDialog, type ToolContext, type ToolPreset } from './ToolDialogs';
import { TOOL_SPECS, type ToolName } from './toolSpecs';
import styles from './Tools.module.css';

/** Agent tools grouped into read-only checks and actions that change data; each opens its own dialog. */
export function ActionsPanel({ ctx }: { ctx: ToolContext }) {
  const t = useT(crmMessages);
  const { can } = useAuth();
  const [open, setOpen] = useState<{ tool: ToolName; preset?: ToolPreset } | null>(null);
  const visible = TOOL_SPECS.filter((s) => s.allowed(ctx.can, can));
  const checks = visible.filter((s) => s.kind === 'check');
  const changes = visible.filter((s) => s.kind === 'change');

  const list = (specs: typeof visible) => (
    <ul className={styles.toolList}>
      {specs.map((s) => (
        <li key={s.name}>
          <button type="button" className={styles.toolButton} onClick={() => setOpen({ tool: s.name })}>
            <span className={styles.toolIcon} aria-hidden="true">
              <Icon name={s.icon} size={18} />
            </span>
            <span className={styles.toolText}>
              <span className={styles.toolName}>{t(`tool.${s.name}`)}</span>
              <span className={styles.toolDesc}>{t(`tool.${s.name}.desc`)}</span>
            </span>
            <Icon name="chevron-right" size={16} />
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className={panelStyles.panelScroll}>
      <Section level={2} title={t('tools.title')}>
        <p className={panelStyles.subtle}>{ctx.orderId ? t('tools.forOrder', { order: ctx.orderId }) : t('tools.noOrder')}</p>
      </Section>
      {checks.length > 0 ? (
        <Section title={t('tools.checks')} hint={t('tools.checksHint')}>
          {list(checks)}
          <p className={panelStyles.subtle}>{t('tools.voucher')}</p>
        </Section>
      ) : null}
      {changes.length > 0 ? (
        <Section title={t('tools.money')} hint={t('tools.moneyHint')}>
          {list(changes)}
        </Section>
      ) : (
        <Section title={t('tools.money')}>
          <Notice icon="lock">{t('tools.readOnly')}</Notice>
        </Section>
      )}
      {open ? (
        <ToolDialog
          tool={open.tool}
          preset={open.preset}
          ctx={ctx}
          onClose={() => setOpen(null)}
          onSwitch={(tool, preset) => setOpen({ tool, preset })}
        />
      ) : null}
    </div>
  );
}
