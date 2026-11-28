/**
 * Hand-drawn SVG glyphs of the Era do Lume HUD. Each glyph is a <g> drawn in a −12..12 box so it
 * can be embedded in any SVG (scale with a transform). `paint` is a fill/stroke (often a gold-leaf
 * gradient url) supplied by the host SVG.
 */
import type { NascenteType, NoticeCategory, Speed, TimeLawAction } from "@/game/core/types";
import type { Season } from "@/game/time/calendar";

const INK = "#3b2a1a";

// --------------------------------------------------------------------------------------- moons

/** Illuminated fraction of each speed's moon glyph (waxing, lit on the right). */
export const SPEED_PHASE: Record<Speed, number> = { 1: 0.13, 2: 0.34, 3: 0.74, 4: 1, 5: 1 };

/** Path of the lit part of a moon of radius r with illuminated fraction f (0..1]. */
export function moonLitPath(r: number, f: number): string {
  if (f >= 0.999) return `M0 ${-r} A${r} ${r} 0 1 1 0 ${r} A${r} ${r} 0 1 1 0 ${-r} Z`;
  const rx = Math.abs(1 - 2 * f) * r;
  const limb = `M0 ${-r} A${r} ${r} 0 0 1 0 ${r}`;
  if (Math.abs(f - 0.5) < 0.01) return `${limb} L0 ${-r} Z`;
  const sweep = f < 0.5 ? 0 : 1;
  return `${limb} A${rx.toFixed(3)} ${r} 0 0 ${sweep} 0 ${-r} Z`;
}

export function MoonFace({ r, f, lit, dark, rim }: { r: number; f: number; lit: string; dark: string; rim?: string }) {
  return (
    <g>
      <circle r={r} fill={dark} />
      {rim && <circle r={r - 0.3} fill="none" stroke={rim} strokeWidth={0.6} opacity={0.55} />}
      <path d={moonLitPath(r, f)} fill={lit} />
    </g>
  );
}

// ------------------------------------------------------------------------------------- seasons

