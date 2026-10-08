import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatDate, formatNumber, formatTime } from '../../../lib/format';
import { useLang, useT, type Lang } from '../../../lib/i18n';
import { Button, cx } from '../../../ui';
import { useElementWidth } from '../components/useElementWidth';
import { opsMessages } from '../i18n';
import type { SeriesSlot } from '../types';
import { bucketMs, formatMs, niceTicks } from './metricsModel';
import styles from './SeriesChart.module.css';

const PLOT_HEIGHT = 168;
const AXIS_BAND = 28;
const MARGIN = { top: 12, right: 8, left: 36 };
const MAX_BAR = 24;

/** Tooltip anchoring near the plot edges (CSS Modules export camelCase names only: `.tip-start` is `tipStart`). */
const TIP_ALIGN_CLASS = { start: styles.tipStart, center: styles.tipCenter, end: styles.tipEnd } as const;

/** "13.21" for hourly slots, "27 Sep" for daily ones (always WIB). */
export function slotLabel(t: number, hours: number, lang: Lang): string {
  if (bucketMs(hours) < 86_400_000) return formatTime(t, lang);
  return formatDate(t, lang).replace(/\s\d{4}$/, '');
}

function slotRange(t: number, hours: number, lang: Lang): string {
  const end = t + bucketMs(hours);
  if (bucketMs(hours) < 86_400_000) return `${formatTime(t, lang)} - ${formatTime(end, lang, { withZone: true })}`;
  return `${formatDate(t, lang)}, ${formatTime(t, lang, { withZone: true })}`;
}

/** Top-rounded column segment (4px data end), square at the bottom. */
function columnPath(x: number, y: number, w: number, h: number, round: boolean): string {
  if (h <= 0) return '';
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
}

export interface SeriesChartProps {
  slots: readonly SeriesSlot[];
  hours: number;
  /** "24 jam terakhir" / "Last 24 hours": used in the summary and table caption. */
  windowLabel: string;
  title: string;
  /** Headline level of the chart title. */
  headingLevel?: 2 | 3;
}

/**
 * AI turns per slot as stacked columns: escalated turns on the baseline (gray, what went to a person) and the
 * rest above (green, handled by the AI). One axis, hairline grid, a legend, a per-column tooltip on hover and on
 * keyboard (the plot is a slider: arrow keys move through the slots), and a table view with every value.
 */
