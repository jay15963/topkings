"use client";
/**
 * SVG flag / totemic standard from a FlagSpec (GDD §4 "Bandeiras hereditárias"): 15 divisions,
 * 10 tinctures, 40 charges (glyphShapes.tsx), canton (colony: the mother's flag), quarters (union:
 * the parents), totemic standards before ~1500 a.S. (pole, swallow-tailed pennant, carved emblem),
 * gold-leaf edge and a cloth sheen (that drifts when `animated`). Unacceptable specs (filter.ts)
 * render a plain neutral standard.
 */
import { useId, type ReactElement } from "react";
import { FLAG_TINCTURES, type FlagCharge, type FlagSpec } from "@/game/sim/types";
import { isFlagAcceptable } from "./filter";
import { GlyphShape } from "./glyphShapes";
import { ArmsPaint, BorderPaint, OrdinaryPaint, SymbolPaint } from "./heraldry";

export interface FlagProps {
  spec: FlagSpec;
  /** Height in CSS px (width = 1.5 × height; totemic standards are taller than wide: width = ⅔ × height). */
  size?: number;
  title?: string;
  className?: string;
  /** Slow cloth sheen drifting across the flag (civ card, Year-0 screen). */
  animated?: boolean;
}

export function tinctureCss(i: number): string {
  const t = FLAG_TINCTURES[i] ?? FLAG_TINCTURES[1];
  return `rgb(${t.rgb[0]},${t.rgb[1]},${t.rgb[2]})`;
}

const NEUTRAL: FlagSpec = { division: "plain", tinctures: [1], charge: null, totemic: false };

const W = 30;
const H = 20;

function fieldOf(spec: FlagSpec, i: number): string {
  return tinctureCss(spec.tinctures[Math.min(i, spec.tinctures.length - 1)] ?? 1);
}

