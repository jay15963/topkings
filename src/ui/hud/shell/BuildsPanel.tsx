"use client";

/**
 * GDD §6h painel de obras: the right column (between Unidades and Diplomacia) lists every building in
 * work in the player's towns — town, building and the level being raised, a gold progress bar and the
 * estimated time (the town's obra per month is spent on its lots in lot order, so a lot waits for the
 * ones before it). A click opens the town's window and flies to it. Not a dialog: it never pauses time.
 * Fold state persists in localStorage (folded by default on short screens). Data: econ store cities
 * (CityEconView.lots: progress, obraLeft; obraCap).
 */
import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import { BUILDINGS } from "@/game/sim/economy/catalog";
import { haptic } from "../hudStore";
import { attachSimHud } from "../simHud";
import { attachCrown, useCrownView } from "../crown/crownStore";
import { attachEcon, useEcon } from "../economy/econStore";
import { Term, Tip } from "../codex/Tip";
import styles from "./Shell.module.css";

const FOLD_KEY = "topkings.buildsPanelFolded";
const KIND_LABEL: Record<string, string> = { extracao: "Extração", oficina: "Oficina", instituicao: "Instituição" };

interface BuildRow {
  key: string;
  sid: number;
  town: string;
  name: string;
  kind: string;
  level: number;
  p: number;
  /** Estimated days to finish (−1 = stalled: no obra this month). */
  days: number;
}

function fmtDays(d: number): string {
  if (d < 0) return "parada";
  if (d <= 1) return "termina já";
  if (d < 60) return `${Math.ceil(d)} dias`;
  const m = Math.round(d / 30);
  return m < 24 ? `${m} meses` : `${Math.round(m / 12)} anos`;
}

function Hammer(): ReactElement {
  return (
    <svg viewBox="-10 -10 20 20" width="18" height="18" aria-hidden>
      <path d="M-7 8 L2 -1" fill="none" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
      <path d="M-1 -6 L4 -9 L9 -4 L6 1 Z" fill="rgba(246,217,138,0.3)" stroke="#f6d98a" strokeWidth={1.4} strokeLinejoin="round" />
    </svg>
  );
}

export default function BuildsPanel({ bus }: { bus: Bus }) {
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const econ = useMemo(() => attachEcon(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useCrownView(crown);
  const econV = useEcon(econ);
  const [folded, setFolded] = useState(() => {
    try {
      const v = window.localStorage.getItem(FOLD_KEY);
      if (v === "1" || v === "0") return v === "1";
      return window.innerHeight < 500;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(FOLD_KEY, folded ? "1" : "0");
    } catch {
      /* storage blocked */
    }
  }, [folded]);

  const rows = useMemo(() => {
    void econV;
    const out: BuildRow[] = [];
    for (const c of econ.cities) {
      let cum = 0;
      for (const l of c.lots) {
        if (l.building < 0 || l.progress >= 1) continue;
        const b = BUILDINGS[l.building];
        if (!b) continue;
        cum += Math.max(0, l.obraLeft ?? 0);
        out.push({
          key: `${c.settlementId}:${l.lot}`,
          sid: c.settlementId,
          town: c.name,
          name: b.name,
          kind: b.kind,
          level: l.level + 1,
          p: l.progress,
          days: c.obraCap > 0 ? (cum / c.obraCap) * 30 : -1,
        });
      }
    }
    out.sort((a, b) => (a.days < 0 ? 1e9 : a.days) - (b.days < 0 ? 1e9 : b.days));
    return out;
  }, [econ, econV]);

  if (!crown.player || hud.onboarding) return null;

  const open = (r: BuildRow) => {
    haptic(8);
    econ.setCity(r.sid);
    const b = hud.settlements;
    if (b) for (let i = 0; i < b.count; i++) if (b.id[i] === r.sid) bus.emit("flyTo", { lon: b.lon[i], lat: b.lat[i], widthKm: 900 });
  };

  const towns = new Set(rows.map((r) => r.sid)).size;
  return (
    <aside className={`${styles.units} ${styles.builds}`} data-folded={folded || undefined} aria-label="Painel de obras">
      <div className={styles.unitsHead}>
        <Hammer />
        <span>
          <Term id="lotes">Obras</Term> · {rows.length}
        </span>
        <button
          type="button"
          className={styles.headBtn}
          aria-label={folded ? "Abrir o painel de obras" : "Recolher o painel de obras"}
          onClick={() => {
            bus.emit("sfx", { name: folded ? "open" : "close" });
            setFolded(!folded);
          }}
        >
          {folded ? "▾" : "▴"}
        </button>
      </div>
      <div className={styles.unitScroll}>
        {rows.length === 0 && <div className={styles.unitsEmpty}>Nenhuma obra em andamento. Abra uma cidade e toque num lote livre para construir.</div>}
        {rows.length > 0 && towns > 1 && <div className={styles.bpNote}>{towns} cidades construindo</div>}
        {rows.map((r, i) => (
          <Tip
            key={r.key}
            block
            title={`${r.name} · nível ${r.level}`}
            text={`${KIND_LABEL[r.kind] ?? "Obra"} em **${r.town}**: ${Math.round(r.p * 100)}% feito, ${r.days < 0 ? "parada (a cidade não tem obra neste mês)" : `termina em cerca de ${fmtDays(r.days)}`}. A obra da cidade vai para os lotes em ordem: um lote espera os de antes. Mais obra: ferramentas, foco Construir e o setor de construção do [[orcamento|Orçamento]].`}
          >
            <button type="button" className={styles.bpRow} style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }} onClick={() => open(r)}>
              <span className={styles.bpTown}>{r.town}</span>
              <span className={styles.bpEta} data-stalled={r.days < 0 || undefined}>
                {fmtDays(r.days)}
              </span>
              <span className={styles.bpName}>
                {r.name} <small>nível {r.level}</small>
              </span>
              <span className={styles.bpBar}>
                <i style={{ width: `${Math.round(Math.max(0.03, r.p) * 100)}%` }} />
              </span>
            </button>
          </Tip>
        ))}
      </div>
    </aside>
  );
}
