"use client";

/**
 * The player's peace envoys (docs/M2-SPEC.md §9.8, round-3 "Propor paz" flow):
 *
 * - While an offer of ours waits for the enemy's answer, a parchment chip under the TopBar shows a
 *   rider with a sealed letter, "Aguardando resposta · Ceder o ocupado · Lano" (tap = open that realm's
 *   card). The realm card's dock shows the same state in place of "Propor paz".
 * - When the offer leaves the snapshot with the war still on, the answer letter arrives: the sender's
 *   seal cracks (`open` → `seal`), "Lano recusa a paz", and a vermilion "Recusada" stamp thumps down
 *   (`stamp`). An accepted offer ends the war: the treaty sheet (CrownMoments) carries it, with the
 *   ribbon "Proposta aceita".
 *
 * Answers never pause the clock (they are news, not a decision). One letter at a time; it waits while
 * a battle is being fought on the card, a decision letter is open, or the Year-0 screen is up.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import { PEACE_TERMS_LABEL } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic, prefersReducedMotion } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import sheet from "./Sheet.module.css";
import styles from "./PeaceAnswer.module.css";

export interface PeaceAnswerProps {
  bus: Bus;
  store: CrownStore;
}

const STAY_MS = 12000;
const LEAVE_MS = 450;
const SEAL_AT = 650;
const STAMP_AT = 1250;

const REFUSED_TEXT = {
  white: "Não querem a paz como estava antes da guerra. A guerra continua.",
  cede: "Não cedem o que ocupamos. A guerra continua.",
} as const;

export default function PeaceAnswer({ bus, store }: PeaceAnswerProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const [leaving, setLeaving] = useState(false);

  const pid = store.player;
  // Accepted answers belong to the treaty sheet: drop them here.
  const head = store.answers[0];
  useEffect(() => {
    if (head && head.accepted) store.popAnswer();
  }, [head, store]);

  const openBattle = store.battleOpen ? store.battle(store.battleOpen) : undefined;
  const letterOpen = pid !== 0 && store.data.peaceOffers.some((o) => o.to === pid);
  const blocked = !pid || openBattle?.state === "fighting" || !!store.heir || letterOpen || hud.ended;
  const cur = !blocked && head && !head.accepted ? head : undefined;

  const close = useCallback(() => {
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(
      () => {
        setLeaving(false);
        store.popAnswer();
      },
      prefersReducedMotion() ? 0 : LEAVE_MS,
    );
  }, [leaving, store]);

  // The letter's beats: parchment, the seal cracking, the refusal stamp; then it leaves on its own.
  const curId = cur?.id ?? 0;
  useEffect(() => {
    if (!curId) return;
    // An ended battle card makes way for the letter.
    if (store.battleOpen) store.closeBattle();
    bus.emit("sfx", { name: "open" });
    haptic([14, 40, 14]);
    const ts = [
      window.setTimeout(() => bus.emit("sfx", { name: "seal" }), SEAL_AT),
      window.setTimeout(() => (bus.emit("sfx", { name: "stamp" }), haptic([30, 20, 40])), STAMP_AT),
      window.setTimeout(close, STAY_MS),
    ];
    return () => ts.forEach((t) => window.clearTimeout(t));
    // Keyed by the answer only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curId]);

  useEffect(() => {
    if (!curId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [curId, close]);

  const openRealm = (id: number) => {
    const p = hud.polity(id);
    if (!p) return;
    bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: 1400 });
    bus.emit("civSelect", { polityId: id });
  };

  if (cur) {
    const from = hud.polity(cur.from);
    return (
      <aside
        key={cur.id}
        className={`${sheet.root} ${styles.letter}`}
        data-leaving={leaving || undefined}
        style={{ pointerEvents: "auto" }}
        aria-label="Resposta à proposta de paz"
      >
        <span className={sheet.paper} aria-hidden />
        <span className={sheet.ribbon}>Resposta à sua proposta</span>
        <div className={sheet.head}>
          {from && (
            <span className={sheet.flagIn}>
              <Flag spec={from.flag} size={34} animated />
            </span>
          )}
          <div className={sheet.headText}>
            <h3 className={sheet.title}>{from?.shortName ?? "O inimigo"} recusa a paz</h3>
            <p className={sheet.sub}>{cur.warName}</p>
          </div>
          <Seal />
        </div>
        <p className={sheet.terms}>
          <strong>{PEACE_TERMS_LABEL[cur.terms]}.</strong> {REFUSED_TEXT[cur.terms]}
        </p>
        <span className={styles.stamp} aria-hidden>
          Recusada
        </span>
        <p className={styles.waited}>
          {cur.waited <= 1 ? "O mensageiro voltou no mesmo dia." : `O mensageiro voltou depois de ${cur.waited} dias.`}
        </p>
        <div className={sheet.row}>
          <button
            type="button"
            className={sheet.secondary}
            onClick={() => {
              bus.emit("sfx", { name: "close" });
              close();
            }}
          >
            Fechar
          </button>
          <button
            type="button"
            className={sheet.primary}
            onClick={() => {
              bus.emit("sfx", { name: "flyTo" });
              openRealm(cur.from);
              close();
            }}
          >
            Ver {from?.shortName ?? "o reino"}
          </button>
        </div>
        <span className={styles.timer} style={{ animationDuration: `${STAY_MS}ms` }} aria-hidden />
      </aside>
    );
  }

  // The waiting chip (hidden while that realm's card shows the same state in its dock).
  const waiting = pid ? store.data.peaceOffers.find((o) => o.from === pid && o.to !== store.civOpen) : undefined;
  if (!waiting || blocked || store.battleOpen) return null;
  const to = hud.polity(waiting.to);
  const days = Math.max(0, Math.floor(store.data.day - waiting.day));
  return (
    <button
      type="button"
      className={styles.chip}
      role="status"
      aria-live="polite"
      aria-label={`Aguardando resposta de ${to?.shortName ?? "o inimigo"}`}
      onClick={() => {
        bus.emit("sfx", { name: "tick" });
        openRealm(waiting.to);
      }}
    >
      <Envoy />
      <span className={styles.chipText}>
        <b>Aguardando resposta</b>
        <small>
          {PEACE_TERMS_LABEL[waiting.terms]} · {to?.shortName ?? "inimigo"} · {days === 0 ? "hoje" : days === 1 ? "há 1 dia" : `há ${days} dias`}
        </small>
      </span>
    </button>
  );
}

function Seal() {
  return (
    <span className={sheet.broken} aria-hidden>
      <svg viewBox="-16 -16 32 32" width="34" height="34">
        <defs>
          <radialGradient id="paWax" cx="0.38" cy="0.32" r="0.8">
            <stop offset="0" stopColor="#e2543a" />
            <stop offset="0.55" stopColor="#a8241a" />
            <stop offset="1" stopColor="#5e0d08" />
          </radialGradient>
          <clipPath id="paL">
            <path d="M-16 -16 L1 -16 L-2 -4 L2 3 L-1 16 L-16 16 Z" />
          </clipPath>
          <clipPath id="paR">
            <path d="M16 -16 L1 -16 L-2 -4 L2 3 L-1 16 L16 16 Z" />
          </clipPath>
        </defs>
        {(["paL", "paR"] as const).map((c) => (
          <g key={c} className={c === "paL" ? sheet.halfL : sheet.halfR} clipPath={`url(#${c})`}>
            <circle r={12.5} fill="url(#paWax)" />
            <circle r={8} fill="none" stroke="#5a120a" strokeWidth={0.9} opacity={0.6} />
          </g>
        ))}
      </svg>
    </span>
  );
}

/** A rider with a sealed letter, trotting on the spot (also the realm card dock's waiting state). */
export function Envoy() {
  return (
    <svg className={styles.envoy} viewBox="-20 -14 40 28" width="40" height="28" aria-hidden>
      <path className={styles.road} d="M-19 11 L19 11" />
      <g className={styles.rider}>
        <path d="M-11 4 C-9 -1 -3 -2 3 -1 L8 -5 L11 -4 L9 0 C9 3 6 5 3 5 L-8 5 Z" fill="#5d4317" />
        <path className={styles.legA} d="M-7 5 L-9 11 M5 5 L7 11" stroke="#5d4317" strokeWidth={1.6} strokeLinecap="round" />
        <path className={styles.legB} d="M-4 5 L-3 11 M2 5 L1 11" stroke="#5d4317" strokeWidth={1.6} strokeLinecap="round" />
        <path d="M-2 -2 L-1 -9 L2 -9 L2 -2 Z" fill="#1f3a8a" />
        <circle cx={0.5} cy={-11} r={2} fill="#5d4317" />
        <rect x={-6} y={-8} width={5} height={3.6} rx={0.5} fill="#fcf3dc" stroke="#8a6421" strokeWidth={0.5} />
        <circle cx={-3.5} cy={-6.2} r={1} fill="#a8241a" />
      </g>
    </svg>
  );
}
