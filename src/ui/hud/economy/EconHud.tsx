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
import { shortcutsBlocked } from "../hudStore";
import { attachSimHud } from "../simHud";
import CityCard from "./CityCard";
import GoodIcon, { EconDefs } from "./GoodIcon";
import Ledger, { ProposeForm } from "./Ledger";
import EconWindows from "./Windows";
import { GOODS_UI, fmtMoney, fmtNum } from "./meta";
import { attachEcon, econSfx, useEcon, type EconStore } from "./econStore";
import styles from "./Economy.module.css";
import DiploCard from "../diplo/DiploCard";
import ResearchTree from "../research/ResearchTree";
import { ArmyActions } from "../crown/WarSheets";
import { attachM5 } from "../diplo/m5View";
import { attachShell } from "../shell/shellStore";

export default function EconHud({ bus, store: crown, sim }: { bus: Bus; store: CrownStore; sim?: SimClient }) {
  const store = useMemo(() => attachEcon(bus), [bus]);
  const m5 = useMemo(() => attachM5(bus), [bus]);
  useEcon(store);
  useEffect(() => store.attachCrown(crown), [store, crown]);
  const [counterTo, setCounterTo] = useState(0);
  // letters already answered here: the card closes on the click, even before the next snapshot
  // (time is paused while it is open, so a stale or expired letter could never close otherwise)
  const [answered, setAnswered] = useState<ReadonlySet<number>>(() => new Set());

  // M5 integration: the shell's Pesquisa button drives the research tree (and closing the tree clears it).
  useEffect(() => {
    const shell = attachShell(bus);
    const unregister = shell.registerWindow("research");
    let last = shell.window;
    const offShell = shell.subscribe(() => {
      if (shell.window === last) return;
      const was = last;
      last = shell.window;
      if (shell.window === "research") m5.openResearch(true);
      else if (was === "research") m5.openResearch(false);
    });
    const offM5 = m5.subscribe(() => {
      if (!m5.researchOpen && shell.window === "research") shell.close();
    });
    return () => {
      unregister();
      offShell();
      offM5();
    };
  }, [bus, m5]);

  // M5: a foreign realm picked on the map / chronicle / ranking opens its diplomacy card (the only
  // card for a foreign realm); our own realm, or nothing, closes it. Map taps are routed in mapClick.ts.
  useEffect(
    () =>
      bus.on("civSelect", ({ polityId }) => {
        if (!polityId || polityId === crown.player) m5.closeDiplomacy();
        else if (crown.player) m5.openDiplomacy(polityId);
      }),
    [bus, crown, m5],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (m5.escape() || store.escape())) {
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
      if (e.type === "tradeTreaty" && ours) {
        if (e.title.includes("assinado")) econSfx(bus, "treatySeal");
        else bus.emit("sfx", { name: "orderRejected" }); // refused or broken
      }
    });
    // Dev handle for screenshots and checks.
    (window as unknown as { __topkingsEcon?: EconStore }).__topkingsEcon = store;
    (window as unknown as { __topkingsM5?: typeof m5 }).__topkingsM5 = m5;
    return () => {
      window.removeEventListener("keydown", onKey, true);
      off();
    };
  }, [bus, store, m5]);

  const s = store.snap;
  const hud = attachSimHud(bus);
  if (!s || hud.onboarding) return <EconDefs />;
  const letters = s.treaties.filter((t) => t.awaitingPlayer && !answered.has(t.id));
  const answer = (id: number, accept: boolean, sfx: "treatySeal" | "close" | null): void => {
    setAnswered((prev) => new Set(prev).add(id));
    void store.order({ kind: "answerTreaty", polityId: s.polityId, treatyId: id, accept }, sfx);
  };
  return (
    <>
      <EconDefs />
      {/* M5: the Livro de Contas opens from the shell button row under the realm card (GDD §6c). */}
      <Ledger store={store} />
      <CityCard store={store} />
      <EconWindows store={store} />
      <DiploCard bus={bus} crown={crown} m5={m5} sim={sim} />
      <ResearchTree bus={bus} crown={crown} m5={m5} />
      <ArmyActions bus={bus} store={crown} />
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
        <section key={t.id} className={styles.letter} role="dialog" data-autopause aria-label="Carta de comércio">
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
            <button type="button" className={styles.goldBtn} onClick={() => answer(t.id, true, "treatySeal")}>
              Aceitar e selar
            </button>
            <button type="button" className={styles.inkBtn} onClick={() => answer(t.id, false, "close")}>
              Recusar
            </button>
            <button
              type="button"
              className={styles.linkBtn}
              onClick={() => {
                setCounterTo(t.fromId);
                answer(t.id, false, null);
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