export function SeriesChart({ slots, hours, windowLabel, title, headingLevel = 3 }: SeriesChartProps) {
  const t = useT(opsMessages);
  const { lang } = useLang();
  const [boxRef, width] = useElementWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  const Heading = headingLevel === 2 ? 'h2' : 'h3';

  const n = slots.length;
  const maxTurns = Math.max(1, ...slots.map((s) => s.turns));
  const ticks = niceTicks(maxTurns, 4);
  const top = ticks[ticks.length - 1] ?? maxTurns;
  const plotW = Math.max(40, width - MARGIN.left - MARGIN.right);
  const band = plotW / Math.max(1, n);
  const barW = Math.max(2, Math.min(MAX_BAR, band * 0.62));
  const y = (v: number) => MARGIN.top + PLOT_HEIGHT - (v / top) * PLOT_HEIGHT;
  const svgHeight = MARGIN.top + PLOT_HEIGHT + AXIS_BAND;

  const maxLabels = Math.max(2, Math.floor(plotW / 64));
  const labelStep = Math.max(1, Math.ceil(n / maxLabels));

  const totals = slots.reduce((acc, s) => ({ turns: acc.turns + s.turns, escalated: acc.escalated + s.escalated }), { turns: 0, escalated: 0 });
  const peakIndex = slots.reduce((best, s, i) => (s.turns > (slots[best]?.turns ?? -1) ? i : best), 0);
  const peak = slots[peakIndex];
  const summary = t('chart.summary', {
    turns: totals.turns,
    escalated: totals.escalated,
    window: windowLabel.toLowerCase(),
    peak: peak?.turns ?? 0,
    time: peak ? slotRange(peak.t, hours, lang) : '',
  });

  const readout = (slot: SeriesSlot) => {
    const parts = [slotRange(slot.t, hours, lang)];
    if (slot.turns === 0) parts.push(t('chart.tipNoTurns'));
    else {
      parts.push(t('chart.tipTurns', { count: slot.turns }), t('chart.tipEscalated', { count: slot.escalated }));
      if (slot.avg_latency_ms !== null) parts.push(t('chart.tipLatency', { value: formatMs(slot.avg_latency_ms, lang) }));
    }
    return parts.join(', ');
  };

  const current = active !== null ? (slots[active] ?? null) : null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = active ?? peakIndex;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(n - 1, i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, i - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else if (e.key === 'Escape') {
      setActive(null);
      return;
    }
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  };

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const i = Math.floor(((e.clientX - rect.left) / rect.width) * n);
    setActive(Math.max(0, Math.min(n - 1, i)));
  };

  const tipLeft = current && active !== null ? MARGIN.left + band * active + band / 2 : 0;
  const tipAlign: keyof typeof TIP_ALIGN_CLASS = tipLeft < 120 ? 'start' : tipLeft > width - 120 ? 'end' : 'center';

  return (
    <figure className={styles.figure}>
      <div className={styles.head}>
        <Heading className={styles.title}>{title}</Heading>
        <Button variant="ghost" size="sm" onClick={() => setShowTable((v) => !v)} aria-controls={showTable ? tableId : undefined}>
          {showTable ? t('chart.showChart') : t('chart.showTable')}
        </Button>
      </div>
      <ul className={styles.legend}>
        <li>
          <span className={cx(styles.key, styles.keyAi)} aria-hidden="true" />
          {t('chart.legendAi')}
        </li>
        <li>
          <span className={cx(styles.key, styles.keyEscalated)} aria-hidden="true" />
          {t('chart.legendEscalated')}
        </li>
      </ul>

      {showTable ? (
        <div className={styles.tableWrap} role="region" aria-labelledby={`${tableId}-caption`} tabIndex={0}>
          <table id={tableId} className={styles.table}>
            <caption id={`${tableId}-caption`} className="visually-hidden">
              {t('chart.caption', { window: windowLabel.toLowerCase() })}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t('chart.colStart')}</th>
                <th scope="col" className={styles.num}>
                  {t('chart.colTurns')}
                </th>
                <th scope="col" className={styles.num}>
                  {t('chart.colEscalated')}
                </th>
                <th scope="col" className={styles.num}>
                  {t('chart.colLatency')}
                </th>
              </tr>
            </thead>
            <tbody>
              {slots.map((s) => (
                <tr key={s.t}>
                  <th scope="row">{slotRange(s.t, hours, lang)}</th>
                  <td className={styles.num}>{formatNumber(s.turns, lang)}</td>
                  <td className={styles.num}>{formatNumber(s.escalated, lang)}</td>
                  <td className={styles.num}>{s.avg_latency_ms === null ? t('chart.noLatency') : formatMs(s.avg_latency_ms, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={boxRef} className={styles.plot}>
          <svg width={width} height={svgHeight} className={styles.svg} aria-hidden="true" focusable="false">
            {ticks.map((v) => (
              <g key={v}>
                <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(v)} y2={y(v)} className={v === 0 ? styles.baseline : styles.grid} />
                <text x={MARGIN.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className={styles.tick}>
                  {formatNumber(v, lang)}
                </text>
              </g>
            ))}
            {active !== null ? (
              <rect x={MARGIN.left + band * active} y={MARGIN.top} width={band} height={PLOT_HEIGHT} className={styles.hoverWash} />
            ) : null}
            {slots.map((s, i) => {
              const x = MARGIN.left + band * i + (band - barW) / 2;
              const escH = (s.escalated / top) * PLOT_HEIGHT;
              const aiH = ((s.turns - s.escalated) / top) * PLOT_HEIGHT;
              const gap = escH > 0 && aiH > 0 ? 2 : 0;
              const baseY = MARGIN.top + PLOT_HEIGHT;
              return (
                <g key={s.t} className={active !== null && active !== i ? styles.dim : undefined}>
                  {escH > 0 ? (
                    <path d={columnPath(x, baseY - escH, barW, escH, aiH <= 0)} className={styles.markEscalated} />
                  ) : null}
                  {aiH > 0 ? (
                    <path d={columnPath(x, baseY - escH - gap - Math.max(0, aiH - gap), barW, Math.max(1, aiH - gap), true)} className={styles.markAi} />
                  ) : null}
                </g>
              );
            })}
            {slots.map((s, i) =>
              i % labelStep === 0 ? (
                <text
                  key={`x-${s.t}`}
                  x={MARGIN.left + band * i + band / 2}
                  y={MARGIN.top + PLOT_HEIGHT + 18}
                  textAnchor="middle"
                  className={styles.tick}
                >
                  {slotLabel(s.t, hours, lang)}
                </text>
              ) : null,
            )}
          </svg>
          {/* The plot is a slider over the slots: pointer hover and arrow keys pick a slot, the tooltip reads it. */}
          <div
            className={styles.scrubber}
            style={{ left: MARGIN.left, width: plotW, top: MARGIN.top, height: PLOT_HEIGHT }}
            role="slider"
            tabIndex={0}
            aria-label={`${title}. ${summary}`}
            aria-valuemin={0}
            aria-valuemax={Math.max(0, n - 1)}
            aria-valuenow={active ?? peakIndex}
            aria-valuetext={readout(current ?? peak ?? { t: 0, turns: 0, escalated: 0, avg_latency_ms: null })}
            aria-orientation="horizontal"
            onKeyDown={onKeyDown}
            onFocus={() => {
              setFocused(true);
              setActive((a) => a ?? peakIndex);
            }}
            onBlur={() => {
              setFocused(false);
              setActive(null);
            }}
            onPointerDown={pick}
            onPointerMove={pick}
            onPointerLeave={() => {
              if (!focused) setActive(null);
            }}
          />
          {current ? (
            <div
              className={cx(styles.tooltip, TIP_ALIGN_CLASS[tipAlign])}
              style={{ left: tipLeft, top: Math.max(0, y(current.turns) - 8) }}
              aria-hidden="true"
            >
              <span className={styles.tipTime}>{slotRange(current.t, hours, lang)}</span>
              {current.turns === 0 ? (
                <span className={styles.tipRow}>{t('chart.tipNoTurns')}</span>
              ) : (
                <>
                  <span className={styles.tipRow}>
                    <span className={cx(styles.tipKey, styles.keyAi)} />
                    <strong>{t('chart.tipTurns', { count: current.turns })}</strong>
                  </span>
                  <span className={styles.tipRow}>
                    <span className={cx(styles.tipKey, styles.keyEscalated)} />
                    <strong>{t('chart.tipEscalated', { count: current.escalated })}</strong>
                  </span>
                  {current.avg_latency_ms !== null ? (
                    <span className={styles.tipMuted}>{t('chart.tipLatency', { value: formatMs(current.avg_latency_ms, lang) })}</span>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      )}
    </figure>
  );
}