/** The field divisions of a 30×20 flag. */
function Division({ spec }: { spec: FlagSpec }): ReactElement {
  const a = fieldOf(spec, 0);
  const b = fieldOf(spec, 1);
  const c = fieldOf(spec, 2);
  switch (spec.division) {
    case "plain":
      return <rect width={W} height={H} fill={a} />;
    case "perPale":
      return (
        <>
          <rect width={W / 2} height={H} fill={a} />
          <rect x={W / 2} width={W / 2} height={H} fill={b} />
        </>
      );
    case "perFess":
      return (
        <>
          <rect width={W} height={H / 2} fill={a} />
          <rect y={H / 2} width={W} height={H / 2} fill={b} />
        </>
      );
    case "perBend":
      return (
        <>
          <rect width={W} height={H} fill={b} />
          <path d={`M0 0 L${W} 0 L${W} ${H} Z`} fill={a} />
        </>
      );
    case "perBendSinister":
      return (
        <>
          <rect width={W} height={H} fill={b} />
          <path d={`M0 0 L${W} 0 L0 ${H} Z`} fill={a} />
        </>
      );
    case "perChevron":
      return (
        <>
          <rect width={W} height={H} fill={a} />
          <path d={`M0 ${H} L${W / 2} ${H * 0.36} L${W} ${H} Z`} fill={b} />
        </>
      );
    case "perSaltire":
      return (
        <>
          <rect width={W} height={H} fill={b} />
          <path d={`M0 0 L${W} 0 L${W / 2} ${H / 2} Z M0 ${H} L${W} ${H} L${W / 2} ${H / 2} Z`} fill={a} />
        </>
      );
    case "quarterly":
      return (
        <>
          <rect width={W} height={H} fill={b} />
          <rect width={W / 2} height={H / 2} fill={a} />
          <rect x={W / 2} y={H / 2} width={W / 2} height={H / 2} fill={a} />
        </>
      );
    case "tiercedPale":
      return (
        <>
          <rect width={W / 3 + 0.01} height={H} fill={a} />
          <rect x={W / 3} width={W / 3 + 0.01} height={H} fill={b} />
          <rect x={(2 * W) / 3} width={W / 3} height={H} fill={c} />
        </>
      );
    case "tiercedFess":
      return (
        <>
          <rect width={W} height={H / 3 + 0.01} fill={a} />
          <rect y={H / 3} width={W} height={H / 3 + 0.01} fill={b} />
          <rect y={(2 * H) / 3} width={W} height={H / 3} fill={c} />
        </>
      );
    case "chief":
      return (
        <>
          <rect width={W} height={H} fill={a} />
          <rect width={W} height={H * 0.3} fill={b} />
        </>
      );
    case "base":
      return (
        <>
          <rect width={W} height={H} fill={a} />
          <rect y={H * 0.7} width={W} height={H * 0.3} fill={b} />
        </>
      );
    case "bordure":
      return (
        <>
          <rect width={W} height={H} fill={b} />
          <rect x={2.6} y={2.6} width={W - 5.2} height={H - 5.2} fill={a} />
        </>
      );
    case "gyronny": {
      const cx = W / 2;
      const cy = H / 2;
      const pts: [number, number][] = [
        [0, 0],
        [cx, 0],
        [W, 0],
        [W, cy],
        [W, H],
        [cx, H],
        [0, H],
        [0, cy],
      ];
      return (
        <>
          <rect width={W} height={H} fill={b} />
          {pts.map((p, i) =>
            i % 2 === 0 ? <path key={i} d={`M${cx} ${cy} L${p[0]} ${p[1]} L${pts[(i + 1) % 8][0]} ${pts[(i + 1) % 8][1]} Z`} fill={a} /> : null,
          )}
        </>
      );
    }
    case "wavy": {
      const band = (y: number) =>
        `M0 ${y} C5 ${y - 2.2} 10 ${y - 2.2} 15 ${y} C20 ${y + 2.2} 25 ${y + 2.2} 30 ${y} L30 ${y + 4} C25 ${y + 6.2} 20 ${y + 6.2} 15 ${y + 4} C10 ${y + 1.8} 5 ${y + 1.8} 0 ${y + 4} Z`;
      return (
        <>
          <rect width={W} height={H} fill={a} />
          <path d={`${band(3.2)} ${band(11.2)}`} fill={b} />
        </>
      );
    }
  }
}

const CHARGE_SLOTS: Record<FlagCharge["position"], { x: number; y: number; s: number; dx: number }> = {
  center: { x: W / 2, y: H / 2, s: 0.62, dx: 7 },
  canton: { x: 6.6, y: 5, s: 0.34, dx: 3.6 },
  chief: { x: W / 2, y: 3.1, s: 0.24, dx: 5.4 },
  fly: { x: 22.6, y: H / 2, s: 0.5, dx: 4 },
  hoist: { x: 7.4, y: H / 2, s: 0.5, dx: 4 },
};

function Charge({ charge, scale = 1 }: { charge: FlagCharge; scale?: number }): ReactElement {
  const slot = CHARGE_SLOTS[charge.position] ?? CHARGE_SLOTS.center;
  const fill = tinctureCss(charge.tincture);
  const n = charge.count;
  // Procedural symbols are fitted a little tighter than the legacy glyphs: scale them up to match.
  const s = slot.s * scale * (n === 1 ? 1 : n === 2 ? 0.72 : 0.6) * (charge.sym !== undefined ? 1.12 : 1);
  let spots: [number, number][];
  if (n === 1) spots = [[slot.x, slot.y]];
  else if (n === 2) spots = [[slot.x - slot.dx * 0.62, slot.y], [slot.x + slot.dx * 0.62, slot.y]];
  else if (charge.position === "chief") spots = [[slot.x - slot.dx, slot.y], [slot.x, slot.y], [slot.x + slot.dx, slot.y]];
  else spots = [[slot.x - slot.dx * 0.6, slot.y - 3 * scale], [slot.x + slot.dx * 0.6, slot.y - 3 * scale], [slot.x, slot.y + 3.6 * scale]];
  return (
    <>
      {spots.map(([x, y], i) => (
        <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
          {charge.sym !== undefined ? <SymbolPaint sym={charge.sym} fill={fill} /> : <GlyphShape glyph={charge.glyph} fill={fill} />}
        </g>
      ))}
    </>
  );
}

