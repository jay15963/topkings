/**
 * The 40 heraldic charges of FLAG_GLYPHS as SVG, drawn in a −10..10 box, filled with one tincture and
 * outlined in iron-gall ink like a hand-painted charge. Shapes are original, simple and stylised;
 * none reproduces a real emblem (see filter.ts for the combination rules).
 */
import type { ReactElement } from "react";
import type { FlagGlyph } from "@/game/sim/types";

function star(points: number, r0: number, r1: number, rot = -90): string {
  const p: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? r1 : r0;
    const a = ((rot + (i * 180) / points) * Math.PI) / 180;
    p.push(`${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`);
  }
  return `M${p.join(" L")} Z`;
}

function rays(n: number, r0: number, r1: number, w: number, rot = 0): string {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = ((rot + (i * 360) / n) * Math.PI) / 180;
    const b = a + w;
    const c = a - w;
    out.push(
      `M${(Math.cos(c) * r0).toFixed(2)} ${(Math.sin(c) * r0).toFixed(2)} L${(Math.cos(a) * r1).toFixed(2)} ${(Math.sin(a) * r1).toFixed(2)} L${(Math.cos(b) * r0).toFixed(2)} ${(Math.sin(b) * r0).toFixed(2)} Z`,
    );
  }
  return out.join(" ");
}

const SUN_RAYS = rays(8, 5.4, 9.6, 0.24, 22.5);
const SUN_RAYS_FINE = rays(16, 4.8, 9.8, 0.1);
const STAR8 = star(8, 9.6, 4.4);

