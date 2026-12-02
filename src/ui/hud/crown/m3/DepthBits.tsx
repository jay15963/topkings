"use client";

/**
 * Small M3 inserts for existing cards (ui-audio): the supply / attrition line on the army strip and
 * the Fé row in the realm card's economy list. Render nothing until the sim sends the fields.
 */
import { useMemo } from "react";
import type { Bus } from "@/game/core/bus";
import { attachM3, useM3 } from "./m3View";
import styles from "./DepthBits.module.css";

export function SupplyLine({ bus, armyId }: { bus: Bus; armyId: number }) {
  const m3 = useMemo(() => attachM3(bus), [bus]);
  useM3(m3);
  const s = m3.supplyOf(armyId);
  if (!s) return null;
  const pct = Math.round(Math.max(0, Math.min(1, s.supply)) * 100);
  const bad = s.supply < 0.35 || s.attrition > 0;
  return (
    <span
      className={styles.supply}
      data-bad={bad || undefined}
      title="Suprimento e atrito"
    >
      <span className={styles.sack} aria-hidden />
      Suprimento {pct}%
      {s.attrition > 0 ? ` · −${Math.round(s.attrition)}/mês` : ""}
      {s.season ? ` · ${s.season}` : ""}
    </span>
  );
}

export function FaithRow({ bus, cultureId }: { bus: Bus; cultureId: number }) {
  const m3 = useMemo(() => attachM3(bus), [bus]);
  useM3(m3);
  const f = m3.faithOf(cultureId);
  if (!f) return null;
  return (
    <div className={styles.faith}>
      <dt>
        <span className={styles.flame} aria-hidden />
        Fé
      </dt>
      <dd>
        {f.pantheon}{" "}
        <small>
          {Math.round(f.fervour * 100)}%{f.state === "cisma" ? " · Cisma" : ""}
        </small>
      </dd>
    </div>
  );
}
