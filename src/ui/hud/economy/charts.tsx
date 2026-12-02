"use client";

/**
 * Lightweight chart kit for the Livro de Contas (ui-econ): SVG sparkline, line, stacked area, bars
 * and donut. Charts stretch to their box (viewBox + non-scaling strokes), draw in with an ink stroke
 * animation, ease between updates (CSS transitions on paths), and show a parchment tooltip with a
 * crosshair on hover. No dependencies; allocation per render only (the ledger refreshes ≤ 5 Hz).
 */
import { useId, useMemo, useState, type ReactNode } from "react";
import styles from "./Economy.module.css";

export interface Series {
  label: string;
  color: string;
  values: ArrayLike<number>;
}

type Fmt = (v: number) => string;
const defFmt: Fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("pt-BR") : v.toFixed(1).replace(".", ","));

function extent(series: Series[], stacked = false, zero = true): [number, number] {
  let lo = zero ? 0 : Infinity;
  let hi = -Infinity;
  const n = series[0]?.values.length ?? 0;
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (const s of series) {
      const v = s.values[i];
      if (!Number.isFinite(v)) continue;
      if (stacked) acc += v;
      else {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    if (stacked) hi = Math.max(hi, acc);
  }
  if (!Number.isFinite(hi)) hi = 1;
  if (!Number.isFinite(lo)) lo = 0;
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.08;
  return [zero ? Math.min(0, lo) : lo - pad, hi + pad];
}

function linePath(vals: ArrayLike<number>, n: number, W: number, H: number, lo: number, hi: number, base?: ArrayLike<number>): string {
  let d = "";
  for (let i = 0; i < n; i++) {
    const x = n <= 1 ? 0 : (i / (n - 1)) * W;
    const v = (vals[i] ?? 0) + (base ? base[i] : 0);
    const y = H - ((v - lo) / (hi - lo)) * H;
    d += `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }
  return d;
}

/** Tiny trend line for table cells. */
export function Sparkline({ values, color = "#8a5a1c", w = 72, h = 18 }: { values: ArrayLike<number>; color?: string; w?: number; h?: number }) {
  const n = values.length;
  if (n < 2) return <svg width={w} height={h} />;
  const [lo, hi] = extent([{ label: "", color, values }], false, false);
  const d = linePath(values, n, w, h - 2, lo, hi);
  const last = values[n - 1];
  const first = values[0];
  const up = last >= first;
  return (
    <svg width={w} height={h} className={styles.spark} aria-hidden>
      <path d={`${d}L${w},${h}L0,${h}Z`} fill={color} opacity={0.12} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.3} pathLength={1} className={styles.draw} />
      <circle cx={w} cy={h - 2 - ((last - lo) / (hi - lo)) * (h - 2)} r={2} fill={up ? "#3f7a3a" : "#a8321e"} />
    </svg>
  );
}

interface HoverProps {
  n: number;
  height: number;
  /** y-axis labels, drawn as HTML over the plot (on a parchment backdrop) so fills never cover them */
  axis?: { lo: number; hi: number; fmt: Fmt };
  xLabel?: (i: number) => string;
  rows: (i: number) => { label: string; color: string; value: string }[];
  children: (hover: number) => ReactNode;
}

/** Shared hover layer: crosshair + tooltip; children draw the chart (hover index or −1). */
function Hover({ n, height, axis, xLabel, rows, children }: HoverProps) {
  const [hover, setHover] = useState(-1);
  const [px, setPx] = useState(0);
  return (
    <div
      className={styles.chartBox}
      style={{ height }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        setHover(Math.round(f * (n - 1)));
        setPx(f);
      }}
      onPointerLeave={() => setHover(-1)}
    >
      {children(hover)}
      {axis && n > 1 && <AxisLabels {...axis} />}
      {n < 2 && (
        <div className={styles.chartEmpty}>
          <i aria-hidden>✒</i>
          <span>O escriba ainda tem poucos meses no livro. A curva aparece a partir do segundo mês.</span>
        </div>
      )}
      {hover >= 0 && n > 1 && (
        <>
          <div className={styles.crosshair} style={{ left: `${(hover / (n - 1)) * 100}%` }} />
          <div className={styles.tooltip} style={px > 0.6 ? { right: `${(1 - px) * 100 + 2}%` } : { left: `${px * 100 + 2}%` }}>
            {xLabel && <div className={styles.ttHead}>{xLabel(hover)}</div>}
            {rows(hover).map((r) => (
              <div key={r.label} className={styles.ttRow}>
                <i style={{ background: r.color }} />
                <span>{r.label}</span>
                <b>{r.value}</b>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Last `tail` samples of every series (history range 10/50/120 months); xLabel shifted to match. */
function tailOf(series: Series[], tail: number | undefined, xLabel?: (i: number) => string): [Series[], ((i: number) => string) | undefined] {
  const n = series[0]?.values.length ?? 0;
  if (!tail || tail >= n) return [series, xLabel];
  const off = n - tail;
  const cut = series.map((s) => ({ ...s, values: Array.prototype.slice.call(s.values, off) as number[] }));
  return [cut, xLabel ? (i: number) => xLabel(i + off) : undefined];
}

export function LineChart({ series: all, height = 180, fmt = defFmt, xLabel: xl, zero = true, tail }: { series: Series[]; height?: number; fmt?: Fmt; xLabel?: (i: number) => string; zero?: boolean; tail?: number }) {
  const [series, xLabel] = useMemo(() => tailOf(all, tail, xl), [all, tail, xl]);
  const W = 1000;
  const H = 400;
  const n = series[0]?.values.length ?? 0;
  const [lo, hi] = useMemo(() => extent(series, false, zero), [series, zero]);
  const gid = useId();
  return (
    <Hover n={n} height={height} axis={{ lo, hi, fmt }} xLabel={xLabel} rows={(i) => series.map((s) => ({ label: s.label, color: s.color, value: fmt(s.values[i] ?? 0) }))}>
      {(hover) => (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={styles.chartSvg}>
          <Grid W={W} H={H} lo={lo} hi={hi} />
          {series.map((s, k) => {
            const d = linePath(s.values, n, W, H, lo, hi);
            return (
              <g key={s.label}>
                <defs>
                  <linearGradient id={`${gid}-${k}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={s.color} stopOpacity={0.28} />
                    <stop offset="1" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                </defs>
                {series.length <= 2 && <path d={`${d}L${W},${H}L0,${H}Z`} fill={`url(#${gid}-${k})`} className={styles.ease} />}
                <path d={d} fill="none" stroke={s.color} strokeWidth={2.2} vectorEffect="non-scaling-stroke" pathLength={1} className={`${styles.draw} ${styles.ease}`} />
              </g>
            );
          })}
          {hover >= 0 &&
            series.map((s) => (
              <circle key={s.label} cx={(hover / Math.max(1, n - 1)) * W} cy={H - (((s.values[hover] ?? 0) - lo) / (hi - lo)) * H} r={6} fill={s.color} stroke="#fff6dc" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            ))}
        </svg>
      )}
    </Hover>
  );
}

