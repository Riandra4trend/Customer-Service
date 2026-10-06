import { useId, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useLabels, useLang } from '../../lib/i18n';
import { formatNumber } from '../../lib/format';
import { Badge, Button, cx, EmptyState, ErrorState, Icon, LinkButton, PageHeader, Skeleton, Switch, TextField } from '../../ui';
import { useSearch } from './api';
import { Mono, Notice, useCmsT } from './parts';
import formStyles from './Forms.module.css';
import styles from './SearchPage.module.css';
import type { SearchRequest, SearchResult } from './types';

const MIN_QUERY = 2;
const MAX_QUERY = 300;

function readRequest(params: URLSearchParams): SearchRequest | null {
  const query = (params.get('q') ?? '').trim();
  if (query.length < MIN_QUERY) return null;
  const k = Number(params.get('k'));
  return {
    query: query.slice(0, MAX_QUERY),
    top_k: Number.isInteger(k) && k >= 1 && k <= 10 ? k : 5,
    include_internal: params.get('internal') === '1',
    include_historical: params.get('history') === '1',
  };
}

function ResultCard({ result, degraded }: { result: SearchResult; degraded: boolean }) {
  const t = useCmsT();
  const labels = useLabels();
  const { lang } = useLang();
  const [full, setFull] = useState(false);
  const textId = useId();
  const score = (n: number) => formatNumber(n, lang, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const keywordOnly = result.vector_score === null && !degraded;
  const pct = Math.max(0, Math.min(1, result.score)) * 100;
  return (
    <li className={styles.result}>
      <div className={styles.rank}>
        <Mono className={styles.ref}>{result.ref}</Mono>
      </div>
      <div className={styles.body}>
        <div className={styles.titleRow}>
          <h3 className={styles.title}>
            <Link to={`/cms/d/${result.document_id}`}>{result.title}</Link>
          </h3>
          <Mono className={styles.version}>v{result.version}</Mono>
          <Badge tone="neutral">{labels.docType(result.doc_type)}</Badge>
          {result.lifecycle === 'SUPERSEDED' ? (
            <Badge tone="neutral" icon="history">
              {t('search.historicalBadge')}
            </Badge>
          ) : null}
        </div>
        {result.section || result.page !== null ? (
          <p className={styles.section}>
            {result.section ? <span>{result.section}</span> : null}
            {result.page !== null ? <span>{t('search.page', { page: String(result.page) })}</span> : null}
          </p>
        ) : null}
        <p id={textId} className={styles.snippet}>
          {full ? result.text : result.snippet}
        </p>
        <div className={styles.links}>
          <Button variant="ghost" size="sm" iconEnd={full ? 'chevron-up' : 'chevron-down'} aria-expanded={full} aria-controls={textId} onClick={() => setFull((f) => !f)}>
            {full ? t('search.hideFull') : t('search.showFull')}
          </Button>
          <LinkButton variant="ghost" size="sm" icon="eye" to={`/knowledge/${result.version_id}#${encodeURIComponent(result.chunk_id)}`}>
            {t('search.openReader')}
          </LinkButton>
          {result.source_url ? (
            <a className={styles.external} href={result.source_url} target="_blank" rel="noopener noreferrer">
              {t('search.source')}
              <Icon name="external" size={14} />
            </a>
          ) : null}
        </div>
      </div>
      <div className={styles.score}>
        <span className={styles.scoreLabel}>{t('search.score')}</span>
        <span className={styles.scoreValue}>{score(result.score)}</span>
        <span className={styles.scoreBar} aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className={styles.scoreParts}>
          {result.vector_score !== null ? <span>{t('search.vector', { score: score(result.vector_score) })}</span> : null}
          <span>{t('search.keyword', { score: score(result.keyword_score) })}</span>
        </span>
        {keywordOnly ? <span className={styles.keywordOnly}>{t('search.keywordOnly')}</span> : null}
      </div>
    </li>
  );
}

export function SearchPage() {
  const t = useCmsT();
  const { lang } = useLang();
  const [params, setParams] = useSearchParams();
  const request = useMemo(() => readRequest(params), [params]);
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [topK, setTopK] = useState(request?.top_k ?? 5);
  const [internal, setInternal] = useState(params.get('internal') === '1');
  const [historical, setHistorical] = useState(params.get('history') === '1');
  const [error, setError] = useState<string | null>(null);
  const search = useSearch(request);
  const topKId = useId();

  const run = (q: string) => {
    const trimmed = q.trim();
    if (trimmed.length < MIN_QUERY) {
      setError(t('search.tooShort'));
      return;
    }
    setError(null);
    const next = new URLSearchParams();
    next.set('q', trimmed);
    next.set('k', String(topK));
    if (internal) next.set('internal', '1');
    if (historical) next.set('history', '1');
    // The same search again: run it again (results are cached per request otherwise).
    if (next.toString() === params.toString()) void search.refetch();
    else setParams(next);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    run(query);
  };

  const examples = [t('search.example1'), t('search.example2'), t('search.example3')];
  const data = search.data;

  return (
    <>
      <PageHeader title={t('search.title')} description={t('search.description')} />

      <form className={styles.form} onSubmit={onSubmit} noValidate role="search">
        <div className={styles.queryRow}>
          <TextField
            label={t('search.query')}
            hint={t('search.queryHint')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (error) setError(null);
            }}
            placeholder={t('search.placeholder')}
            maxLength={MAX_QUERY}
            error={error}
            fieldClassName={styles.queryField}
            startIcon="search"
          />
          <Button type="submit" variant="primary" icon="search" loading={search.isFetching} className={styles.submit}>
            {t('search.submit')}
          </Button>
        </div>
        <div className={styles.options}>
          <div className={styles.topK}>
            <label htmlFor={topKId} className={styles.optionLabel}>
              {t('search.topK')}
            </label>
            <div className={formStyles.rangeRow}>
              <input
                id={topKId}
                type="range"
                min={1}
                max={10}
                step={1}
                value={topK}
                onChange={(e) => setTopK(Number(e.target.value))}
                className={formStyles.range}
              />
              <output htmlFor={topKId} className={formStyles.rangeValue}>
                {topK}
              </output>
            </div>
          </div>
          <div className={styles.switchBlock}>
            <Switch checked={internal} onChange={setInternal} label={t('search.internal')} />
            <p className={styles.optionHint}>{t('search.internalHint')}</p>
          </div>
          <div className={styles.switchBlock}>
            <Switch checked={historical} onChange={setHistorical} label={t('search.historical')} />
            <p className={styles.optionHint}>{t('search.historicalHint')}</p>
          </div>
        </div>
        <p className={styles.scope}>
          <Icon name="info" size={16} />
          {t('search.scope')}
        </p>
      </form>

      <section className={styles.results} aria-labelledby="cms-search-results" aria-busy={search.isFetching || undefined}>
        {request ? (
          <h2 id="cms-search-results" className={styles.resultsTitle}>
            {t('search.results', { query: request.query })}
          </h2>
        ) : (
          <h2 id="cms-search-results" className="visually-hidden">
            {t('search.idleTitle')}
          </h2>
        )}
        {!request ? (
          <EmptyState
            icon="search"
            title={t('search.idleTitle')}
            body={t('search.idleBody')}
            headingLevel={3}
            action={
              <div className={styles.examples}>
                <span className={styles.examplesLabel}>{t('search.examplesLabel')}</span>
                {examples.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className={styles.example}
                    onClick={() => {
                      setQuery(ex);
                      run(ex);
                    }}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            }
          />
        ) : search.isPending ? (
          <div className={styles.list}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} height={110} radius="md" />
            ))}
          </div>
        ) : search.isError ? (
          <ErrorState error={search.error} title={t('search.errorTitle')} onRetry={() => void search.refetch()} retrying={search.isFetching} />
        ) : data ? (
          <>
            <p className={styles.metaLine} aria-live="polite">
              {t('search.meta', { count: data.results.length, ms: formatNumber(data.latency_ms, lang) })}
              {request.include_internal ? <Badge tone="neutral" icon="lock">{t('audience.INTERNAL')}</Badge> : null}
              {request.include_historical ? <Badge tone="neutral" icon="history">{t('search.historicalBadge')}</Badge> : null}
            </p>
            {data.degraded ? <Notice tone="attention">{t('search.degraded')}</Notice> : null}
            {data.error ? (
              <Notice tone="danger" role="alert">
                {t('search.serverError', { error: data.error })}
              </Notice>
            ) : null}
            {data.results.length === 0 && !data.error ? (
              <EmptyState icon="search" headingLevel={3} title={t('search.emptyTitle')} body={t('search.emptyBody')} />
            ) : (
              <ol className={cx(styles.list)}>
                {data.results.map((r) => (
                  <ResultCard key={r.chunk_id} result={r} degraded={data.degraded} />
                ))}
              </ol>
            )}
          </>
        ) : null}
      </section>
    </>
  );
}
