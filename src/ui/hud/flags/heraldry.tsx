"use client";
/**
 * M5 heraldic layers for <Flag>: procedural symbols (symbols.ts), ordinaries with line styles, edge
 * borders and the crowned escutcheon (coat of arms). Everything is drawn in the 30×20 flag frame.
 */
import type { ReactElement } from "react";
import type { FlagArms, FlagBorder, FlagCharge, FlagOrdinary } from "@/game/sim/types";
import { symbolGeo } from "./symbols";

const W = 30;
const H = 20;
const INK = "rgba(28,18,10,.78)";

/** A procedural symbol filled with one tincture and outlined in iron-gall ink (−10..10 box). */
export function SymbolPaint({ sym, fill, ink = INK, inkWidth = 1.1 }: { sym: number; fill: string; ink?: string; inkWidth?: number }): ReactElement | null {
  const g = symbolGeo(sym);
  if (!g) return null;
  return (
    <>
      {g.fill && <path d={g.fill} fill="none" stroke={ink} strokeWidth={inkWidth} strokeLinejoin="round" />}
      {g.lines.map((l, i) => (
        <path key={`i${i}`} d={l.d} fill="none" stroke={ink} strokeWidth={l.w + inkWidth} strokeLinejoin="round" strokeLinecap="round" />
      ))}
      {g.fill && <path d={g.fill} fill={fill} />}
      {g.lines.map((l, i) => (
        <path key={`f${i}`} d={l.d} fill="none" stroke={fill} strokeWidth={l.w} strokeLinejoin="round" strokeLinecap="round" />
      ))}
    </>
  );
}

// ───────── ordinaries ─────────

function wave(line: FlagOrdinary["line"], t: number): number {
  const period = 3.2;
  const u = (((t / period) % 1) + 1) % 1;
  switch (line) {
    case "wavy":
      return Math.sin(u * Math.PI * 2) * 0.75;
    case "indented":
      return (Math.abs(u - 0.5) * 2 - 0.5) * 1.5;
    case "embattled":
      return u < 0.5 ? 0.7 : -0.7;
    default:
      return 0;
  }
}

/** Points of an edge from a to b, displaced perpendicular by the line style. */
function edge(ax: number, ay: number, bx: number, by: number, line: FlagOrdinary["line"], sign: number): number[] {
  const len = Math.hypot(bx - ax, by - ay);
  const nx = -(by - ay) / len;
  const ny = (bx - ax) / len;
  const steps = line === "straight" ? 1 : line === "embattled" ? Math.ceil(len / 0.4) : Math.ceil(len / 0.4);
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * len;
    const d = wave(line, t) * sign;
    out.push(ax + ((bx - ax) * i) / steps + nx * d, ay + ((by - ay) * i) / steps + ny * d);
  }
  return out;
}

function band(ax: number, ay: number, bx: number, by: number, width: number, line: FlagOrdinary["line"]): string {
  const len = Math.hypot(bx - ax, by - ay);
  const nx = (-(by - ay) / len) * (width / 2);
  const ny = ((bx - ax) / len) * (width / 2);
  const e1 = edge(ax + nx, ay + ny, bx + nx, by + ny, line, 1);
  const e2 = edge(ax - nx, ay - ny, bx - nx, by - ny, line, 1);
  const pts: string[] = [];
  for (let i = 0; i < e1.length; i += 2) pts.push(`${e1[i].toFixed(2)} ${e1[i + 1].toFixed(2)}`);
  for (let i = e2.length - 2; i >= 0; i -= 2) pts.push(`${e2[i].toFixed(2)} ${e2[i + 1].toFixed(2)}`);
  return `M${pts.join("L")}Z`;
}

export function ordinaryPath(o: FlagOrdinary): { d: string; evenOdd?: boolean } {
  switch (o.kind) {
    case "pale":
      return { d: band(W / 2, -1, W / 2, H + 1, 7, o.line) };
    case "fess":
      return { d: band(-1, H / 2, W + 1, H / 2, 6, o.line) };
    case "bend":
      return { d: band(-2, -1.3, W + 2, H + 1.3, 5.4, o.line) };
    case "bendSinister":
      return { d: band(-2, H + 1.3, W + 2, -1.3, 5.4, o.line) };
    case "twoBars":
      return { d: band(-1, 6, W + 1, 6, 2.8, o.line) + band(-1, 14, W + 1, 14, 2.8, o.line) };
    case "twoPales":
      return { d: band(10.5, -1, 10.5, H + 1, 3, o.line) + band(19.5, -1, 19.5, H + 1, 3, o.line) };
    case "chevron":
      return { d: "M-1 17.6L15 5.2L31 17.6L31 22.4L15 10L-1 22.4Z" };
    case "pile":
      return { d: "M8.6 -1L21.4 -1L15 16Z" };
    case "orle":
      return { d: `M2.2 2.2H${W - 2.2}V${H - 2.2}H2.2Z M3.6 3.6V${H - 3.6}H${W - 3.6}V3.6Z`, evenOdd: true };
  }
}