export function StackedArea({ series: all, height = 200, fmt = defFmt, xLabel: xl, tail }: { series: Series[]; height?: number; fmt?: Fmt; xLabel?: (i: number) => string; tail?: number }) {
  const [series, xLabel] = useMemo(() => tailOf(all, tail, xl), [all, tail, xl]);
  const W = 1000;
  const H = 400;
  const n = series[0]?.values.length ?? 0;
  const [lo, hi] = useMemo(() => extent(series, true), [series]);
  const paths = useMemo(() => {
    const base = new Float32Array(n);
    return series.map((s) => {
      const top = linePath(s.values, n, W, H, lo, hi, base);
      const bottom = linePath(base, n, W, H, lo, hi);
      // Reverse the bottom edge for a closed band.
      const pts = bottom.slice(1).split("L").reverse().join("L");
      for (let i = 0; i < n; i++) base[i] += s.values[i] ?? 0;
      return `${top}L${pts}Z`;
    });
  }, [series, n, lo, hi]);
  return (
    <Hover
      n={n}
      height={height}
      axis={{ lo, hi, fmt }}
      xLabel={xLabel}
      rows={(i) => {
        const rows = series.map((s) => ({ label: s.label, color: s.color, value: fmt(s.values[i] ?? 0) }));
        rows.push({ label: "Total", color: "transparent", value: fmt(series.reduce((a, s) => a + (s.values[i] ?? 0), 0)) });
        return rows;
      }}
    >
      {() => (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={styles.chartSvg}>
          <Grid W={W} H={H} lo={lo} hi={hi} />
          {paths.map((d, k) => (
            <path key={series[k].label} d={d} fill={series[k].color} fillOpacity={0.82} stroke="#2a1a08" strokeOpacity={0.35} strokeWidth={1} vectorEffect="non-scaling-stroke" className={`${styles.rise} ${styles.ease}`} style={{ animationDelay: `${k * 60}ms` }} />
          ))}
        </svg>
      )}
    </Hover>
  );
}

function Grid({ W, H, lo, hi }: { W: number; H: number; lo: number; hi: number }) {
  const lines = [0, 0.25, 0.5, 0.75, 1];
  return (
    <g className={styles.grid}>
      {lines.map((f) => (
        <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} vectorEffect="non-scaling-stroke" />
      ))}
      {lo < 0 && hi > 0 && <line x1={0} x2={W} y1={H - ((0 - lo) / (hi - lo)) * H} y2={H - ((0 - lo) / (hi - lo)) * H} className={styles.zeroLine} vectorEffect="non-scaling-stroke" />}
    </g>
  );
}

/**
 * y-axis values as HTML chips over the plot: top, middle and bottom grid lines (plus 0 when the range
 * crosses it). Outside the stretched SVG so text never distorts, and above the fills so it stays legible.
 */
