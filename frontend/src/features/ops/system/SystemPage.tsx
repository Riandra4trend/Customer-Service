import type { ReactNode } from 'react';
import { useAuth } from '../../../lib/auth';
import { formatNumber, formatTime } from '../../../lib/format';
import { useLang, useT } from '../../../lib/i18n';
import { Badge, Button, ErrorState, Icon, LinkButton, PageHeader, Panel, Skeleton } from '../../../ui';
import { useReadiness, useSystemInfo } from '../api';
import { OpsNav } from '../components/OpsNav';
import { opsMessages } from '../i18n';
import { labelFor } from '../labels';
import type { SystemInfo } from '../types';
import styles from './System.module.css';

/** Notes the contract asks for (5.5), derived from the configuration; pure for testing. */
export function systemNotes(info: SystemInfo): ('noteDeterministic' | 'noteHashEmbeddings' | 'noteNoOcr' | 'noteSingleInstance')[] {
  const notes: ('noteDeterministic' | 'noteHashEmbeddings' | 'noteNoOcr' | 'noteSingleInstance')[] = [];
  if (!info.llm.available) notes.push('noteDeterministic');
  if (info.embeddings.startsWith('local:')) notes.push('noteHashEmbeddings');
  if (info.ocr === 'none') notes.push('noteNoOcr');
  if (info.database === 'sqlite' || info.event_bus === 'memory') notes.push('noteSingleInstance');
  return notes;
}

/** `llm_status` of GET /ready as a label key and a badge tone; errors carry their message. */
export function llmStatusView(status: string | null | undefined): { key: 'ok' | 'unverified' | 'local' | 'error' | 'unknown'; detail: string | null } {
  if (!status) return { key: 'unknown', detail: null };
  if (status.startsWith('error')) return { key: 'error', detail: status.replace(/^error:?\s*/, '') || null };
  if (status === 'ok' || status === 'available') return { key: 'ok', detail: null };
  if (status === 'unverified' || status === 'local') return { key: status, detail: null };
  return { key: 'unknown', detail: status };
}

const LLM_STATUS_TONE = { ok: 'success', unverified: 'attention', local: 'neutral', error: 'danger', unknown: 'neutral' } as const;
const LLM_STATUS_ICON = { ok: 'check', unverified: 'clock', local: 'info', error: 'warning', unknown: 'info' } as const;

function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className={styles.row}>
      <dt>{label}</dt>
      <dd>
        <span className={styles.value}>{children}</span>
        {hint ? <span className={styles.hint}>{hint}</span> : null}
      </dd>
    </div>
  );
}

/** /ops/system: what this server is configured with (GET /api/ops/system). Configuration, not live health. */
export function SystemPage() {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const { can } = useAuth();
  const query = useSystemInfo();
  const ready = useReadiness();
  const info = query.data;
  const llmStatus = ready.data ? llmStatusView(ready.data.llm_status) : null;

  return (
    <>
      <OpsNav />
      <PageHeader
        title={t('system.title')}
        description={t('system.description')}
        actions={
          <div className={styles.actions}>
            {info ? <span className={styles.fetched}>{t('system.fetchedAt', { time: formatTime(query.dataUpdatedAt, lang, { withZone: true }) })}</span> : null}
            <Button
              variant="secondary"
              icon="refresh"
              onClick={() => {
                void query.refetch();
                void ready.refetch();
              }}
              loading={query.isFetching}
            >
              {t('system.refresh')}
            </Button>
          </div>
        }
      />
      {query.isPending ? (
        <div className={styles.loading} aria-busy="true" aria-label={t('system.loading')} role="status">
          <Skeleton height={220} radius="md" />
          <Skeleton height={160} radius="md" />
        </div>
      ) : query.isError && !info ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : info ? (
        <div className={styles.layout}>
          <div className={styles.main}>
            <Panel
              title={t('system.groupAi')}
              actions={
                <Badge tone={info.env === 'production' ? 'neutral' : 'brand'} size="md">
                  {`${t('system.env')}: ${labelFor(t, 'system.env.', info.env)}`}
                </Badge>
              }
            >
              <dl className={styles.list}>
                <Row label={t('system.llmProvider')}>{labelFor(t, 'system.provider.', info.llm.provider)}</Row>
                <Row label={t('system.llmModel')}>
                  <span className="mono">{info.llm.model}</span>
                </Row>
                <Row label={t('system.llmConfigured')}>
                  <Badge tone={info.llm.available ? 'success' : 'neutral'} icon={info.llm.available ? 'check' : 'close'}>
                    {info.llm.available ? t('system.yes') : t('system.no')}
                  </Badge>
                </Row>
                {llmStatus ? (
                  <Row label={t('system.llmStatus')} hint={llmStatus.detail ?? t('system.llmStatusHint')}>
                    <Badge tone={LLM_STATUS_TONE[llmStatus.key]} icon={LLM_STATUS_ICON[llmStatus.key]}>
                      {t(`system.llmStatus.${llmStatus.key}`)}
                    </Badge>
                  </Row>
                ) : null}
                <Row label={t('system.embeddings')}>
                  <span className="mono">{info.embeddings}</span>
                </Row>
                <Row label={t('system.ocr')}>{labelFor(t, 'system.ocr.', info.ocr)}</Row>
                <Row label={t('system.revision')} hint={t('system.revisionHint')}>
                  <span className="mono">{formatNumber(info.knowledge_revision, lang)}</span>
                </Row>
              </dl>
            </Panel>
            <Panel title={t('system.groupInfra')}>
              <dl className={styles.list}>
                <Row label={t('system.database')}>{labelFor(t, 'system.database.', info.database)}</Row>
                <Row label={t('system.vector')}>{labelFor(t, 'system.vector.', info.vector_backend)}</Row>
                <Row label={t('system.bus')}>{labelFor(t, 'system.bus.', info.event_bus)}</Row>
              </dl>
            </Panel>
          </div>
          <aside className={styles.notes} aria-labelledby="system-notes-title">
            <h2 id="system-notes-title" className={styles.notesTitle}>
              {t('system.notesTitle')}
            </h2>
            <ul className={styles.noteList}>
              {systemNotes(info).map((key) => (
                <li key={key}>
                  <Icon name="info" size={18} />
                  <span>{t(`system.${key}`)}</span>
                </li>
              ))}
              <li>
                <Icon name="chart" size={18} />
                <span>{t('system.noteHealth')}</span>
              </li>
            </ul>
            {can('metrics:read') ? (
              <LinkButton to="/ops" variant="secondary" size="sm" icon="chart">
                {t('system.openDashboard')}
              </LinkButton>
            ) : null}
          </aside>
        </div>
      ) : null}
    </>
  );
}