/** Illuminated season emblems (own colours; used in the date plate's capital). */
export function SeasonGlyph({ season }: { season: Season }) {
  switch (season) {
    case "primavera":
      return (
        <g>
          <path d="M0 9 C-0.5 5 -0.3 2 0 0" stroke="#2f7d5b" strokeWidth={1.3} fill="none" strokeLinecap="round" />
          <path d="M-0.2 6.4 C-3.5 6.8 -6.5 5.2 -7.6 2.4 C-4.6 2 -1.8 3.4 -0.2 6.4 Z" fill="#3f9a6e" stroke={INK} strokeWidth={0.45} />
          <path d="M0.2 4.8 C3.4 5.4 6.6 4 7.8 1.2 C4.8 0.6 1.8 2 0.2 4.8 Z" fill="#4fae7c" stroke={INK} strokeWidth={0.45} />
          {[0, 72, 144, 216, 288].map((a) => (
            <ellipse
              key={a}
              cx={0}
              cy={-4.6}
              rx={2.7}
              ry={3.9}
              transform={`translate(0 -2.2) rotate(${a})`}
              fill="#f7ead0"
              stroke="#c2381f"
              strokeWidth={0.55}
            />
          ))}
          <circle cy={-2.2} r={1.9} fill="#d4a94a" stroke={INK} strokeWidth={0.5} />
        </g>
      );
    case "verao":
      return (
        <g>
          {Array.from({ length: 12 }, (_, i) => {
            const a = (i * 30 * Math.PI) / 180;
            const long = i % 2 === 0;
            const r0 = 5.3;
            const r1 = long ? 10.6 : 8.2;
            const x0 = Math.cos(a - 0.18) * r0;
            const y0 = Math.sin(a - 0.18) * r0;
            const x1 = Math.cos(a) * r1;
            const y1 = Math.sin(a) * r1;
            const x2 = Math.cos(a + 0.18) * r0;
            const y2 = Math.sin(a + 0.18) * r0;
            return (
              <path
                key={i}
                d={`M${x0.toFixed(2)} ${y0.toFixed(2)} L${x1.toFixed(2)} ${y1.toFixed(2)} L${x2.toFixed(2)} ${y2.toFixed(2)} Z`}
                fill={long ? "#e6b54c" : "#c2381f"}
                stroke={INK}
                strokeWidth={0.35}
              />
            );
          })}
          <circle r={5.4} fill="#f2c95e" stroke={INK} strokeWidth={0.6} />
          <circle r={3.6} fill="none" stroke="#c2381f" strokeWidth={0.5} opacity={0.6} />
        </g>
      );
    case "outono":
      return (
        <g transform="rotate(-8)">
          <path
            d="M-7.5 8 C-9 0 -4 -7.5 8.5 -8.8 C8.2 -2 5.6 4.2 -1.4 7 C-3.6 7.9 -5.6 8.2 -7.5 8 Z"
            fill="#c8643a"
            stroke={INK}
            strokeWidth={0.6}
          />
          <path d="M-7.5 8 C-3 3 2 -2 7.6 -7.8" stroke={INK} strokeWidth={0.6} fill="none" />
          <path d="M-2.6 3.1 L-3.4 -1.8 M0.6 0.2 L0.4 -4.6 M3.4 -2.6 L4 -6.2 M-1.2 1.6 L3.4 2.4 M2 -1.2 L6 -0.8" stroke={INK} strokeWidth={0.4} opacity={0.75} />
          <path d="M-7.5 8 L-9.6 10" stroke={INK} strokeWidth={0.8} strokeLinecap="round" />
        </g>
      );
    case "inverno":
    default:
      return (
        <g stroke="#dfe8f6" strokeLinecap="round" fill="none">
          {[0, 60, 120].map((a) => (
            <g key={a} transform={`rotate(${a})`}>
              <path d="M0 -10 L0 10" strokeWidth={1.5} />
              <path d="M0 -6.8 L-2.6 -9.2 M0 -6.8 L2.6 -9.2 M0 6.8 L-2.6 9.2 M0 6.8 L2.6 9.2" strokeWidth={1.1} />
              <path d="M0 -3.4 L-1.8 -5 M0 -3.4 L1.8 -5 M0 3.4 L-1.8 5 M0 3.4 L1.8 5" strokeWidth={0.9} />
            </g>
          ))}
          <circle r={1.6} fill="#8fb0d8" stroke="#3b5aa8" strokeWidth={0.5} />
        </g>
      );
  }
}

// ---------------------------------------------------------------------------------- categories

