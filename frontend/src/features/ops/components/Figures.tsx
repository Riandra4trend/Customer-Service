import type { ReactNode } from 'react';
import { Icon, cx } from '../../../ui';
import styles from './Figures.module.css';

export type FigureTone = 'attention' | 'danger';

export interface StatProps {
  label: ReactNode;
  /** The value, or null for "no data" (then `empty` explains why). */
  value: ReactNode | null;
  /** Text shown instead of the value when it is null (e.g. "No data"). */
  emptyValue: ReactNode;
  /** Secondary line: a unit, a rate, or the reason a value is missing. */
  hint?: ReactNode;
  tone?: FigureTone;
  /** Grid span on wide layouts (2 = double width). */
  wide?: boolean;
  className?: string;
}

/**
 * One figure in a `<StatGrid>` (a `<dl>`): label, value, optional hint. A null value renders "no data" in muted
 * text, never a 0 stand-in. Tones color the value and add an icon; the label always names what it counts.
 */
export function Stat({ label, value, emptyValue, hint, tone, wide, className }: StatProps) {
  const missing = value === null || value === undefined;
  return (
    <div className={cx(styles.stat, wide && styles.wide, className)}>
      <dt className={styles.label}>{label}</dt>
      <dd className={cx(styles.value, missing && styles.valueMissing, !missing && tone && styles[tone])}>
        {!missing && tone ? <Icon name="warning" size={18} className={styles.toneIcon} /> : null}
        {missing ? emptyValue : value}
      </dd>
      {hint ? <dd className={styles.hint}>{hint}</dd> : null}
    </div>
  );
}

export function StatGrid({ children, className, columns }: { children: ReactNode; className?: string; columns?: 2 | 3 | 4 }) {
  return <dl className={cx(styles.grid, columns && styles[`cols${columns}`], className)}>{children}</dl>;
}

export interface BarDatum {
  key: string;
  label: string;
  value: number;
  /** Text next to the bar (defaults to the value). */
  display?: string;
  tone?: 'danger';
  /** Accessible and visible secondary text (e.g. share of total). */
  note?: string;
}

/**
 * Horizontal bar list for magnitude comparison (one hue for every bar, the label names the category). Values sit
 * at the bar tip; the list is an ordinary list so screen readers read label and value together.
 */
export function BarList({ data, label, max }: { data: readonly BarDatum[]; label: string; max?: number }) {
  const top = max ?? Math.max(1, ...data.map((d) => d.value));
  return (
    <ul className={styles.barList} aria-label={label}>
      {data.map((d) => {
        const pct = top > 0 ? Math.max(0, Math.min(100, (d.value / top) * 100)) : 0;
        return (
          <li key={d.key} className={styles.barRow}>
            <span className={styles.barLabel}>{d.label}</span>
            <span className={styles.barTrack} aria-hidden="true">
              <span
                className={cx(styles.barFill, d.tone === 'danger' && styles.barDanger, d.value === 0 && styles.barZero)}
                style={{ width: `${pct}%` }}
              />
            </span>
            <span className={styles.barValue}>
              {d.display ?? d.value}
              {d.note ? <span className={styles.barNote}> · {d.note}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export interface SplitPart {
  key: string;
  label: string;
  fraction: number;
  display: string;
  variant: 'brand' | 'muted';
}

/**
 * One whole split into two complementary parts (automation vs escalation): a single bar with a 2px surface gap
 * and a legend that carries every value in text.
 */
export function SplitBar({ parts, label }: { parts: readonly SplitPart[]; label: string }) {
  return (
    <figure className={styles.split}>
      <figcaption className="visually-hidden">{label}</figcaption>
      <div className={styles.splitTrack} aria-hidden="true">
        {parts.map((p) =>
          p.fraction > 0 ? (
            <span
              key={p.key}
              className={cx(styles.splitPart, p.variant === 'brand' ? styles.seriesBrand : styles.seriesMuted)}
              style={{ flexGrow: p.fraction }}
            />
          ) : null,
        )}
      </div>
      <ul className={styles.legend}>
        {parts.map((p) => (
          <li key={p.key} className={styles.legendItem}>
            <span className={cx(styles.swatch, p.variant === 'brand' ? styles.seriesBrand : styles.seriesMuted)} aria-hidden="true" />
            <span className={styles.legendValue}>{p.display}</span>
            <span className={styles.legendLabel}>{p.label}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/**
 * A single value against a 0..max scale with an optional reference tick (the RAG minimum score). The fill is
 * the brand hue, the track a lighter step of it.
 */
export function Meter({
  value,
  max,
  label,
  valueText,
  reference,
}: {
  value: number;
  max: number;
  label: string;
  valueText: string;
  reference?: { value: number; label: string };
}) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const refPct = reference ? Math.max(0, Math.min(100, (reference.value / max) * 100)) : null;
  return (
    <div className={styles.meter}>
      <div
        className={styles.meterTrack}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
      >
        <span className={styles.meterFill} style={{ width: `${pct}%` }} />
        {refPct !== null ? <span className={styles.meterRef} style={{ left: `${refPct}%` }} aria-hidden="true" /> : null}
      </div>
      {reference && refPct !== null ? (
        <div className={styles.meterScale} aria-hidden="true">
          <span className={styles.meterRefLabel} style={{ left: `${refPct}%` }}>
            {reference.label}
          </span>
        </div>
      ) : null}
    </div>
  );
}
