"use client";

/**
 * Decisions of the dynasty (docs/M2-SPEC.md §9.8, GDD §2 "Decisão da dinastia → Pausar (fixo)"):
 * a peace offer to answer (Aceitar / Recusar) and "Seguir o herdeiro?" when the realm splits (choose
 * the daughter realm, or stay). One sealed letter at a time, as a centre-right sheet (the Leis do
 * Tempo pause the clock: "decision" is a fixed Pausar). The battle card takes precedence.
 */
import { useEffect, useMemo, useRef } from "react";
import type { Bus } from "@/game/core/bus";
import { PEACE_TERMS_LABEL, type PeaceOffer } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import styles from "./Sheet.module.css";

export interface DecisionsProps {
  bus: Bus;
  store: CrownStore;
}

const TERMS_TEXT = {
  white: "Cada um volta ao que tinha antes da guerra.",
  cede: "As terras ocupadas passam a quem as ocupa.",
} as const;

export default function Decisions({ bus, store }: DecisionsProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const shownKey = useRef("");

  const offer: PeaceOffer | undefined = store.player ? store.data.peaceOffers.find((o) => o.to === store.player) : undefined;
  const heir = store.player ? store.heir : null;
  const key = offer ? `offer:${offer.id}` : heir ? `heir:${heir.eventId}` : "";
  const hidden = !key || !!store.battleOpen || hud.ended;

  // A new letter: the seal sound and a fixed pause (the laws may have paused already).
  useEffect(() => {
    if (hidden || key === shownKey.current) return;
    shownKey.current = key;
    bus.emit("sfx", { name: "open" });
    haptic([16, 40, 16]);
  }, [hidden, key, bus]);

  if (hidden) return null;

  if (offer) {
    const from = hud.polity(offer.from);
    const war = store.data.wars.find((w) => w.id === offer.warId);
    const answer = (accept: boolean) => {
      haptic(accept ? [12, 40, 24] : 10);
      void store.submit({ kind: "answerPeace", polityId: store.player, offerId: offer.id, accept }, accept ? "peace" : "close");
    };
    const daysLeft = Math.max(0, Math.round(offer.expiresDay - store.data.day));
    return (
      <aside className={styles.root} style={{ pointerEvents: "auto" }} aria-label="Oferta de paz" key={key}>
        <span className={styles.paper} aria-hidden />
        <span className={styles.ribbon}>Decisão da dinastia</span>
        <div className={styles.head}>
          {from && <Flag spec={from.flag} size={34} />}
          <div>
            <h3 className={styles.title}>{from?.shortName ?? "O inimigo"} propõe a paz</h3>
            <p className={styles.sub}>{war?.name ?? ""}</p>
          </div>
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
      <h3 className={styles.title}>Seguir o herdeiro?</h3>
      <p className={styles.terms}>
        O reino se partiu. O sangue da sua casa corre também em outro povo. Para onde vai a dinastia?
      </p>
      <div className={styles.column}>
        {h.options.map((o) => {
          const p = hud.polity(o.polityId);
          return (
            <button key={o.polityId} type="button" className={styles.choice} onClick={() => follow(o.polityId)}>
              {p && <Flag spec={p.flag} size={22} />}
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
