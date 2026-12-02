"use client";

/**
 * "Embarcar" on a land host (army panel): enabled with an own fleet moored within 30 km; shows
 * "sobem X · ficam Y" from the fleet's free transport (the sim answers with the real split).
 */
import { useMemo } from "react";
import type { Bus } from "@/game/core/bus";
import type { ArmyInfo } from "@/game/sim/types";
import type { CrownStore } from "../crown/crownStore";
import { Tip } from "../codex/Tip";
import { fmtNum } from "../economy/meta";
import { NavyStore, attachNavy, embarkPreview, fleetNear, useNavy } from "./navyView";
import styles from "./Navy.module.css";

export default function EmbarkButton({ bus, store, army, className, disabled }: { bus: Bus; store: CrownStore; army: ArmyInfo; className?: string; disabled?: boolean }) {
  const navy = useMemo(() => attachNavy(bus), [bus]);
  useNavy(navy);
  if (!navy.live && !navy.fake) return null;
  const near = fleetNear(navy, army);
  const pv = near ? embarkPreview(army, near.fleet) : null;
  const text = near
    ? `Embarcar na ${near.fleet.name} (${Math.round(near.dist)} km). Sobem ${fmtNum(pv!.up)} homens${pv!.stay > 0 ? ` e ficam ${fmtNum(pv!.stay)} na praia (falta [[embarque|transporte]])` : ""}. Colonos e exploradores também embarcam.`
    : "Para [[embarque|embarcar]], leve uma frota sua a até 30 km desta hoste, na costa.";
  return (
    <Tip text={text}>
      <button
        type="button"
        className={className}
        disabled={disabled || !near || !pv || pv.up <= 0}
        onClick={() => {
          if (!near) return;
          void store.submit(NavyStore.order({ kind: "embark", polityId: store.player, armyId: army.id, fleetId: near.fleet.id }), "orderGiven").then((r) => {
            if (!r.ok) return;
            // navy-core answers with the men who went aboard in createdId.
            const up = typeof r.createdId === "number" && r.createdId > 0 ? r.createdId : pv!.up;
            const stay = Math.max(0, army.men - up);
            store.say(stay > 0 ? `Sobem ${fmtNum(up)} · ficam ${fmtNum(stay)}` : `Sobem ${fmtNum(up)}: a hoste inteira está a bordo`, "gold", 2800);
            navy.select(near.fleet.id);
          });
        }}
      >
        <span className={styles.embark}>
          <svg viewBox="-12 -12 24 24" width="17" height="17" aria-hidden>
            <path d="M-9 4 Q0 9 9 4 L7 8 L-7 8 Z M0 4 L0 -8 L6 1 L0 1 M-6 -3 L-3 0 L-6 3" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Embarcar
          {pv && pv.up > 0 && (
            <small className={styles.embarkSplit}>
              sobem {fmtNum(pv.up)} · ficam {fmtNum(pv.stay)}
            </small>
          )}
        </span>
      </button>
    </Tip>
  );
}