/** The whole 30×20 flag face (division, quarters, canton, charge) without frame. */
function Face({ spec, id }: { spec: FlagSpec; id: string }): ReactElement {
  const quarters = spec.quarters && spec.quarters.length >= 2 ? spec.quarters : null;
  return (
    <>
      {quarters ? (
        quarters.slice(0, 4).map((q, i) => {
          const two = quarters.length === 2;
          const x = two ? (i % 2) * (W / 2) : (i % 2) * (W / 2);
          const y = two ? 0 : Math.floor(i / 2) * (H / 2);
          const w = W / 2;
          const h = two ? H : H / 2;
          return (
            <svg key={i} x={x} y={y} width={w} height={h} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
              <Division spec={q} />
              {q.ordinary && <OrdinaryPaint o={q.ordinary} fill={tinctureCss(q.ordinary.tincture)} />}
              {q.charge && <Charge charge={{ ...q.charge, position: "center" }} />}
            </svg>
          );
        })
      ) : (
        <>
          <Division spec={spec} />
          {spec.ordinary && <OrdinaryPaint o={spec.ordinary} fill={tinctureCss(spec.ordinary.tincture)} />}
        </>
      )}
      {spec.border && !quarters && <BorderPaint b={spec.border} fill={tinctureCss(spec.border.tincture)} fill2={tinctureCss(spec.border.tincture2)} />}
      {quarters && <path d={`M${W / 2} 0 L${W / 2} ${H} ${quarters.length > 2 ? `M0 ${H / 2} L${W} ${H / 2}` : ""}`} stroke="rgba(226,178,64,.9)" strokeWidth={0.7} />}
      {spec.canton && (
        <g>
          <svg x={0} y={0} width={W * 0.44} height={H * 0.5} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <Division spec={spec.canton} />
            {spec.canton.ordinary && <OrdinaryPaint o={spec.canton.ordinary} fill={tinctureCss(spec.canton.ordinary.tincture)} />}
            {spec.canton.charge && <Charge charge={{ ...spec.canton.charge, position: "center" }} />}
          </svg>
          <rect width={W * 0.44} height={H * 0.5} fill="none" stroke="rgba(226,178,64,.95)" strokeWidth={0.6} />
        </g>
      )}
      {spec.arms && !quarters ? (
        <ArmsPaint arms={spec.arms} charge={spec.charge} tincture={tinctureCss} id={id} scale={spec.canton ? 0.9 : 1} />
      ) : (
        spec.charge && !quarters && <Charge charge={spec.canton && spec.charge.position === "canton" ? { ...spec.charge, position: "fly" } : spec.charge} />
      )}
    </>
  );
}