/** Filled path data per glyph ("evenodd" so holes work). Stroke-only details are in DETAIL. */
const SHAPE: Record<FlagGlyph, string> = {
  sol: `M0 -5 A5 5 0 1 1 0 5 A5 5 0 1 1 0 -5 Z ${SUN_RAYS}`,
  solRaiado: `M0 -4.2 A4.2 4.2 0 1 1 0 4.2 A4.2 4.2 0 1 1 0 -4.2 Z ${SUN_RAYS_FINE}`,
  crescente: "M2.5 -8.6 A8.8 8.8 0 1 0 2.5 8.6 A7 7 0 1 1 2.5 -8.6 Z",
  estrelaOito: STAR8,
  olho: "M-9.6 0 C-5.6 -6.4 5.6 -6.4 9.6 0 C5.6 6.4 -5.6 6.4 -9.6 0 Z M0 -3.6 A3.6 3.6 0 1 0 0 3.6 A3.6 3.6 0 1 0 0 -3.6 Z M0 -1.5 A1.5 1.5 0 1 1 0 1.5 A1.5 1.5 0 1 1 0 -1.5 Z",
  onda: "M-9.8 2.6 C-7 -3.4 -3.6 -3.4 -1.4 0.6 C0.8 4.6 4.4 4.6 6.2 0 C6.9 -1.8 8.4 -2.4 9.8 -1.6 L9.8 1.6 C8.6 1.2 7.9 2.2 7.4 3.4 C5.2 8.4 -0.2 8.4 -3 3.4 C-5 -0.2 -7 -0.4 -8.6 4.4 Z",
  ondas:
    "M-9.8 -4.4 C-6.6 -8.4 -3.4 -8.4 -0.2 -4.4 C3 -0.4 6.4 -0.4 9.8 -4.4 L9.8 -1.6 C6.4 2.4 3 2.4 -0.2 -1.6 C-3.4 -5.6 -6.6 -5.6 -9.8 -1.6 Z M-9.8 3.2 C-6.6 -0.8 -3.4 -0.8 -0.2 3.2 C3 7.2 6.4 7.2 9.8 3.2 L9.8 6 C6.4 10 3 10 -0.2 6 C-3.4 2 -6.6 2 -9.8 6 Z",
  montanha: "M-10 8 L-1.6 -8.4 L1.2 -3.6 L3.2 -6 L10 8 Z",
  picos: "M-10 8 L-6 -1.6 L-3.4 2.6 L0 -8.6 L3.4 2.6 L6 -1.6 L10 8 Z",
  arvore:
    "M-1.3 9.6 L-1.1 2.4 C-4.4 3.4 -8.4 1.4 -8 -2.6 C-9.6 -5.6 -6.6 -9.2 -3.4 -8 C-1.6 -10.4 2.6 -10 3.6 -7.6 C7 -8.4 9.4 -4.6 7.6 -1.8 C8.4 1.8 4.4 3.8 1.2 2.4 L1.4 9.6 Z",
  pinheiro: "M0 -10 L4.6 -3.8 L2.4 -3.8 L6.8 2.2 L3.6 2.2 L8.6 7.4 L1.3 7.4 L1.3 10 L-1.3 10 L-1.3 7.4 L-8.6 7.4 L-3.6 2.2 L-6.8 2.2 L-2.4 -3.8 L-4.6 -3.8 Z",
  espiga:
    "M-0.6 10 L-0.6 -6 L0.6 -6 L0.6 10 Z M0 -10 C1.6 -8.6 1.6 -6.6 0 -5.4 C-1.6 -6.6 -1.6 -8.6 0 -10 Z M-0.4 -5 C-3.6 -6 -4.4 -3.6 -3.6 -2 C-2 -1.6 -0.6 -2.8 -0.4 -5 Z M0.4 -5 C3.6 -6 4.4 -3.6 3.6 -2 C2 -1.6 0.6 -2.8 0.4 -5 Z M-0.4 -1 C-3.6 -2 -4.4 0.4 -3.6 2 C-2 2.4 -0.6 1.2 -0.4 -1 Z M0.4 -1 C3.6 -2 4.4 0.4 3.6 2 C2 2.4 0.6 1.2 0.4 -1 Z M-0.4 3 C-3.6 2 -4.4 4.4 -3.6 6 C-2 6.4 -0.6 5.2 -0.4 3 Z M0.4 3 C3.6 2 4.4 4.4 3.6 6 C2 6.4 0.6 5.2 0.4 3 Z",
  folha: "M0 -10 C6.4 -6 7.4 2.6 0.8 8.2 L0.8 10 L-0.8 10 L-0.8 8.2 C-7.4 2.6 -6.4 -6 0 -10 Z",
  flor: `${[0, 72, 144, 216, 288]
    .map((d) => {
      const a = ((d - 90) * Math.PI) / 180;
      const x = Math.cos(a) * 5.2;
      const y = Math.sin(a) * 5.2;
      return `M${(x - 3.8).toFixed(2)} ${y.toFixed(2)} A3.8 3.8 0 1 0 ${(x + 3.8).toFixed(2)} ${y.toFixed(2)} A3.8 3.8 0 1 0 ${(x - 3.8).toFixed(2)} ${y.toFixed(2)} Z`;
    })
    .join(" ")} M-2 0 A2 2 0 1 0 2 0 A2 2 0 1 0 -2 0 Z`,
  lotus:
    "M0 -9 C3 -5.4 3 0 0 4.6 C-3 0 -3 -5.4 0 -9 Z M-1.4 5 C-6.4 3.6 -8.6 -1 -8.2 -4.4 C-5 -3.6 -2.4 -0.4 -1.4 5 Z M1.4 5 C6.4 3.6 8.6 -1 8.2 -4.4 C5 -3.6 2.4 -0.4 1.4 5 Z M-9.6 5.6 C-5 8.6 5 8.6 9.6 5.6 C6.4 9.8 -6.4 9.8 -9.6 5.6 Z",
  concha:
    "M0 9.6 L-2.4 7 L-9.4 -1.4 C-9 -7 -4.4 -9.8 0 -9.8 C4.4 -9.8 9 -7 9.4 -1.4 L2.4 7 Z M-4 9.6 L4 9.6 L2.4 7 L-2.4 7 Z",
  peixe: "M-9.8 0 C-6 -6 3 -6.6 6.4 -0.8 L9.8 -5.4 L9 0 L9.8 5.4 L6.4 0.8 C3 6.6 -6 6 -9.8 0 Z M-5.6 -1.6 A1.2 1.2 0 1 0 -5.6 0.8 A1.2 1.2 0 1 0 -5.6 -1.6 Z",
  serpente:
    "M6.6 -9 C9.6 -8.4 9.8 -5 7.6 -4 C4.6 -2.6 -6.2 -5.2 -7.6 0 C-8.6 3.6 -3 4.6 2 3.6 C7.6 2.6 9 6.6 6 9 C3.4 10.8 -3.2 10 -8.6 8.4 L-8.2 6.6 C-3.4 7.8 2.2 8.4 4 7.2 C5.6 6.2 4.8 5.2 2.4 5.6 C-3.6 6.6 -10.6 5.4 -9.8 -0.4 C-9 -7 2.4 -4.4 5.6 -5.8 C6.6 -6.2 6.4 -7.2 5.2 -7.4 Z",
  cervo:
    "M-2.4 2 C-2.4 -0.6 -1.6 -2 0 -2 C1.6 -2 2.4 -0.6 2.4 2 L1.4 8.6 L-1.4 8.6 Z M-1.6 -2.4 L-3 -5.6 L-6.4 -6.6 L-8.6 -10 L-5.8 -8.2 L-4.6 -9.6 L-4.2 -7.4 L-2.4 -6 L-2.2 -9.4 L-0.9 -5.6 Z M1.6 -2.4 L3 -5.6 L6.4 -6.6 L8.6 -10 L5.8 -8.2 L4.6 -9.6 L4.2 -7.4 L2.4 -6 L2.2 -9.4 L0.9 -5.6 Z M-2.6 -0.6 L-6.2 -2.2 L-3.4 1.2 Z M2.6 -0.6 L6.2 -2.2 L3.4 1.2 Z",
  touro:
    "M-4.6 -2 C-4.6 -4 4.6 -4 4.6 -2 L4 4.4 C3.4 8.4 -3.4 8.4 -4 4.4 Z M-4.4 -2.6 C-8 -3 -9.6 -6 -9 -9.4 C-7.6 -6.6 -6 -5.6 -3.6 -5 Z M4.4 -2.6 C8 -3 9.6 -6 9 -9.4 C7.6 -6.6 6 -5.6 3.6 -5 Z M-5 -1 L-8 0.4 L-4.8 1.4 Z M5 -1 L8 0.4 L4.8 1.4 Z",
  cavalo:
    "M-3.2 9.6 C-3.6 4.6 -3 0.6 -5.4 -1.6 C-8.6 -2.6 -9.6 -4.4 -8.4 -5.8 C-6.6 -6.8 -4.4 -6.2 -1.6 -7 L0.4 -10 L1 -7.6 C5.4 -6.4 8.4 -2.4 8.6 3 L8.6 9.6 Z",
  lobo:
    "M0 9.4 L-3.4 4.4 L-8 1.4 L-7.2 -4.6 L-7.8 -10 L-3.6 -6 L3.6 -6 L7.8 -10 L7.2 -4.6 L8 1.4 L3.4 4.4 Z M-4.6 -1.6 L-2 -0.8 L-4.2 0.2 Z M4.6 -1.6 L2 -0.8 L4.2 0.2 Z",
  urso:
    "M-7.4 -6.6 A2.8 2.8 0 1 1 -3.2 -8.4 C-1.2 -9 1.2 -9 3.2 -8.4 A2.8 2.8 0 1 1 7.4 -6.6 C9 -3.6 9 1.6 7 4.6 C5.2 7.6 2.6 9 0 9 C-2.6 9 -5.2 7.6 -7 4.6 C-9 1.6 -9 -3.6 -7.4 -6.6 Z M-1.6 3.2 L1.6 3.2 L0 5.2 Z",
  falcao:
    "M0 -6.4 C1.6 -6.4 2.4 -5 2 -3.2 L9.8 -6.4 C8.6 -2 6 0.6 2.4 1.4 L3.6 6.4 L0 4.4 L-3.6 6.4 L-2.4 1.4 C-6 0.6 -8.6 -2 -9.8 -6.4 L-2 -3.2 C-2.4 -5 -1.6 -6.4 0 -6.4 Z",
  coruja:
    "M-6.4 -9.4 L-3 -6 L3 -6 L6.4 -9.4 L6.6 -3 C8.6 0.6 8 6.4 3.6 9 L-3.6 9 C-8 6.4 -8.6 0.6 -6.6 -3 Z M-2.8 -4.2 A2.6 2.6 0 1 0 -2.8 1 A2.6 2.6 0 1 0 -2.8 -4.2 Z M2.8 -4.2 A2.6 2.6 0 1 0 2.8 1 A2.6 2.6 0 1 0 2.8 -4.2 Z",
  garca:
    "M3.4 -9.6 L8.6 -8 L3.8 -7.6 C2.6 -5.6 4.6 -3.4 3.6 -0.8 C7 0 7.4 3.4 4 4.8 L-6.6 3.6 C-3.6 2.4 -1.6 1.2 0.6 -0.6 C1.8 -3.2 0.4 -6 1.8 -8.6 Z M-0.6 4.4 L-1.8 10 L-0.8 10 L0.6 4.6 Z M1.8 4.6 L1.6 10 L2.6 10 L2.8 4.6 Z",
  escaravelho:
    "M0 -6.6 C3.6 -6.6 5.6 -3 5.6 1.2 C5.6 5.6 3 8.6 0 8.6 C-3 8.6 -5.6 5.6 -5.6 1.2 C-5.6 -3 -3.6 -6.6 0 -6.6 Z M-2.6 -7 C-2.6 -9.4 2.6 -9.4 2.6 -7 Z M-5.4 -1.6 L-9.4 -4 L-9.6 -2.6 L-5.6 0 Z M5.4 -1.6 L9.4 -4 L9.6 -2.6 L5.6 0 Z M-5.4 3 L-9.6 3.4 L-9.4 4.8 L-5.2 4.6 Z M5.4 3 L9.6 3.4 L9.4 4.8 L5.2 4.6 Z",
  torre:
    "M-6 9.6 L-5 -4 L-7 -4 L-7 -9.6 L-4.2 -9.6 L-4.2 -7.4 L-1.4 -7.4 L-1.4 -9.6 L1.4 -9.6 L1.4 -7.4 L4.2 -7.4 L4.2 -9.6 L7 -9.6 L7 -4 L5 -4 L6 9.6 Z M-2 9.6 L-2 5 C-2 2.4 2 2.4 2 5 L2 9.6 Z M-0.9 -2.6 L0.9 -2.6 L0.9 0.6 L-0.9 0.6 Z",
  portal: "M-8.6 9.6 L-8.6 -2 C-8.6 -12 8.6 -12 8.6 -2 L8.6 9.6 Z M-4.6 9.6 L-4.6 -1 C-4.6 -6.6 4.6 -6.6 4.6 -1 L4.6 9.6 Z",
  coroa:
    "M-9 6.4 L-9.6 -5 L-5 -0.6 L0 -8.4 L5 -0.6 L9.6 -5 L9 6.4 Z M-9 7.6 L9 7.6 L9 9.6 L-9 9.6 Z M0 -10.4 A1.5 1.5 0 1 1 0 -7.4 A1.5 1.5 0 1 1 0 -10.4 Z",
  lanca: "M0 -10 L2.6 -4 L0.8 -3 L0.8 10 L-0.8 10 L-0.8 -3 L-2.6 -4 Z M-2.6 -2 L2.6 -2 L2.6 -0.6 L-2.6 -0.6 Z",
  arco:
    "M-3 -9.8 C6 -6.4 6 6.4 -3 9.8 L-3.6 8.4 C3.8 5.2 3.8 -5.2 -3.6 -8.4 Z M-3.6 -8.8 L-3 -8.8 L-3 8.8 L-3.6 8.8 Z M-8.6 -0.5 L5.6 -0.5 L5.6 -2 L9.6 0 L5.6 2 L5.6 0.5 L-8.6 0.5 Z",
  machado:
    "M-0.9 -9.6 L0.9 -9.6 L0.9 10 L-0.9 10 Z M0.9 -8.4 C4.4 -10 8.8 -8.2 9.8 -3.4 C8.6 -3.2 7.8 -2.2 7.4 -0.4 C5.2 -1.8 3 -2 0.9 -1.4 Z M-0.9 -6.6 L-5.2 -5.2 L-0.9 -3.4 Z",
  roda: `M0 -9.4 A9.4 9.4 0 1 1 0 9.4 A9.4 9.4 0 1 1 0 -9.4 Z M0 -7.4 A7.4 7.4 0 1 0 0 7.4 A7.4 7.4 0 1 0 0 -7.4 Z M0 -2.4 A2.4 2.4 0 1 1 0 2.4 A2.4 2.4 0 1 1 0 -2.4 Z ${[0, 72, 144, 216, 288]
    .map((d) => {
      const a = ((d - 90) * Math.PI) / 180;
      const px = Math.cos(a + Math.PI / 2) * 0.75;
      const py = Math.sin(a + Math.PI / 2) * 0.75;
      const x0 = Math.cos(a) * 2;
      const y0 = Math.sin(a) * 2;
      const x1 = Math.cos(a) * 7.6;
      const y1 = Math.sin(a) * 7.6;
      return `M${(x0 + px).toFixed(2)} ${(y0 + py).toFixed(2)} L${(x1 + px).toFixed(2)} ${(y1 + py).toFixed(2)} L${(x1 - px).toFixed(2)} ${(y1 - py).toFixed(2)} L${(x0 - px).toFixed(2)} ${(y0 - py).toFixed(2)} Z`;
    })
    .join(" ")}`,
  chama:
    "M0 10 C-5.6 10 -8 6 -7 1.4 C-6.2 -2.4 -3.4 -4 -2.6 -8 C-0.6 -5.8 0 -4 -0.6 -1.6 C1.4 -3 2.2 -6.6 1.6 -10 C6.2 -6.4 8.4 -1.4 7.4 3.4 C6.6 7.6 3.6 10 0 10 Z",
  gota: "M0 -10 C3.4 -4.6 7 -0.6 7 3.4 C7 7.4 3.8 10 0 10 C-3.8 10 -7 7.4 -7 3.4 C-7 -0.6 -3.4 -4.6 0 -10 Z",
  chave:
    "M-9.6 -0.1 A4.4 4.4 0 1 1 -1.2 -1.2 L9.6 -1.2 L9.6 1.2 L8 1.2 L8 4.6 L5.8 4.6 L5.8 1.2 L4.2 1.2 L4.2 3.6 L2.2 3.6 L2.2 1.2 L-1.2 1.2 A4.4 4.4 0 0 1 -9.6 -0.1 Z M-5.4 -2 A2 2 0 1 0 -5.4 2 A2 2 0 1 0 -5.4 -2 Z",
  anel: "M0 -5.6 A7.8 7.8 0 1 1 0 10 A7.8 7.8 0 1 1 0 -5.6 Z M0 -3.4 A5.6 5.6 0 1 0 0 7.8 A5.6 5.6 0 1 0 0 -3.4 Z M0 -10 L3.4 -6.8 L0 -3.8 L-3.4 -6.8 Z",
  nascente:
    "M-8.6 9.6 C-8.6 6.4 -4.6 5 0 5 C4.6 5 8.6 6.4 8.6 9.6 Z M-0.9 5 L-0.6 -3.6 L0.6 -3.6 L0.9 5 Z M-0.6 -2.6 C-4.6 -6.6 -8 -4 -8.6 0.6 L-7.2 0.6 C-6.4 -2.6 -4 -4 -1.4 -1.4 Z M0.6 -2.6 C4.6 -6.6 8 -4 8.6 0.6 L7.2 0.6 C6.4 -2.6 4 -4 1.4 -1.4 Z M0 -10 L1.4 -6.4 L0 -5 L-1.4 -6.4 Z",
  veio:
    "M-9.6 7.4 C-6 7.6 -6.6 2 -3 1.6 C0.6 1.2 0.4 -3.4 3.6 -4.2 C6.2 -4.8 6.4 -7.6 8.8 -9.2 L9.6 -8 C7.6 -6.6 7.4 -3.4 4 -2.6 C1.6 -2 2 2.8 -2.6 3.4 C-5.4 3.8 -5.2 9.4 -9.6 9.2 Z M-3 -0.6 A2.2 2.2 0 1 1 -3 3.8 A2.2 2.2 0 1 1 -3 -0.6 Z M3.6 -6.4 A2.2 2.2 0 1 1 3.6 -2 A2.2 2.2 0 1 1 3.6 -6.4 Z",
};

