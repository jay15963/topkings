"use client";

/**
 * "Terra ao redor" chips (city card and the colonists' Colonizar preview): one chip per area
 * potential with its % and a tooltip saying which extraction buildings it allows, up to which level
 * and at what yield (mirrors econ-core maxLevelAt / sourceMul: level ≤ ceil(v×5), output × v×1.5,
 * or 0.5 + v for Mata/Rocha/Barro;
 * v = 0 refuses the building).
 */
import { BUILDINGS } from "@/game/sim/economy/catalog";
import { MAX_BUILDING_LEVEL, type AreaPotentialKey } from "@/game/sim/economy/types";
import { Tip } from "../codex/Tip";
import styles from "./Economy.module.css";

export const AREA_LABEL = ["Campos", "Pasto", "Pomar", "Pesca", "Mata", "Rocha", "Barro"];
const AREA_KEYS: AreaPotentialKey[] = ["campos", "pasto", "pomar", "pesca", "mata", "rocha", "barro"];
/** "sem … ao redor" wording per potential. */
const AREA_NONE = ["sem campo fértil", "sem pasto", "sem terra de pomar", "sem água de pesca", "sem mata", "sem rocha", "sem barro"];

/** Buildings fed by each area potential (catalog order). */
const AREA_BUILDINGS: { name: string; maxLevel: number }[][] = AREA_KEYS.map((k) =>
  BUILDINGS.filter((b) => b.source?.type === "area" && b.source.potential === k).map((b) => ({ name: b.name, maxLevel: Math.min(b.maxLevel, MAX_BUILDING_LEVEL) })),
);

function joinPt(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} e ${xs[xs.length - 1]}`;
}

/** "12%", "<1%" for a tiny non-zero share, "—" for none. */
export function areaPct(v: number): string {
  if (!(v > 0)) return "—";
  const p = Math.round(v * 100);
  return p < 1 ? "<1%" : `${p}%`;
}

/** Tooltip line for one potential (v 0..1). */
export function areaTipText(i: number, v: number): string {
  const bs = AREA_BUILDINGS[i] ?? [];
  const names = joinPt(bs.map((b) => `**${b.name}**`));
  if (!(v > 0)) return `${AREA_LABEL[i]}: ${AREA_NONE[i]} ao redor. Não dá ${names || "obra de extração"} aqui (potencial 0).`;
  const lvl = Math.max(1, Math.min(MAX_BUILDING_LEVEL, Math.ceil(v * 5 - 1e-9)));
  // Wood, stone and clay (i 4..6): 0.5 + v (poor land = few levels, not useless ones); food: v × 1.5.
  const mul = (i >= 4 ? 0.5 + v : v * 1.5).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const per = bs.map((b) => `${b.name} até nível ${Math.min(lvl, b.maxLevel)}`);
  return `${AREA_LABEL[i]} ${areaPct(v)}: ${per.length ? joinPt(per) : "nenhuma obra"}, ${bs.length > 1 ? "rendem" : "rende"} ×${mul} da produção cheia. Veja [[terra-ao-redor]].`;
}

/** The 7 chips; `values` 0..1 in AREA_POTENTIAL order. */
export default function AreaChips({ values, compact }: { values: readonly number[]; compact?: boolean }) {
  return (
    <div className={styles.areaChips} data-compact={compact || undefined}>
      {AREA_LABEL.map((label, i) => {
        const v = values[i] ?? 0;
        const none = !(v > 0);
        return (
          <Tip key={label} text={areaTipText(i, v)}>
            <span className={styles.areaChip} style={{ ["--a" as string]: v }} data-none={none || undefined}>
              {label} <b>{areaPct(v)}</b>
            </span>
          </Tip>
        );
      })}
    </div>
  );
}
