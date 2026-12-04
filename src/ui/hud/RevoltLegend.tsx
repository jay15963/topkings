"use client";
/**
 * GDD §6f "Revolta" map mode key: a small card right above the "Mapa" pill (same frame as the Teia
 * legend), shown only while the Revolta mode is on and the mode fan is closed. The ramp is drawn with
 * the colours of the map wash (render/territory/shaders.ts revoltRamp) and the plate medallions with the
 * plate colours (render/armies/mapOverlay.tsx). Below, the player's towns by tier, and a button that
 * flies to the most restless one. Folds to its title on short screens.
 */
import { useMemo, useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import { attachCrown, useCrownView } from "./crown/crownStore";
import { attachRevolt, useRevolt } from "./revoltStore";
import { CITY_FLY_WIDTH_KM } from "./fly";
import teia from "./TeiaLegend.module.css";
import styles from "./RevoltLegend.module.css";

export interface RevoltLegendProps {
  bus: Bus;
  shown: boolean;
}

function Medal({ tier }: { tier: "warn" | "crit" | "risen" }): ReactElement {
  return (
    <span className={styles.medal} data-tier={tier} aria-hidden>
      <svg viewBox="0 0 16 16" width="10" height="10">
        {tier === "risen" ? (
          <path d="M4 2h1.6v12H4z M5.6 2.6 13 4.4 10.6 6.8 13 9.4 5.6 9.4z" fill="#ffb36a" />
        ) : (
          <path d="M6.6 8h2.8l-.6 6.4H7.2z M8 7.4C5.4 6.4 5.8 3.8 7.6 1.6c0 1.6 1.2 1.8 1.6.6 1.8 1.6 1.6 4.2-1.2 5.2z" fill={tier === "warn" ? "#4a2a04" : "#fff4dc"} />
        )}
      </svg>
    </span>
  );
}

export default function RevoltLegend({ bus, shown }: RevoltLegendProps): ReactElement {
  const store = useMemo(() => attachRevolt(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useRevolt(store);
  useCrownView(crown);
  const [folded, setFolded] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-height: 640px)").matches);
  const c = shown ? store.counts(crown.player) : null;
  const worst = c && c.worst ? store.get(c.worst) : null;
  const worstPos = c && c.worst ? store.pos.get(c.worst) : undefined;
  return (
    <section className={`${teia.legend} ${styles.legend}`} data-shown={shown || undefined} data-folded={folded || undefined} aria-label="Legenda da Revolta" aria-hidden={!shown}>
      <button
        type="button"
        className={teia.head}
        tabIndex={shown ? 0 : -1}
        aria-expanded={!folded}
        onClick={() => {
          bus.emit("sfx", { name: folded ? "open" : "close" });
          setFolded((f) => !f);
        }}
      >
        <span className={teia.title}>Revolta</span>
        <svg className={teia.chev} viewBox="-6 -6 12 12" width="10" height="10" aria-hidden>
          <path d="M-4 -2 L0 2 L4 -2" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className={teia.body}>
        <div className={styles.ramp} aria-hidden>
          <i className={styles.tick} style={{ left: "55%" }} />
          <i className={styles.tick} style={{ left: "75%" }} />
        </div>
        <div className={styles.scale} aria-hidden>
          <span>0%</span>
          <span style={{ left: "55%" }}>55</span>
          <span style={{ left: "75%" }}>75</span>
          <span style={{ left: "100%" }}>100%</span>
        </div>
        <ul className={`${teia.list} ${styles.list}`}>
          <li>
            <span className={styles.swatch} data-k="calm" /> Tranquila: quanto mais verde, mais calma
          </li>
          <li>
            <Medal tier="warn" /> Risco de levante (55% ou mais)
          </li>
          <li>
            <Medal tier="crit" /> Levante iminente (75% ou mais): 5 anos assim e a cidade se levanta
          </li>
          <li>
            <Medal tier="risen" /> Levantada: Guerra de Independência
          </li>
        </ul>
        {c && c.towns > 0 && (
          <p className={styles.mine}>
            Suas cidades:{" "}
            {c.risk + c.imminent + c.risen === 0 ? (
              <b className={styles.ok}>todas tranquilas</b>
            ) : (
              <>
                {c.risk > 0 && <b className={styles.warn}>{c.risk} em risco</b>}
                {c.risk > 0 && (c.imminent > 0 || c.risen > 0) && " · "}
                {c.imminent > 0 && <b className={styles.crit}>{c.imminent} {c.imminent > 1 ? "iminentes" : "iminente"}</b>}
                {c.imminent > 0 && c.risen > 0 && " · "}
                {c.risen > 0 && <b className={styles.crit}>{c.risen} {c.risen > 1 ? "levantadas" : "levantada"}</b>}
              </>
            )}
          </p>
        )}
        {worst && worstPos && worst.revolt >= 30 && (
          <button
            type="button"
            className={styles.worst}
            tabIndex={shown ? 0 : -1}
            onClick={() => {
              bus.emit("sfx", { name: "open" });
              bus.emit("flyTo", { lon: worstPos[0], lat: worstPos[1], widthKm: CITY_FLY_WIDTH_KM * 8 });
            }}
          >
            Ver a mais inquieta: {store.names.get(c!.worst) ?? "cidade"} ({worst.revolt}%)
          </button>
        )}
        <p className={`${teia.note} ${styles.note}`}>Acalmam: guarnição parada na cidade, Orçamento da Corte, Casa do Governador, Rota da Coroa até a capital e alívio de imposto. Abra a cidade para ver cada motivo.</p>
      </div>
    </section>
  );
}
