"use client";

import { useEffect, useState } from "react";
import type { Bus } from "@/game/core/bus";
import styles from "./ReachChip.module.css";

/** The city "Alcance" ring (fleet layer draws window.__topkingsReach). It stays until closed here. */
export type CityReach = { lon: number; lat: number; km: number; name?: string };
type ReachWin = { __topkingsReach?: CityReach | null };
const listeners = new Set<() => void>();

export function setReach(r: CityReach | null): void {
  (window as unknown as ReachWin).__topkingsReach = r;
  listeners.forEach((f) => f());
}
function getReach(): CityReach | null {
  return (window as unknown as ReachWin).__topkingsReach ?? null;
}

/** HUD pill shown while the deposit reach ring is on the map: "✕ Fechar alcance" (or Esc). */
export function ReachChip({ bus }: { bus: Bus }) {
  const [reach, setR] = useState<CityReach | null>(null);
  useEffect(() => {
    const f = () => setR(getReach());
    listeners.add(f);
    f();
    return () => void listeners.delete(f);
  }, []);
  useEffect(() => {
    if (!reach) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('[role="dialog"]:not([data-nopause])')) return;
      setReach(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reach]);
  if (!reach) return null;
  const close = () => {
    setReach(null);
    bus.emit("sfx", { name: "close" });
  };
  return (
    <div className={styles.chip}>
      <span className={styles.ring} aria-hidden>◎</span>
      <span className={styles.label}>
        Alcance de {reach.km} km{reach.name ? ` · ${reach.name}` : ""}
      </span>
      <button type="button" className={styles.close} onClick={close} title="Fechar o anel de alcance (Esc)">
        ✕ Fechar
      </button>
    </div>
  );
}