export function CategoryGlyph({ category, paint }: { category: NoticeCategory; paint: string }) {
  switch (category) {
    case "omen":
      return (
        <g>
          {[-150, -120, -90, -60, -30].map((a) => {
            const r = (a * Math.PI) / 180;
            return (
              <line
                key={a}
                x1={Math.cos(r) * 7.6}
                y1={Math.sin(r) * 7.6 - 0.6}
                x2={Math.cos(r) * 10.8}
                y2={Math.sin(r) * 10.8 - 0.6}
                stroke={paint}
                strokeWidth={1.3}
                strokeLinecap="round"
              />
            );
          })}
          <path d="M-9 1.2 C-5.2 -5 5.2 -5 9 1.2 C5.2 7.2 -5.2 7.2 -9 1.2 Z" fill="none" stroke={paint} strokeWidth={1.5} />
          <circle cy={1.2} r={3.1} fill={paint} />
          <circle cx={-1} cy={0.2} r={0.9} fill="#fff6d8" opacity={0.85} />
        </g>
      );
    case "distant":
      return (
        <g>
          <circle r={6.6} fill="none" stroke={paint} strokeWidth={0.9} />
          <path d="M0 -6 L1 -1 L6 0 L1 1 L0 6 L-1 1 L-6 0 L-1 -1 Z" transform="rotate(45)" fill={paint} opacity={0.75} />
          <path d="M0 -11 L2 -2 L11 0 L2 2 L0 11 L-2 2 L-11 0 L-2 -2 Z" fill={paint} />
          <circle r={1.3} fill="#2a1d10" opacity={0.6} />
        </g>
      );
    case "decision":
      return (
        <g fill={paint}>
          <path d="M-9 5 L-9.4 -4 L-4.4 0.6 L0 -7.2 L4.4 0.6 L9.4 -4 L9 5 Z" />
          <rect x={-9} y={6.2} width={18} height={2.6} rx={0.6} />
          <circle cy={-8.6} r={1.4} />
          <circle cx={-9.4} cy={-5.6} r={1.2} />
          <circle cx={9.4} cy={-5.6} r={1.2} />
        </g>
      );
    case "war":
      return (
        <g>
          <g stroke={paint} strokeWidth={1.6} strokeLinecap="round">
            <line x1={-8.5} y1={8.5} x2={5.2} y2={-5.2} />
            <line x1={8.5} y1={8.5} x2={-5.2} y2={-5.2} />
          </g>
          <path d="M4.2 -4.2 L10 -10 L5.8 -2.6 Z M-4.2 -4.2 L-10 -10 L-5.8 -2.6 Z" fill={paint} />
          <path d="M-6 6 L-3.6 8.4 M6 6 L3.6 8.4" stroke={paint} strokeWidth={2.4} strokeLinecap="round" />
        </g>
      );
    case "battle":
      return (
        <g>
          <path d="M0 -10.5 L8.8 -6.8 L8.2 1.4 C7.2 6.1 3.6 8.8 0 10.8 C-3.6 8.8 -7.2 6.1 -8.2 1.4 L-8.8 -6.8 Z" fill={paint} />
          <path d="M0 -7.4 L5.8 -4.9 L5.4 1 C4.7 4.2 2.4 6.1 0 7.5 C-2.4 6.1 -4.7 4.2 -5.4 1 L-5.8 -4.9 Z" fill="none" stroke="#2a1d10" strokeWidth={0.8} opacity={0.55} />
        </g>
      );
    case "siege":
      return (
        <g>
          <path
            d="M-6 10 L-6 -4 L-8.4 -4 L-8.4 -9.6 L-5.2 -9.6 L-5.2 -7 L-1.6 -7 L-1.6 -9.6 L1.6 -9.6 L1.6 -7 L5.2 -7 L5.2 -9.6 L8.4 -9.6 L8.4 -4 L6 -4 L6 10 Z"
            fill={paint}
          />
          <path d="M-2.4 10 L-2.4 5 C-2.4 2.6 2.4 2.6 2.4 5 L2.4 10 Z" fill="#2a1d10" opacity={0.6} />
        </g>
      );
    case "revolt":
      return (
        <g>
          <path d="M0 -10.5 C4.4 -5.4 6.4 -2 5.4 2.2 C4.8 5 2.6 6.6 0 6.6 C-2.6 6.6 -4.8 5 -5.4 2.2 C-6 -1.2 -3.2 -3.4 -2.2 -6.4 C-1 -3.8 0 -3.2 1.2 -2.6 C1.6 -5.4 0.6 -7.8 0 -10.5 Z" fill={paint} />
          <path d="M-2.6 7.6 L2.6 7.6 L1.6 11 L-1.6 11 Z" fill={paint} opacity={0.8} />
        </g>
      );
    case "succession":
      return (
        <g fill="none" stroke={paint} strokeWidth={1.8}>
          <circle cx={-3.4} cy={1.5} r={5.6} />
          <circle cx={3.4} cy={1.5} r={5.6} />
          <path d="M-1.6 -8.6 L0 -11 L1.6 -8.6 L0 -6.6 Z" fill={paint} stroke="none" />
        </g>
      );
    case "civBirth":
      return (
        <g>
          <path d="M0 10.5 C0.4 6 -0.4 2 0 -1" stroke={paint} strokeWidth={1.6} fill="none" strokeLinecap="round" />
          <path d="M0 -0.6 C-1 -6 -6 -8.6 -9.6 -7.6 C-8.6 -3.4 -4.6 -0.8 0 -0.6 Z" fill={paint} />
          <path d="M0.2 2.6 C1.2 -2.6 6.2 -5 9.8 -4 C8.8 0.2 4.6 2.6 0.2 2.6 Z" fill={paint} opacity={0.85} />
        </g>
      );
    case "armyArrived":
      return (
        <g>
          <line x1={-6.5} y1={-10.5} x2={-6.5} y2={10.5} stroke={paint} strokeWidth={1.6} strokeLinecap="round" />
          <path d="M-6 -9.6 L9 -9.6 L5.6 -5.8 L9 -2 L-6 -2 Z" fill={paint} />
          <circle cx={-6.5} cy={-10.8} r={1.4} fill={paint} />
        </g>
      );
    case "idea":
    default:
      return (
        <g>
          <path
            d="M0 -11 L1.7 -4 L7.6 -7.6 L4 -1.7 L11 0 L4 1.7 L7.6 7.6 L1.7 4 L0 11 L-1.7 4 L-7.6 7.6 L-4 1.7 L-11 0 L-4 -1.7 L-7.6 -7.6 L-1.7 -4 Z"
            fill={paint}
          />
          <circle r={2.2} fill="#fff6d8" opacity={0.8} />
        </g>
      );
  }
}