export function OrdinaryPaint({ o, fill }: { o: FlagOrdinary; fill: string }): ReactElement {
  const p = ordinaryPath(o);
  return (
    <>
      <path d={p.d} fill="none" stroke={INK} strokeWidth={0.5} fillRule={p.evenOdd ? "evenodd" : "nonzero"} />
      <path d={p.d} fill={fill} fillRule={p.evenOdd ? "evenodd" : "nonzero"} />
    </>
  );
}

// ───────── borders ─────────

export function BorderPaint({ b, fill, fill2 }: { b: FlagBorder; fill: string; fill2: string }): ReactElement {
  const t = 1.9;
  const ringD = `M0 0H${W}V${H}H0Z M${t} ${t}V${H - t}H${W - t}V${t}Z`;
  const parts: ReactElement[] = [<path key="r" d={ringD} fill={fill} fillRule="evenodd" />];
  if (b.kind === "compony") {
    const n = 12;
    for (let i = 0; i < n; i += 2) {
      const x = (W / n) * i;
      parts.push(<rect key={`t${i}`} x={x} y={0} width={W / n} height={t} fill={fill2} />, <rect key={`b${i}`} x={x + W / n} y={H - t} width={W / n} height={t} fill={fill2} />);
    }
    for (let i = 0; i < 8; i += 2) {
      const y = (H / 8) * i;
      parts.push(<rect key={`l${i}`} x={0} y={y + H / 8} width={t} height={H / 8} fill={fill2} />, <rect key={`r${i}`} x={W - t} y={y} width={t} height={H / 8} fill={fill2} />);
    }
  } else if (b.kind === "bezants") {
    const dots: [number, number][] = [];
    for (let i = 0; i < 9; i++) dots.push([1.6 + (i * (W - 3.2)) / 8, t / 2], [1.6 + (i * (W - 3.2)) / 8, H - t / 2]);
    for (let i = 1; i < 5; i++) dots.push([t / 2, (i * H) / 5], [W - t / 2, (i * H) / 5]);
    dots.forEach(([x, y], i) => parts.push(<circle key={`d${i}`} cx={x} cy={y} r={0.62} fill={fill2} stroke={INK} strokeWidth={0.15} />));
  } else if (b.kind === "indented" || b.kind === "engrailed") {
    // teeth / scallops pointing inwards along the inner edge
    const d: string[] = [];
    const step = 2;
    const tooth = (x: number, y: number, dx: number, dy: number, nx: number, ny: number) => {
      if (b.kind === "indented") d.push(`M${x} ${y}L${x + dx / 2 + nx} ${y + dy / 2 + ny}L${x + dx} ${y + dy}Z`);
      else d.push(`M${x} ${y}Q${x + dx / 2 + nx * 1.6} ${y + dy / 2 + ny * 1.6} ${x + dx} ${y + dy}Z`);
    };
    for (let x = t; x < W - t - 0.1; x += step) {
      tooth(x, t, Math.min(step, W - t - x), 0, 0, 0.9);
      tooth(x, H - t, Math.min(step, W - t - x), 0, 0, -0.9);
    }
    for (let y = t; y < H - t - 0.1; y += step) {
      tooth(t, y, 0, Math.min(step, H - t - y), 0.9, 0);
      tooth(W - t, y, 0, Math.min(step, H - t - y), -0.9, 0);
    }
    parts.push(<path key="teeth" d={d.join("")} fill={fill} />);
  }
  parts.push(<rect key="ink" x={t} y={t} width={W - 2 * t} height={H - 2 * t} fill="none" stroke={INK} strokeWidth={0.22} />);
  return <>{parts}</>;
}

// ───────── escutcheon ─────────

