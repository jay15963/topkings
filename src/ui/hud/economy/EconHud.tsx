"use client";

/**
 * M4 "O Mercado" HUD root (ui-econ). Mounted once by CrownHud: the ledger seal in the top bar (key L),
 * the Livro de Contas, the city card, AI treaty letters (Aceitar / Recusar) and the economy toasts.
 * Chronicle hooks: famineEcon → toast + famine sound; tradeTreaty sealed → treaty seal sound.
 */
import { useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { CrownStore } from "../crown/crownStore";
import { haptic, shortcutsBlocked } from "../hudStore";
import { attachSimHud } from "../simHud";
import CityCard from "./CityCard";
import GoodIcon, { EconDefs } from "./GoodIcon";
import Ledger, { ProposeForm } from "./Ledger";
import EconWindows from "./Windows";
import { GOODS_UI, fmtMoney, fmtNum } from "./meta";
import { attachEcon, econSfx, useEcon, type EconStore } from "./econStore";
import styles from "./Economy.module.css";

/** Map taps on our cities open the city card only at close zoom (same rule as the CivCard). */
const CITY_TAP_MAX_KM = 2500;

export default function EconHud({ bus, store: crown, sim }: { bus: Bus; store: CrownStore; sim?: SimClient }) {
  const store = useMemo(() => attachEcon(bus), [bus]);
  useEcon(store);
  useEffect(() => store.attachCrown(crown), [store, crown]);
  const [counterTo, setCounterTo] = useState(0);

  // Clicking one of our cities on the map opens its economic card (additive to the CivCard flow).
  useEffect(() => {
    let widthKm = 40000;
    const offs = [
      bus.on("camera", (c) => {
        widthKm = c.widthKm;
      }),
      bus.on("mapTap", ({ lon, lat, unitId }) => {
        if (!sim || !store.snap || unitId || crown.selected || crown.camp || crown.colonistFrom || widthKm > CITY_TAP_MAX_KM) return;
        void sim.query({ kind: "at", lon, lat }).then((r) => {
          if (r.kind !== "at") return;
          const sid = r.hit.settlementId;
          if (sid && store.cities.some((c) => c.settlementId === sid)) store.setCity(sid);
          else if (!sid && store.cityId && !store.open) store.setCity(0);
        });
      }),
    ];
    return () => offs.forEach((o) => o());
  }, [bus, sim, store, crown]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && store.escape()) {
        e.stopPropagation();
        return;
      }
      if (shortcutsBlocked(e)) return;
      if (e.key === "l" || e.key === "L") {
        if (!store.snap) return;
        store.setOpen(!store.open);
      }
    };
    window.addEventListener("keydown", onKey, true);
    const off = bus.on("chronicleEvent", (e) => {
      const ours = store.player > 0 && e.actors.includes(store.player);
      if (e.type === "famineEcon" && ours) store.famine(e.place.name);
      if (e.type === "tradeTreaty" && ours) econSfx(bus, "treatySeal");
    });
    // Dev handle for screenshots and checks.
    (window as unknown as { __topkingsEcon?: EconStore }).__topkingsEcon = store;
    return () => {
      window.removeEventListener("keydown", onKey, true);
      off();
    };
  }, [bus, store]);

  const s = store.snap;
  const hud = attachSimHud(bus);
  if (!s || hud.onboarding) return <EconDefs />;
  const net = s.budget?.net ?? 0;
  const letters = s.treaties.filter((t) => t.awaitingPlayer);
  return (
    <>
      <EconDefs />
      <button
        type="button"
        className={styles.ledgerBtn}
        aria-expanded={store.open}
        aria-label="Livro de Contas (L)"
        title="Livro de Contas do Reino (L)"
        onClick={() => {
          haptic(8);
          store.setOpen(!store.open);
        }}
      >
        <svg viewBox="0 0 32 32" width={26} height={26} aria-hidden>
          <path d="M6 6h9c1 0 1 1 1 1v19s0-1-1-1H6z" fill="#f4e6c2" stroke="#4d360f" strokeWidth={1.3} />
          <path d="M26 6h-9c-1 0-1 1-1 1v19s0-1 1-1h9z" fill="#efdcae" stroke="#4d360f" strokeWidth={1.3} />
          <path d="M8.5 10h5M8.5 13h5M8.5 16h4M18.5 10h5M18.5 13h3" stroke="#8a5a1c" strokeWidth={1.1} />
          <circle cx={22} cy={20} r={4} fill="#e0b23c" stroke="#6b4a1c" strokeWidth={1} />
          <path d="M22 18v4M20.8 19h2a.7.7 0 0 1 0 1.4h-1.6a.7.7 0 0 0 0 1.4h2" stroke="#6b4a1c" strokeWidth={0.7} fill="none" />
        </svg>
        <span className={styles.ledgerBtnText}>
          <b>{fmtMoney(s.treasury)}</b>
          <small className={net >= 0 ? styles.goodLight : styles.badLight}>{net >= 0 ? "+" : ""}{fmtMoney(net)}/mês</small>
        </span>
        {letters.length > 0 && <i className={styles.btnBadge}>{letters.length}</i>}
      </button>
      <Ledger store={store} />
      <CityCard store={store} />
      <EconWindows store={store} />
      {store.proposeOpen && (
        <div className={styles.proposeBackdrop} onPointerDown={(e) => e.target === e.currentTarget && store.setPropose(false)}>
          <section className={styles.proposeDialog} role="dialog" aria-label="Propor tratado comercial">
            <header className={styles.folioHead}>
              <div>
                <span className={styles.ledgerKicker}>Carta ao reino vizinho</span>
                <h2>Propor tratado comercial</h2>
                <span className={styles.muted}>Bem, quantidade por mês, preço e duração. A guerra rompe a rota.</span>
              </div>
            </header>
            <button type="button" className={styles.closeBtn} aria-label="Fechar (Esc)" onClick={() => store.setPropose(false)}>✕</button>
            <ProposeForm key={`${store.proposeGood}-${counterTo}`} store={store} s={s} initialTarget={counterTo || undefined} onDone={() => { setCounterTo(0); store.setPropose(false); }} />
          </section>
        </div>
      )}
      {letters.slice(0, 1).map((t) => (
        <section key={t.id} className={styles.letter} role="dialog" aria-label="Carta de comércio">
          <div className={styles.letterSeal} />
          <span className={styles.ledgerKicker}>Carta de comércio</span>
          <h3>{t.fromName} propõe</h3>
          <div className={styles.letterGood}>
            <GoodIcon good={t.terms.good} size={44} />
            <div>
              <b>{fmtNum(t.terms.qty, 1)} {GOODS_UI[t.terms.good].name.toLowerCase()} por mês</b>
              <span>
                {t.terms.direction === "send" ? "eles nos enviam" : "nós enviamos"} a {fmtNum(t.terms.price, 2)} moedas cada, por {t.terms.months} meses
              </span>
              <span className={styles.muted}>
                Valor: {fmtMoney(t.terms.qty * t.terms.price)}/mês · preço na nossa Feira {fmtNum(s.feiras[0]?.price[t.terms.good] ?? GOODS_UI[t.terms.good].basePrice, 2)}
              </span>
            </div>
          </div>
          <div className={styles.answerBtns}>
            <button type="button" className={styles.goldBtn} onClick={() => void store.order({ kind: "answerTreaty", polityId: s.polityId, treatyId: t.id, accept: true }, "treatySeal")}>
              Aceitar e selar
            </button>
            <button type="button" className={styles.inkBtn} onClick={() => void store.order({ kind: "answerTreaty", polityId: s.polityId, treatyId: t.id, accept: false }, "close")}>
              Recusar
            </button>
            <button
              type="button"
              className={styles.linkBtn}
              onClick={() => {
                setCounterTo(t.fromId);
                void store.order({ kind: "answerTreaty", polityId: s.polityId, treatyId: t.id, accept: false }, null);
                store.setPropose(true, t.terms.good);
              }}
            >
              Contraproposta…
            </button>
            <button type="button" className={styles.linkBtn} onClick={() => store.openWindow({ kind: "good", id: t.terms.good })}>Ficha do bem</button>
          </div>
        </section>
      ))}
      <div className={styles.toasts}>
        {store.toasts.map((t) => (
          <div key={t.id} className={styles.toast} data-tone={t.tone}>
            {t.text}
          </div>
        ))}
      </div>
    </>
  );
}
