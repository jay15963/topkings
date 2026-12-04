"use client";

import { useEffect, useState } from "react";
import type { Bus } from "@/game/core/bus";
import { getCityArea, onTerritoryOverlay, setCityArea, type CityAreaFocus } from "@/game/render/territory/store";
import styles from "./ReachChip.module.css";

/**
 * HUD pill shown while a city's "Ver área" is on the map (GDD §6f): the town's territory and its
 * 100 km safety circle (drawn by the territory layer). "✕ Fechar" or Esc closes it.
 */
export function ReachChip({ bus }: { bus: Bus }) {
  const [area, setA] = useState<CityAreaFocus | null>(null);
  useEffect(() => {
    const f = () => setA(getCityArea());
    f();
    return onTerritoryOverlay(f);
  }, []);
  useEffect(() => {
    if (!area) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('[role="dialog"]:not([data-nopause])')) return;
      setCityArea(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [area]);
  if (!area) return null;
  const close = () => {
    setCityArea(null);
    bus.emit("sfx", { name: "close" });
  };
  const n = area.nodes.length;
  return (
    <div className={styles.chip} role="status">
      <span className={styles.ring} aria-hidden>◎</span>
      <span className={styles.label}>
        Área de <b>{area.name}</b>
      </span>
      <span className={styles.legend} aria-hidden>
        <i className={styles.swTerr} /> território
        <i className={styles.swRing} /> {area.km} km
        {n > 0 && (
          <>
            <i className={styles.swNode} /> {n} {n === 1 ? "jazida" : "jazidas"}
          </>
        )}
      </span>
      <button type="button" className={styles.close} onClick={close} title="Fechar a área (Esc)">
        ✕ Fechar
      </button>
    </div>
  );
}