function Sheen({ id, animated }: { id: string; animated?: boolean }): ReactElement {
  return (
    <defs>
      <linearGradient id={`${id}-sheen`} x1="0" y1="0" x2="1" y2="0.25">
        <stop offset="0" stopColor="#fff" stopOpacity="0" />
        <stop offset="0.38" stopColor="#fff" stopOpacity="0.2" />
        <stop offset="0.5" stopColor="#000" stopOpacity="0.16" />
        <stop offset="0.66" stopColor="#fff" stopOpacity="0.16" />
        <stop offset="1" stopColor="#000" stopOpacity="0.18" />
        {animated && <animate attributeName="x1" values="-0.6;0.2;-0.6" dur="7s" repeatCount="indefinite" />}
        {animated && <animate attributeName="x2" values="0.6;1.4;0.6" dur="7s" repeatCount="indefinite" />}
      </linearGradient>
      <linearGradient id={`${id}-gold`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff3c4" />
        <stop offset="0.3" stopColor="#e9c46c" />
        <stop offset="0.55" stopColor="#8a6421" />
        <stop offset="0.8" stopColor="#d9ae52" />
        <stop offset="1" stopColor="#f8e2a0" />
      </linearGradient>
      <linearGradient id={`${id}-wood`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#3c2610" />
        <stop offset="0.45" stopColor="#9a6a36" />
        <stop offset="1" stopColor="#4a2f14" />
      </linearGradient>
    </defs>
  );
}

function svgSafe(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

export default function Flag({ spec, size = 24, title, className, animated }: FlagProps) {
  const id = `fl${svgSafe(useId())}`;
  const ok = isFlagAcceptable(spec);
  const s = ok ? spec : NEUTRAL;

  if (ok && s.totemic) {
    // Pole + swallow-tailed pennant + carved emblem (20×30).
    const pennant = "M3.8 5.6 L18.6 5.6 L15.4 11 L18.6 16.4 L3.8 16.4 Z";
    return (
      <svg className={className} width={(size * 2) / 3} height={size} viewBox="0 0 20 30" role="img" aria-label={title}>
        {title && <title>{title}</title>}
        <Sheen id={id} animated={animated} />
        <clipPath id={`${id}-clip`}>
          <path d={pennant} />
        </clipPath>
        <rect x={2.5} y={3} width={1.5} height={27} rx={0.6} fill={`url(#${id}-wood)`} />
        <g clipPath={`url(#${id}-clip)`}>
          <svg x={3.8} y={5.6} width={14.8} height={10.8} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <Division spec={s} />
            {s.ordinary && <OrdinaryPaint o={s.ordinary} fill={tinctureCss(s.ordinary.tincture)} />}
          </svg>
          <rect x={3.8} y={5.6} width={14.8} height={10.8} fill={`url(#${id}-sheen)`} />
        </g>
        <path d={pennant} fill="none" stroke="rgba(40,24,10,.7)" strokeWidth={0.45} strokeLinejoin="round" />
        {/* tassels */}
        <path d="M5.4 16.4 L5 19.6 M8.2 16.4 L8 19.2 M11 16.4 L11 19.6" stroke={`url(#${id}-gold)`} strokeWidth={0.6} strokeLinecap="round" />
        {/* carved emblem on the finial */}
        <circle cx={3.25} cy={3} r={2.9} fill={`url(#${id}-gold)`} stroke="rgba(40,24,10,.8)" strokeWidth={0.4} />
        {s.charge && (
          <g transform="translate(3.25 3) scale(0.22)">
            {s.charge.sym !== undefined ? (
              <SymbolPaint sym={s.charge.sym} fill={tinctureCss(s.charge.tincture === 0 ? 7 : s.charge.tincture)} inkWidth={1.6} />
            ) : (
              <GlyphShape glyph={s.charge.glyph} fill={tinctureCss(s.charge.tincture === 0 ? 7 : s.charge.tincture)} inkWidth={1} />
            )}
          </g>
        )}
      </svg>
    );
  }

  return (
    <svg className={className} width={size * 1.5} height={size} viewBox="-0.8 -0.8 31.6 21.6" role="img" aria-label={title}>
      {title && <title>{title}</title>}
      <Sheen id={id} animated={animated} />
      <clipPath id={`${id}-clip`}>
        <rect width={W} height={H} rx={0.8} />
      </clipPath>
      <g clipPath={`url(#${id}-clip)`}>
        <Face spec={s} id={id} />
        <rect width={W} height={H} fill={`url(#${id}-sheen)`} style={{ mixBlendMode: "soft-light" }} />
        <rect width={W} height={H} fill={`url(#${id}-sheen)`} opacity={0.45} />
      </g>
      <rect width={W} height={H} rx={0.8} fill="none" stroke={`url(#${id}-gold)`} strokeWidth={1.1} />
      <rect x={0.75} y={0.75} width={W - 1.5} height={H - 1.5} rx={0.4} fill="none" stroke="rgba(40,24,10,.45)" strokeWidth={0.3} />
    </svg>
  );
}
