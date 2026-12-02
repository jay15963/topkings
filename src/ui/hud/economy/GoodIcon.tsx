"use client";

/** One painted medallion per good (ui-econ): tinted disc, gold rim, a small ink glyph on top. */
import { GOODS_UI } from "./meta";
import styles from "./Economy.module.css";

/* 24×24 glyphs, drawn in ink over the tint. */
const GLYPH: Record<string, string> = {
  grao: "M12 4v16M12 7c-3 0-4 2-4 3 2 0 4-1 4-3zm0 0c3 0 4 2 4 3-2 0-4-1-4-3zM12 11c-3 0-4 2-4 3 2 0 4-1 4-3zm0 0c3 0 4 2 4 3-2 0-4-1-4-3z",
  peixe: "M4 12c3-5 9-5 12 0-3 5-9 5-12 0zM16 12l4-3v6zM8 11h.1",
  gado: "M6 9c-2 0-3-2-3-3M18 9c2 0 3-2 3-3M7 8h10v5c0 3-2 5-5 5s-5-2-5-5zM10 15h4",
  frutas: "M12 8c-4 0-6 3-6 6s2 5 6 5 6-2 6-5-2-6-6-6zM12 8c0-2 1-3 3-4",
  sal: "M6 18l6-11 6 11zM9 14h6",
  madeira: "M5 9h14v6H5zM5 9c-1 0-2 1-2 3s1 3 2 3M19 12h.1",
  pedra: "M5 17l2-7 5-3 6 3 1 7zM9 11l3 3 3-3",
  argila: "M7 9h10l-1 9H8zM9 6h6v3H9z",
  la: "M7 14a3 3 0 0 1 2-5 3 3 0 0 1 6 0 3 3 0 0 1 2 5 3 3 0 0 1-5 3 3 3 0 0 1-5-3z",
  linho: "M8 19V8M12 19V5M16 19V8M8 8l-2-2M12 5l2-2M16 8l2-2",
  cobre: "M5 15l7-7 7 7-7 4z",
  estanho: "M6 10h12v8H6zM9 10V7h6v3",
  ferro: "M4 16h16l-2-5H6zM8 11V8h8v3",
  ouro: "M12 6a6 6 0 1 0 .1 0zM12 9v6M10 10h3a1 1 0 0 1 0 2h-2a1 1 0 0 0 0 2h3",
  cavalos: "M8 19v-6l-3-2 3-5 4 1 4 4v8M12 7l1-3",
  piche: "M12 4c3 4 5 6 5 9a5 5 0 0 1-10 0c0-3 2-5 5-9z",
  bronze: "M6 17l3-9h6l3 9zM9 13h6",
  ferramentas: "M5 19l9-9M12 6l4-2 4 4-2 4-4-1zM5 5l4 4",
  armas: "M12 3v13M9 16h6M12 16v5M10 6l2-3 2 3",
  moveis: "M6 10h12v4H6zM7 14v5M17 14v5M8 10V6h8v4",
  tecidos: "M5 6h14v12H5zM5 10h14M5 14h14M9 6v12M15 6v12",
  ceramica: "M9 5h6l-1 3c3 1 4 4 3 7-1 3-3 4-5 4s-4-1-5-4c-1-3 0-6 3-7z",
  pao: "M4 14c0-4 4-6 8-6s8 2 8 6v2H4zM9 10l-1 3M13 10l-1 3M17 11l-1 3",
  vinho: "M8 4h8c0 5-2 7-4 7s-4-2-4-7zM12 11v7M8 19h8",
  papel: "M7 4h8l3 3v13H7zM15 4v3h3M9 11h7M9 14h7M9 17h5",
  incenso: "M12 19v-6M8 19h8M12 11c-2-2 2-3 0-5M14 9c-1-1 1-2 0-3",
  seda: "M4 8c4-3 8 3 16 0v8c-8 3-12-3-16 0z",
  tinturas: "M12 4c2 4 5 7 5 10a5 5 0 0 1-10 0c0-3 3-6 5-10zM10 15a2 2 0 0 0 2 2",
  joias: "M7 9l2-3h6l2 3-5 9zM7 9h10M10 6l2 3 2-3",
  especiarias: "M6 16c0-4 3-7 6-7s6 3 6 7zM6 16h12M12 9V6M10 6h4",
};

export default function GoodIcon({ good, size = 22, title }: { good: number; size?: number; title?: boolean }) {
  const g = GOODS_UI[good];
  if (!g) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={styles.goodIcon} role="img" aria-label={g.name}>
      {title && <title>{g.name}</title>}
      <circle cx={12} cy={12} r={11} fill={g.color} />
      <circle cx={12} cy={12} r={11} fill="url(#econ-gloss)" />
      <circle cx={12} cy={12} r={10.6} fill="none" stroke="#6b4a1c" strokeWidth={1.1} />
      <path d={GLYPH[g.key] ?? ""} fill="none" stroke="#21160a" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" transform="translate(2.4 2.4) scale(0.8)" />
    </svg>
  );
}

/** Shared gradient defs (mount once). */
export function EconDefs() {
  return (
    <svg width={0} height={0} style={{ position: "absolute" }} aria-hidden>
      <defs>
        <radialGradient id="econ-gloss" cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#fff" stopOpacity={0.55} />
          <stop offset="0.5" stopColor="#fff" stopOpacity={0.05} />
          <stop offset="1" stopColor="#000" stopOpacity={0.25} />
        </radialGradient>
      </defs>
    </svg>
  );
}
