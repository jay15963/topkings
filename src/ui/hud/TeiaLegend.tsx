"use client";
/**
 * M5 Teia (docs/M5-TEIA-SPEC.md §11): the map key of the Teia mode, a small dusky card right above the
 * "Mapa" pill, shown only while the Teia mode is on (and the mode fan is closed). Every swatch is drawn
 * with the same colours as the map (render/economy/shaders.ts RIBBON_FRAG and teia.ts MED_FRAG): terra
 * ochre, rio blue, mar white, Rota da Coroa lapis with a gold thread, closed red dashes, and the Feira
 * coins with their rank rings. Folds to its title on short screens. Not a dialog: a plain region.
 */
import { useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import styles from "./TeiaLegend.module.css";

export interface TeiaLegendProps {
  bus: Bus;
  shown: boolean;
}

/** The merchant's balance on a coin (same glyph as the map medallion). */
function Coin({ fill, ring, hair, glow }: { fill: string; ring?: string; hair?: boolean; glow?: boolean }): ReactElement {
  const disc = ring ? 6.4 : 8;
  return (
    <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden className={glow ? styles.coinGlow : undefined}>
      <circle cx={0.8} cy={1.2} r={9} fill="rgba(0,0,0,0.35)" />
      {ring && <circle r={8.6} fill={ring} stroke="#21140a" strokeWidth={0.7} />}
      {hair && <circle r={10.2} fill="none" stroke="#f7e8c0" strokeWidth={1} />}
      <circle r={disc} fill={fill} stroke="#21140a" strokeWidth={1.1} />
      <g transform={`scale(${disc / 10})`} fill="#fdf0cc" stroke="#21140a" strokeWidth={0.9} strokeLinejoin="round">
        <path d="M-0.8 -4.6 L0.8 -4.6 L0.8 4.8 L2.8 4.8 L2.8 6.2 L-2.8 6.2 L-2.8 4.8 L-0.8 4.8 Z" />
        <path d="M-5.6 -3.6 L5.6 -3.6 L5.6 -2.6 L-5.6 -2.6 Z" />
        <circle cy={-5.4} r={1.2} />
        <path d="M-7.8 1 A2.6 2.6 0 0 0 -2.6 1 Z M2.6 1 A2.6 2.6 0 0 0 7.8 1 Z" />
        <path d="M-5.2 -3 L-7.4 1 M-5.2 -3 L-3 1 M5.2 -3 L3 1 M5.2 -3 L7.4 1" fill="none" strokeWidth={0.6} stroke="#fdf0cc" />
      </g>
    </svg>
  );
}

function Line({ kind }: { kind: "terra" | "rio" | "mar" | "coroa" | "fechado" }): ReactElement {
  if (kind === "coroa") {
    return (
      <svg viewBox="0 0 36 12" width="36" height="12" aria-hidden>
        <path d="M2 6 L34 6" stroke="#1a339e" strokeWidth={6} strokeLinecap="round" />
        <path d="M2 6 L34 6" stroke="#ffd157" strokeWidth={1.6} strokeLinecap="round" strokeDasharray="5 3" className={styles.flow} />
      </svg>
    );
  }
  if (kind === "fechado") {
    return (
      <svg viewBox="0 0 36 12" width="36" height="12" aria-hidden>
        <path d="M2 6 L34 6" stroke="#d91f14" strokeWidth={3.2} strokeDasharray="4 3.4" />
      </svg>
    );
  }
  const c = kind === "terra" ? "#d19952" : kind === "rio" ? "#5c9eeb" : "#e0f0ff";
  return (
    <svg viewBox="0 0 36 12" width="36" height="12" aria-hidden>
      <path d="M2 7 Q18 3 34 7" stroke={c} strokeOpacity={0.55} strokeWidth={3.4} fill="none" strokeLinecap="round" />
      <path d="M2 7 Q18 3 34 7" stroke={c} strokeWidth={3.4} fill="none" strokeLinecap="round" strokeDasharray="3 8" className={styles.flow} />
    </svg>
  );
}

export default function TeiaLegend({ bus, shown }: TeiaLegendProps): ReactElement {
  // short screens (mobile landscape) start folded to the title
  const [folded, setFolded] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-height: 640px)").matches);
  return (
    <section className={styles.legend} data-shown={shown || undefined} data-folded={folded || undefined} aria-label="Legenda da Teia de Comércio" aria-hidden={!shown}>
      <button
        type="button"
        className={styles.head}
        tabIndex={shown ? 0 : -1}
        aria-expanded={!folded}
        onClick={() => {
          bus.emit("sfx", { name: folded ? "open" : "close" });
          setFolded((f) => !f);
        }}
      >
        <span className={styles.title}>Teia de Comércio</span>
        <svg className={styles.chev} viewBox="-6 -6 12 12" width="10" height="10" aria-hidden>
          <path d="M-4 -2 L0 2 L4 -2" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className={styles.body}>
        <ul className={styles.list}>
          <li><Line kind="terra" /> Terra (caravanas)</li>
          <li><Line kind="rio" /> Rio (barcaças)</li>
          <li><Line kind="mar" /> Mar (navios)</li>
          <li><Line kind="coroa" /> Rota da Coroa</li>
          <li><Line kind="fechado" /> Trecho fechado (guerra)</li>
        </ul>
        <p className={styles.note}>Quanto mais grossa a linha, mais mercadoria passou no último mês.</p>
        <ul className={styles.list}>
          <li><Coin fill="#b8683a" ring="#ffc747" glow /> Centro mundial</li>
          <li><Coin fill="#4f7a5a" ring="#d6e0f2" /> Centro regional</li>
          <li><Coin fill="#3b62c8" ring="#f2e1b3" /> Sua feira</li>
          <li><Coin fill="#8a5a8c" /> Feira</li>
        </ul>
        <p className={styles.note}>Só aparecem as feiras dos povos que você já conhece: explore para ver o resto da teia.</p>
      </div>
    </section>
  );
}