const SHIELD: Record<FlagArms["shield"], string> = {
  heater: "M-6 -7H6V0C6 4 3 6.2 0 7.6C-3 6.2 -6 4 -6 0Z",
  round: "M-6 -7H6V1A6 6.4 0 0 1 -6 1Z",
  iberian: "M-6 -7H6V1.6A6 5.8 0 0 1 -6 1.6Z",
  french: "M-6 -7H6V3.6Q6 5.6 4 5.6H1.6L0 7.6L-1.6 5.6H-4Q-6 5.6 -6 3.6Z",
  kite: "M0 -7.4C5 -7.4 6 -4.4 6 -2C6 2 2.4 5.6 0 8C-2.4 5.6 -6 2 -6 -2C-6 -4.4 -5 -7.4 0 -7.4Z",
  oval: "M0 -7.4A5.6 7.4 0 1 1 0 7.4A5.6 7.4 0 1 1 0 -7.4Z",
  lozenge: "M0 -7.8L6.2 0L0 7.8L-6.2 0Z",
};


function wreath(): ReactElement[] {
  const out: ReactElement[] = [];
  for (let s = -1; s <= 1; s += 2)
    for (let i = 0; i < 7; i++) {
      const a = ((-70 + i * 26) * Math.PI) / 180;
      const cx = s * Math.cos(a) * 7.8;
      const cy = Math.sin(a) * 7.4 + 1;
      const rot = s * (-70 + i * 26 + 90) + (s > 0 ? 20 : -20);
      out.push(<ellipse key={`${s}${i}`} cx={cx} cy={cy} rx={0.95} ry={2.1} transform={`rotate(${rot.toFixed(1)} ${cx.toFixed(2)} ${cy.toFixed(2)})`} />);
    }
  return out;
}

export function ArmsPaint({
  arms,
  charge,
  tincture,
  id,
  scale = 1,
}: {
  arms: FlagArms;
  charge: FlagCharge | null;
  tincture: (i: number) => string;
  id: string;
  scale?: number;
}): ReactElement {
  const hasCrown = arms.crown >= 0;
  const cy = hasCrown ? 11.6 : 10;
  const k = (hasCrown ? 0.98 : 1.1) * scale;
  const shape = SHIELD[arms.shield] ?? SHIELD.heater;
  const clip = `${id}-arms`;
  const n = charge?.count ?? 1;
  const spots: [number, number, number][] =
    n === 1 ? [[0, -0.3, 0.45]] : n === 2 ? [[-2.6, -0.3, 0.27], [2.6, -0.3, 0.27]] : [[-2.6, -2.6, 0.26], [2.6, -2.6, 0.26], [0, 2.6, 0.26]];
  return (
    <g transform={`translate(${W / 2} ${cy}) scale(${k})`}>
      {arms.wreath && (
        <g fill={tincture(arms.crownTincture)} stroke={INK} strokeWidth={0.25}>
          {wreath()}
        </g>
      )}
      <clipPath id={clip}>
        <path d={shape} />
      </clipPath>
      <path d={shape} fill="rgba(20,12,6,.35)" transform="translate(0.35 0.45)" />
      <g clipPath={`url(#${clip})`}>
        <rect x={-8} y={-9} width={16} height={18} fill={tincture(arms.field)} />
        {arms.field2 !== undefined && arms.div === "perPale" && <rect x={0} y={-9} width={8} height={18} fill={tincture(arms.field2)} />}
        {arms.field2 !== undefined && arms.div === "perFess" && <rect x={-8} y={0} width={16} height={9} fill={tincture(arms.field2)} />}
        {arms.field2 !== undefined && arms.div === "chief" && <rect x={-8} y={-9} width={16} height={4.4} fill={tincture(arms.field2)} />}
        {charge &&
          spots.map(([x, y, s], i) => (
            <g key={i} transform={`translate(${x} ${arms.div === "chief" && n === 1 ? y + 1.4 : y}) scale(${arms.div === "chief" && n === 1 ? s * 0.85 : s})`}>
              {charge.sym !== undefined ? <SymbolPaint sym={charge.sym} fill={tincture(charge.tincture)} inkWidth={1.4} /> : null}
            </g>
          ))}
        <ellipse cx={-2.6} cy={-3.6} rx={4} ry={3} fill="#fff" opacity={0.12} />
      </g>
      <path d={shape} fill="none" stroke={INK} strokeWidth={0.9} />
      <path d={shape} fill="none" stroke={`url(#${id}-gold)`} strokeWidth={0.55} />
      {hasCrown && (
        <g transform="translate(0 -9.4) scale(0.33)">
          <SymbolPaint sym={arms.crown} fill={tincture(arms.crownTincture)} inkWidth={1.6} />
        </g>
      )}
    </g>
  );
}