// ------------------------------------------------------------------------------------ the laws

export function LawGlyph({ action, paint, dark = "#0b0f24" }: { action: TimeLawAction; paint: string; dark?: string }) {
  switch (action) {
    case "pause":
      return (
        <g>
          {Array.from({ length: 12 }, (_, i) => {
            const a = (i * Math.PI) / 6;
            return (
              <line
                key={i}
                x1={Math.cos(a) * 8.6}
                y1={Math.sin(a) * 8.6}
                x2={Math.cos(a) * (i % 2 ? 10 : 11.2)}
                y2={Math.sin(a) * (i % 2 ? 10 : 11.2)}
                stroke={paint}
                strokeWidth={1}
                strokeLinecap="round"
              />
            );
          })}
          <circle r={7.6} fill={paint} />
          <circle r={6.8} fill={dark} />
        </g>
      );
    case "slow":
      return (
        <g transform="rotate(-20)">
          <MoonFace r={8} f={0.3} lit={paint} dark="transparent" />
        </g>
      );
    case "notify":
      return (
        <g>
          <path d="M0 -9.6 C-4.6 -9.6 -6.2 -6 -6.2 -2.2 L-6.2 2.4 L-8.6 5.8 L8.6 5.8 L6.2 2.4 L6.2 -2.2 C6.2 -6 4.6 -9.6 0 -9.6 Z" fill={paint} />
          <circle cy={8} r={1.9} fill={paint} />
          <path d="M-1 -10.6 L1 -10.6" stroke={paint} strokeWidth={1.6} strokeLinecap="round" />
        </g>
      );
    case "silence":
    default:
      return (
        <g stroke={paint} fill="none" strokeLinecap="round">
          <path d="M-9 -1.5 C-4.6 4.4 4.6 4.4 9 -1.5" strokeWidth={1.7} />
          <path d="M-6 2.6 L-7.6 5.6 M-2 4 L-2.6 7.2 M2 4 L2.6 7.2 M6 2.6 L7.6 5.6" strokeWidth={1.2} />
        </g>
      );
  }
}

// ------------------------------------------------------------------------------------ nascentes

