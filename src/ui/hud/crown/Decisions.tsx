"use client";

/**
 * Decisions of the dynasty (docs/M2-SPEC.md §9.8, GDD §2 "Decisão da dinastia → Pausar (fixo)"):
 * a peace offer to answer (Aceitar / Recusar) and "Seguir o herdeiro?" when the realm splits (choose
 * the daughter realm, or stay). One sealed letter at a time, as a centre-right sheet (the Leis do
 * Tempo pause the clock: "decision" is a fixed Pausar). A battle card that is still FIGHTING takes
 * precedence; an ENDED card never holds a letter back — the letter folds it away and takes its place.
 */
import { useEffect, useMemo, useRef } from "react";
import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";
import { PEACE_TERMS_LABEL, type PeaceOffer } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import styles from "./Sheet.module.css";

export interface DecisionsProps {
  bus: Bus;
  store: CrownStore;
  time: TimeController;
}

const TERMS_TEXT = {
  white: "Cada um volta ao que tinha antes da guerra.",
  cede: "As terras ocupadas passam a quem as ocupa.",
} as const;

export default function Decisions({ bus, store, time }: DecisionsProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const shownKey = useRef("");

  const offer: PeaceOffer | undefined = store.player ? store.data.peaceOffers.find((o) => o.to === store.player) : undefined;
  const heir = store.player ? store.heir : null;
  const key = offer ? `offer:${offer.id}` : heir ? `heir:${heir.eventId}` : "";
  const openBattle = store.battleOpen ? store.battle(store.battleOpen) : undefined;
  const fighting = openBattle?.state === "fighting";
  const hidden = !key || fighting || hud.ended;

  // A pending letter outranks a battle card whose battle is over: close the card so the letter shows.
  const staleCard = !!key && !!store.battleOpen && !fighting && !hud.ended;
  useEffect(() => {
    if (staleCard) store.closeBattle();
  }, [staleCard, store]);

  // A new letter: the seal sound and a fixed pause. The worker halts exactly on the offer's day but
  // sends no "decision" notice for it, so without this the clock ran on at speed 3 and every letter
  // lapsed unanswered (GDD §2: "Decisão da dinastia → Pausar", fixed).
  useEffect(() => {
    if (hidden || key === shownKey.current) return;
    shownKey.current = key;
    if (!time.state.paused) time.pause("auto");
    bus.emit("sfx", { name: "open" });
    haptic([16, 40, 16]);
    // The letter's wax seal cracks open a beat after it unfolds (see .broken in Sheet.module.css).
    const t = window.setTimeout(() => bus.emit("sfx", { name: "seal" }), 650);
    return () => window.clearTimeout(t);
  }, [hidden, key, bus, time]);

  if (hidden) return null;

  if (offer) {
    const from = hud.polity(offer.from);
    const war = store.data.wars.find((w) => w.id === offer.warId);
    const answer = (accept: boolean) => {
      haptic(accept ? [12, 40, 24] : 10);
      // Accepting presses our seal; the peace's own bells come with the sim's "peace" event.
      void store.submit({ kind: "answerPeace", polityId: store.player, offerId: offer.id, accept }, accept ? "seal" : "close");
    };
    const daysLeft = Math.max(0, Math.round(offer.expiresDay - store.data.day));
    return (
      <aside className={styles.root} style={{ pointerEvents: "auto" }} aria-label="Oferta de paz" key={key}>
        <span className={styles.paper} aria-hidden />
        <span className={styles.ribbon}>Decisão da dinastia</span>
        <div className={styles.head}>
          {from && (
            <span className={styles.flagIn}>
              <Flag spec={from.flag} size={34} animated />
            </span>
          )}
          <div className={styles.headText}>
            <h3 className={styles.title}>{from?.shortName ?? "O inimigo"} propõe a paz</h3>
            <p className={styles.sub}>{war?.name ?? ""}</p>
          </div>
          <BrokenSeal />
        </div>
        <p className={styles.terms}>
          <strong>{PEACE_TERMS_LABEL[offer.terms]}.</strong> {TERMS_TEXT[offer.terms]}
        </p>
        {war && (
          <div className={styles.score} aria-label={`Placar da guerra ${Math.round(war.score)}`}>
            <span className={styles.scoreTrack}>
              <span className={styles.scoreMark} style={{ left: `${50 + (war.attackers.includes(store.player) ? war.score : -war.score) / 2}%` }} />
            </span>
            <span className={styles.scoreLabels}>
              <em>a favor deles</em>
              <em>a seu favor</em>
            </span>
          </div>
        )}
        <p className={styles.expire}>A oferta caduca em {daysLeft} dias.</p>
        <div className={styles.row}>
          <button type="button" className={styles.primary} onClick={() => answer(true)}>
            Aceitar
          </button>
          <button type="button" className={styles.secondary} onClick={() => answer(false)}>
            Recusar
          </button>
        </div>
      </aside>
    );
  }

  const h = heir!;
  const me = hud.polity(store.player);
  const follow = (to: number) => {
    haptic([12, 40, 24]);
    void store.submit({ kind: "followHeir", polityId: store.player, toPolityId: to }, "follow").then((r) => {
      if (r.ok) store.setHeir(null);
    });
  };
  return (
    <aside className={styles.root} style={{ pointerEvents: "auto" }} aria-label="Seguir o herdeiro?" key={key}>
      <span className={styles.paper} aria-hidden />
      <span className={styles.ribbon}>Decisão da dinastia</span>
      <div className={styles.head}>
        <svg viewBox="-20 -20 40 40" className={styles.tree} aria-hidden>
          <path className={styles.branch} d="M0 18 L0 2 M0 2 C-4 -4 -10 -6 -13 -12 M0 2 C4 -4 10 -6 13 -12 M0 6 C-6 4 -12 6 -16 2" fill="none" stroke="#5d4317" strokeWidth={2} strokeLinecap="round" />
          <circle className={styles.bud} cx={-13} cy={-13} r={3.2} fill="#d4a94a" stroke="#4d360f" strokeWidth={0.8} />
          <circle className={styles.bud} cx={13} cy={-13} r={3.2} fill="#d4a94a" stroke="#4d360f" strokeWidth={0.8} style={{ animationDelay: "1.05s" }} />
          <circle className={styles.bud} cx={-16} cy={2} r={2.6} fill="#b8321c" stroke="#4d360f" strokeWidth={0.8} style={{ animationDelay: "1.2s" }} />
        </svg>
        <h3 className={styles.title}>Seguir o herdeiro?</h3>
        <BrokenSeal />
      </div>
      <p className={styles.terms}>
        O reino se partiu. O sangue da sua casa corre também em outro povo. Para onde vai a dinastia?
      </p>
      <div className={styles.column}>
        {h.options.map((o) => {
          const p = hud.polity(o.polityId);
          return (
            <button key={o.polityId} type="button" className={styles.choice} onClick={() => follow(o.polityId)}>
              {p && <Flag spec={p.flag} size={22} animated />}
              <span>Seguir para {p?.name ?? o.name}</span>
            </button>
          );
        })}
        <button
          type="button"
          className={styles.secondary}
          onClick={() => {
            bus.emit("sfx", { name: "close" });
            store.setHeir(null);
          }}
        >
          Ficar em {me?.shortName ?? "casa"}
        </button>
      </div>
      <p className={styles.expire}>Sem resposta em {Math.max(0, Math.round(h.expiresDay - store.data.day))} dias, a casa fica.</p>
    </aside>
  );
}

