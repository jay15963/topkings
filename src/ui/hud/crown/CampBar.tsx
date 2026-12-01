"use client";

/**
 * The band's camp in the thumb zone (GDD §2 layout "Mover | Acampar | OK"; docs/M2-SPEC.md §1.1
 * item 1, Decision 4 "Bandos não guerreiam"): a band dynasty has no hosts yet, so its camp is what it
 * orders. A round tent button selects the camp; the strip shows the band and its people; Mover →
 * tap a destination (marked, with an estimated walk) → tap again or OK sends `moveCamp`; Acampar
 * stops it where it stands. Same parchment strip and lapis bar as the army's (ArmyBar.module.css).
 */
import { useMemo } from "react";
import type { Bus } from "@/game/core/bus";
import { marchKmPerDay, type PolityInfo } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic, useLeftHanded } from "../hudStore";
import { attachSimHud, fmtPeople, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import { gcKm } from "./fake";
import { etaText } from "./format";
import styles from "./ArmyBar.module.css";

export interface CampBarProps {
  bus: Bus;
  store: CrownStore;
  polity: PolityInfo;
}

/** Bands walk a little slower than hosts (whole families, herds). */
const CAMP_SPEED_FACTOR = 0.8;

export default function CampBar({ bus, store, polity }: CampBarProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const left = useLeftHanded();
  const pid = store.player;

  if (!store.camp) {
    return (
      <button
        type="button"
        className={styles.hosts}
        data-left={left || undefined}
        style={{ pointerEvents: "auto" }}
        aria-label={`Acampamento de ${polity.name} (E)`}
        onClick={() => {
          store.selectCamp(polity.capitalId);
          bus.emit("flyTo", { lon: polity.capitalLon, lat: polity.capitalLat, widthKm: 1400 });
          haptic(8);
        }}
      >
        <svg viewBox="-12 -12 24 24" width="26" height="26" aria-hidden>
          <path d="M-9 8 L0 -8 L9 8 Z" fill="#c9a46a" stroke="#f6d98a" strokeWidth={1.2} strokeLinejoin="round" />
          <path d="M0 -8 L0 8 M-3 8 L0 2 L3 8" stroke="#4d360f" strokeWidth={1.1} fill="none" />
          <path className={styles.pennant} d="M0 -8 L0 -11 L5 -10 L0 -9" fill="#c2381f" stroke="#f6d98a" strokeWidth={0.6} />
        </svg>
      </button>
    );
  }

  const t = store.campTarget;
  const km = t ? gcKm(polity.capitalLon, polity.capitalLat, t.lon, t.lat) : 0;
  const days = t ? Math.max(1, Math.round(km / (marchKmPerDay(hud.yearAS) * CAMP_SPEED_FACTOR))) : 0;
  const eta = t ? etaText(days, store.data.day + days, t.lat).split(" · ") : [];

  const stay = () => {
    haptic([8, 20, 8]);
    store.setCampTarget(null);
    store.setMoveMode(false);
    void store.submit({ kind: "moveCamp", polityId: pid, settlementId: store.camp, toLon: polity.capitalLon, toLat: polity.capitalLat }).then((r) => {
      if (r.ok) store.say("O bando arma as tendas aqui.", "gold", 2400);
    });
  };

  return (
    <div className={styles.root} data-left={left || undefined}>
      <div className={styles.strip} style={{ pointerEvents: "auto" }}>
        <span className={styles.paper} aria-hidden />
        <button type="button" className={styles.standard} aria-label={`Ir até ${polity.name}`} onClick={() => bus.emit("flyTo", { lon: polity.capitalLon, lat: polity.capitalLat, widthKm: 900 })}>
          <Flag spec={polity.flag} size={30} />
        </button>
        <div className={styles.who}>
          <span className={styles.name}>Acampamento de {polity.shortName}</span>
          <span className={styles.state}>
            {fmtPeople(polity.pop)} pessoas · {store.moveMode || t ? "escolhendo o caminho" : "um bando ainda não ergue hostes"}
          </span>
        </div>
        <button type="button" className={styles.iconBtn} aria-label="Soltar o acampamento (Esc)" onClick={() => store.deselect()}>
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className={styles.bar} style={{ pointerEvents: "auto" }} role="toolbar" aria-label="Ordens do bando">
        <button
          type="button"
          className={styles.order}
          aria-pressed={store.moveMode}
          data-on={store.moveMode || undefined}
          onClick={() => {
            bus.emit("sfx", { name: "tick" });
            store.setMoveMode(!store.moveMode);
            if (!store.moveMode) store.setCampTarget(null);
            else store.say("Toque no destino", "gold", 2600);
          }}
        >
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <path d="M-9 7 C-5 -1 1 5 5 -3" fill="none" stroke="currentColor" strokeWidth={1.7} strokeDasharray="2.6 2" strokeLinecap="round" />
            <path d="M2 -7 L8 -6 L6 0" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Mover
        </button>
        <button type="button" className={styles.order} onClick={stay}>
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <path d="M-9 8 L0 -8 L9 8 Z M0 -8 L0 8 M-3 8 L0 2 L3 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
          </svg>
          Acampar
        </button>
        <button type="button" className={styles.ok} disabled={!t} data-ready={t ? true : undefined} onClick={() => void store.confirmCamp()}>
          OK
        </button>
      </div>

      {t && (
        <div className={styles.eta} key={`${t.lon.toFixed(3)},${t.lat.toFixed(3)}`} aria-live="polite">
          <span className={styles.paperSmall} aria-hidden />
          <span className={styles.etaDays}>≈ {eta[0]}</span>
          <span className={styles.etaWhen}>{eta[1]}</span>
          <span className={styles.etaKm}>{Math.round(km)} km</span>
          <span className={styles.etaHint}>Toque de novo ou OK</span>
        </div>
      )}
      {store.note && (
        <p className={styles.note} key={store.note.id} data-tone={store.note.tone} data-left={left || undefined} role="status">
          {store.note.text}
        </p>
      )}
    </div>
  );
}