/** A charge glyph centred at 0,0 in a −10..10 box. */
export function GlyphShape({ glyph, fill, ink = "rgba(28,18,10,.72)", inkWidth = 0.55 }: { glyph: FlagGlyph; fill: string; ink?: string; inkWidth?: number }): ReactElement {
  return <path d={SHAPE[glyph] ?? SHAPE.sol} fill={fill} fillRule="evenodd" stroke={ink} strokeWidth={inkWidth} strokeLinejoin="round" />;
}

/** pt-BR names of the charges (civ card, accessibility). */
export const GLYPH_LABEL: Record<FlagGlyph, string> = {
  sol: "sol",
  solRaiado: "sol raiado",
  crescente: "crescente",
  estrelaOito: "estrela de oito pontas",
  olho: "olho",
  onda: "onda",
  ondas: "ondas",
  montanha: "montanha",
  picos: "picos",
  arvore: "árvore",
  pinheiro: "pinheiro",
  espiga: "espiga",
  folha: "folha",
  flor: "flor",
  lotus: "lótus",
  concha: "concha",
  peixe: "peixe",
  serpente: "serpente",
  cervo: "cervo",
  touro: "touro",
  cavalo: "cavalo",
  lobo: "lobo",
  urso: "urso",
  falcao: "falcão",
  coruja: "coruja",
  garca: "garça",
  escaravelho: "escaravelho",
  torre: "torre",
  portal: "portal",
  coroa: "coroa",
  lanca: "lança",
  arco: "arco",
  machado: "machado",
  roda: "roda",
  chama: "chama",
  gota: "gota",
  chave: "chave",
  anel: "anel",
  nascente: "nascente",
  veio: "veio",
};