/** The sender's red wax seal, cracked in two as the letter opens (the `seal` sound plays then). */
function BrokenSeal() {
  const rim = "M0 -13 C6 -13 11 -10 12.5 -4 C14 2 11 9 5 12 C0 14 -6 13 -10 9 C-14 4 -13 -4 -10 -8 C-7 -12 -4 -13 0 -13 Z";
  return (
    <span className={styles.broken} aria-hidden>
      <svg viewBox="-16 -16 32 32" width="34" height="34">
        <defs>
          <radialGradient id="dcWax" cx="0.38" cy="0.32" r="0.8">
            <stop offset="0" stopColor="#e2543a" />
            <stop offset="0.55" stopColor="#a8241a" />
            <stop offset="1" stopColor="#5e0d08" />
          </radialGradient>
          <clipPath id="dcL">
            <path d="M-16 -16 L1 -16 L-2 -4 L2 3 L-1 16 L-16 16 Z" />
          </clipPath>
          <clipPath id="dcR">
            <path d="M16 -16 L1 -16 L-2 -4 L2 3 L-1 16 L16 16 Z" />
          </clipPath>
        </defs>
        <g className={styles.halfL} clipPath="url(#dcL)">
          <path d={rim} fill="url(#dcWax)" />
          <circle r={8} fill="none" stroke="#5a120a" strokeWidth={0.9} opacity={0.6} />
        </g>
        <g className={styles.halfR} clipPath="url(#dcR)">
          <path d={rim} fill="url(#dcWax)" />
          <circle r={8} fill="none" stroke="#5a120a" strokeWidth={0.9} opacity={0.6} />
        </g>
      </svg>
    </span>
  );
}