function AxisLabels({ lo, hi, fmt }: { lo: number; hi: number; fmt: Fmt }) {
  const marks: { f: number; v: number }[] = [0, 0.5, 1].map((f) => ({ f, v: hi - (hi - lo) * f }));
  if (lo < 0 && hi > 0) {
    const f = hi / (hi - lo);
    if (Math.abs(f - 0.5) > 0.12 && f > 0.12 && f < 0.88) marks.push({ f, v: 0 });
  }
  return (
    <div className={styles.axisLabels} aria-hidden>
      {marks.map(({ f, v }) => (
        <span key={f} style={{ top: `${f * 100}%`, transform: f < 0.05 ? "translateY(2px)" : "translateY(calc(-100% - 2px))" }}>
          {fmt(v)}
        </span>
      ))}
    </div>
  );
}

/** Paired horizontal bars (oferta × demanda) with labels; square-root scale so small goods stay readable. */
export function PairBars({ rows, fmt = defFmt, onPick, picked }: { rows: { key: number; label: ReactNode; a: number; b: number; color: string }[]; fmt?: Fmt; onPick?: (k: number) => void; picked?: number }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.a, r.b)));
  return (
    <div className={styles.pairBars}>
      {rows.map((r, i) => (
        <button type="button" key={r.key} className={styles.pairRow} aria-pressed={picked === r.key} onClick={() => onPick?.(r.key)}>
          <span className={styles.pairLabel}>{r.label}</span>
          <span className={styles.pairTrack}>
            <i className={styles.barA} style={{ width: `${Math.sqrt(r.a / max) * 100}%`, background: r.color, transitionDelay: `${i * 12}ms` }} />
            <i className={styles.barB} style={{ width: `${Math.sqrt(r.b / max) * 100}%`, transitionDelay: `${i * 12}ms` }} />
          </span>
          <span className={styles.pairNum}>
            {fmt(r.a)} / {fmt(r.b)}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Donut with a legend; hover highlights a slice. */
export function Donut({ items, size = 150, center, fmt = defFmt }: { items: { label: string; value: number; color: string }[]; size?: number; center?: ReactNode; fmt?: Fmt }) {
  const [hover, setHover] = useState(-1);
  const total = items.reduce((a, b) => a + Math.max(0, b.value), 0) || 1;
  const R = 50;
  const r = 32;
  const starts: number[] = [];
  items.reduce((acc, it) => {
    starts.push(acc);
    return acc + (Math.max(0, it.value) / total) * Math.PI * 2;
  }, -Math.PI / 2);
  const arcs = items.map((it, i) => {
    const a0 = starts[i];
    const a1 = a0 + (Math.max(0, it.value) / total) * Math.PI * 2;
    const big = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad: number, a: number) => `${(60 + rad * Math.cos(a)).toFixed(2)},${(60 + rad * Math.sin(a)).toFixed(2)}`;
    const full = a1 - a0 >= Math.PI * 2 - 1e-4;
    const d = full
      ? `M${p(R, 0)}A${R},${R} 0 1 1 ${p(R, Math.PI)}A${R},${R} 0 1 1 ${p(R, 0)}Z`
      : `M${p(R, a0)}A${R},${R} 0 ${big} 1 ${p(R, a1)}L${p(r, a1)}A${r},${r} 0 ${big} 0 ${p(r, a0)}Z`;
    return { d, mid: (a0 + a1) / 2, i };
  });
  return (
    <div className={styles.donutWrap}>
      <svg viewBox="0 0 120 120" width={size} height={size} className={styles.donut}>
        {arcs.map(({ d, mid, i }) => (
          <path
            key={items[i].label}
            d={d}
            fill={items[i].color}
            stroke="#f4e6c2"
            strokeWidth={0.8}
            style={{ transform: hover === i ? `translate(${Math.cos(mid) * 3}px, ${Math.sin(mid) * 3}px)` : undefined, animationDelay: `${i * 70}ms` }}
            className={styles.slice}
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(-1)}
          />
        ))}
        <foreignObject x={30} y={38} width={60} height={44}>
          <div className={styles.donutCenter}>{hover >= 0 ? <><b>{fmt(items[hover].value)}</b><span>{Math.round((items[hover].value / total) * 100)}%</span></> : center}</div>
        </foreignObject>
      </svg>
      <ul className={styles.legend}>
        {items.map((it, i) => (
          <li key={it.label} data-hover={hover === i} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(-1)}>
            <i style={{ background: it.color }} />
            <span>{it.label}</span>
            <b>{fmt(it.value)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A 0..max meter bar (standard of living, staffing, efficiency). */
export function Meter({ value, max = 1, color, label }: { value: number; max?: number; color?: string; label?: string }) {
  const f = Math.max(0, Math.min(1, value / max));
  const c = color ?? (f < 0.35 ? "#a8321e" : f < 0.6 ? "#c99a2e" : "#3f7a3a");
  return (
    <span className={styles.meter} title={label}>
      <i style={{ width: `${f * 100}%`, background: c }} />
    </span>
  );
}