export function NascenteGlyph({ type, paint }: { type: NascenteType; paint: string }) {
  switch (type) {
    case "fornalha":
      return (
        <g>
          <path d="M-11 10 L-4 0 L-1 2.6 L1.2 0.6 L4 -1 L11 10 Z" fill={paint} opacity={0.85} />
          <path d="M0.4 -11 C3.6 -7.2 5 -4.6 4.2 -1.6 C3.6 0.6 2 1.6 0 1.6 C-2 1.6 -3.6 0.4 -4 -1.6 C-4.4 -4 -2.2 -5.6 -1.4 -8 C-0.4 -6 0.6 -5.4 1.4 -5 C1.8 -7 1 -9 0.4 -11 Z" fill={paint} />
        </g>
      );
    case "encontro":
      return (
        <g fill="none" stroke={paint} strokeLinecap="round">
          <path d="M-10 -10 C-7 -6 -4 -6 -3 -3 C-2 -0.6 -1 1 0 2.6" strokeWidth={1.7} />
          <path d="M10 -10 C7 -7 5 -4.6 3.4 -2.6 C2 -1 1 1 0 2.6" strokeWidth={1.7} />
          <path d="M0 2.6 C-1.6 5 1.6 7.4 0 11" strokeWidth={2.6} />
        </g>
      );
    case "agulha":
      return (
        <g>
          <path d="M-10 10 L0 -11 L10 10 Z" fill={paint} opacity={0.85} />
          <path d="M-3.6 -3.4 L0 -11 L3.6 -3.4 L1.4 -4.8 L0 -2.8 L-1.6 -4.8 Z" fill="#fff6d8" opacity={0.9} />
          <path d="M-6 10 L1 -2" stroke="#2a1d10" strokeWidth={0.6} opacity={0.4} />
        </g>
      );
    case "fenda":
      return (
        <g>
          <path d="M-11 -8 L-1.6 -8 L0.6 -3.4 L-1.8 0.8 L0.6 5 L-1.2 10 L-11 10 Z" fill={paint} opacity={0.85} />
          <path d="M11 -8 L2.6 -8 L4.8 -3.4 L2.4 0.8 L4.8 5 L3 10 L11 10 Z" fill={paint} opacity={0.85} />
          <path d="M0.6 -8 L2.8 -3.4 L0.4 0.8 L2.8 5 L1 10" fill="none" stroke="#fff6d8" strokeWidth={0.9} opacity={0.9} />
        </g>
      );
    case "veu":
      return (
        <g fill="none" stroke={paint} strokeLinecap="round">
          <path d="M-7.5 -9.5 C-10 -3 -5 1 -7.5 8" strokeWidth={1.6} />
          <path d="M0 -11 C-2.6 -3.6 2.6 0.6 0 9" strokeWidth={2} />
          <path d="M7.5 -9.5 C5 -3 10 1 7.5 8" strokeWidth={1.6} />
          <path d="M-11 10 L11 10" strokeWidth={1.2} opacity={0.7} />
        </g>
      );
    case "cicatriz":
    default:
      return (
        <g>
          <ellipse cy={5} rx={10} ry={4.6} fill="none" stroke={paint} strokeWidth={1.5} />
          <ellipse cy={5.6} rx={5.6} ry={2.2} fill={paint} opacity={0.6} />
          <path d="M0 -11 L1.4 -5.6 L6 -4 L1.4 -2.4 L0 2.6 L-1.4 -2.4 L-6 -4 L-1.4 -5.6 Z" fill={paint} />
        </g>
      );
  }
}

// ------------------------------------------------------------------------------------- helpers

/** Annular sector path (angles in degrees, SVG screen convention: 0° = +x, positive = clockwise). */
export function annularSector(r0: number, r1: number, a0: number, a1: number): string {
  const rad = (d: number) => (d * Math.PI) / 180;
  const p = (r: number, a: number) => `${(Math.cos(rad(a)) * r).toFixed(2)} ${(Math.sin(rad(a)) * r).toFixed(2)}`;
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${p(r1, a0)} A${r1} ${r1} 0 ${large} 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 ${large} 0 ${p(r0, a0)} Z`;
}

export function arcPath(r: number, a0: number, a1: number): string {
  const rad = (d: number) => (d * Math.PI) / 180;
  const p = (a: number) => `${(Math.cos(rad(a)) * r).toFixed(2)} ${(Math.sin(rad(a)) * r).toFixed(2)}`;
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  const sweep = a1 > a0 ? 1 : 0;
  return `M${p(a0)} A${r} ${r} 0 ${large} ${sweep} ${p(a1)}`;
}

/** Safe id prefix for SVG defs from React.useId(). */
export function svgId(raw: string): string {
  return `g${raw.replace(/[^a-zA-Z0-9]/g, "")}`;
}
