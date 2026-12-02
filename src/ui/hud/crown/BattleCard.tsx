"use client";

/**
 * The battle card (docs/M2-SPEC.md §9.6, GDD §7 "Bolha de batalha"): a centre-right parchment sheet
 * that leaves the battle bubble visible on the left and never covers the Astrolábio. It opens on
 * `battleOpen` (auto on a player battle), folds open, and animates the three acts from BattleInfo.log:
 * two standards clashing over a painted vignette of the terrain (river ford, hills, forest…), strength
 * bars draining day by day with the held reserves hatched, morale flames. Act 2 opens the two
 * decisions — Comprometer reservas, Recuar. It ends with the battle's name stamped in gold and the
 * outcome. Prodígios (Tormenta/Tremor) arrive in M2a-3.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";
import { PRODIGY_LABEL, TERRAIN, type BattleInfo, type BattleSide, type FlagSpec } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic, prefersReducedMotion } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import { fmtK } from "./format";
import { battleSpot, cameraOf, frameAt, screenOfApprox } from "./frame";
import { ProdigyButtons } from "./WarSheets";
import styles from "./BattleCard.module.css";

export interface BattleCardProps {
  bus: Bus;
  store: CrownStore;
  time: TimeController;
}

/** An ended card folds itself away once the clock has run this many days past the battle's end. */
const ENDED_CARD_DAYS = 4;

const ACT_LABEL = ["", "Abertura", "Choque", "Desfecho"] as const;
const ACT_ROMAN = ["", "I", "II", "III"] as const;

const TERRAIN_WORD: Partial<Record<number, string>> = {
  [TERRAIN.plain]: "na planície",
  [TERRAIN.forest]: "na floresta",
  [TERRAIN.hills]: "nas colinas",
  [TERRAIN.marsh]: "no brejo",
  [TERRAIN.desert]: "no deserto",
  [TERRAIN.mountain]: "nas montanhas",
  [TERRAIN.tundra]: "na tundra",
  [TERRAIN.glacier]: "no gelo",
};

/** A painted miniature of the field: sky wash, ground by terrain, the river when the attacker crosses. */
function Vignette({ b, left, right, day }: { b: BattleInfo; left: FlagSpec | null; right: FlagSpec | null; day: number }) {
  const t = b.terrain;
  const ground = t === TERRAIN.desert ? "#e3c98d" : t === TERRAIN.marsh ? "#9fae7c" : t === TERRAIN.tundra || t === TERRAIN.glacier ? "#dfe4e2" : "#a9bf72";
  const ended = b.state === "ended";
  return (
    <div className={styles.vignette} data-ended={ended || undefined}>
      <svg viewBox="0 0 280 100" preserveAspectRatio="xMidYMid slice" className={styles.field} aria-hidden>
        <defs>
          <linearGradient id="bcSky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f6e6bf" />
            <stop offset="1" stopColor="#f1d79c" />
          </linearGradient>
          <linearGradient id="bcGround" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={ground} />
            <stop offset="1" stopColor="#6f8a46" stopOpacity={0.9} />
          </linearGradient>
        </defs>
        <rect width="280" height="100" fill="url(#bcSky)" />
        {(t === TERRAIN.hills || t === TERRAIN.mountain) && (
          <path d={t === TERRAIN.mountain ? "M0 62 L40 22 L70 50 L110 14 L150 56 L190 26 L230 52 L280 20 L280 100 L0 100 Z" : "M0 60 C40 40 70 44 110 56 C150 40 200 38 280 54 L280 100 L0 100 Z"} fill="#b7a274" opacity={0.75} />
        )}
        <path d="M0 64 C60 58 120 66 170 60 C220 55 250 62 280 58 L280 100 L0 100 Z" fill="url(#bcGround)" />
        {t === TERRAIN.forest &&
          [16, 34, 52, 226, 244, 262].map((x, i) => (
            <path key={x} d={`M${x} 66 L${x - 7} 66 L${x} ${48 - (i % 2) * 6} L${x + 7} 66 Z`} fill="#3f6b3a" opacity={0.8} />
          ))}
        {b.river && <path className={styles.river} d="M128 100 C134 86 124 76 140 64 C150 58 146 52 152 46" fill="none" stroke="#4e86c9" strokeWidth={7} strokeLinecap="round" opacity={0.85} />}
        {/* dust of the clash, pulsing every battle day */}
        <g key={day} className={styles.dust}>
          {[0, 1, 2, 3, 4].map((i) => (
            <circle key={i} cx={124 + i * 8} cy={64 - (i % 2) * 6} r={8 + (i % 3) * 3} fill="#e8d4a6" opacity={0.7} />
          ))}
        </g>
        <g key={`s${day}`} className={styles.sparks}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <path key={i} d={`M${136 + (i % 3) * 4} ${58 - i * 2} l${i % 2 ? 6 : -6} ${-5 - i}`} stroke="#f6d98a" strokeWidth={1.4} strokeLinecap="round" />
          ))}
        </g>
      </svg>
      <div className={styles.banner} data-side="left">
        <span className={styles.bannerPole} aria-hidden />
        {left && <Flag spec={left} size={34} />}
      </div>
      <div className={styles.banner} data-side="right">
        <span className={styles.bannerPole} aria-hidden />
        {right && <Flag spec={right} size={34} />}
      </div>
    </div>
  );
}

function SideRow({ s, name, mine, flip }: { s: BattleSide; name: string; mine: boolean; flip?: boolean }) {
  const total = Math.max(1, s.menStart);
  const fight = Math.min(1, s.men / total);
  const reserve = Math.min(1 - fight, s.reserves / total);
  const flames = Math.max(0, Math.min(5, Math.round(s.morale * 5)));
  return (
    <div className={styles.side} data-mine={mine || undefined} data-flip={flip || undefined}>
      <div className={styles.sideHead}>
        <span className={styles.sideName}>{name}</span>
        <span className={styles.sideMen}>
          {fmtK(s.men)}
          {s.reserves > 0 && <small> +{fmtK(s.reserves)} reserva</small>}
        </span>
      </div>
      <div className={styles.strength} aria-label={`Força ${Math.round((fight + reserve) * 100)}%`}>
        <span className={styles.fight} style={{ width: `${fight * 100}%` }} />
        <span className={styles.reserve} style={{ left: `${fight * 100}%`, width: `${reserve * 100}%` }} />
        <span className={styles.lost} style={{ left: `${(fight + reserve) * 100}%` }} />
      </div>
      <div className={styles.morale} aria-label={`Moral ${Math.round(s.morale * 100)}%`}>
        {Array.from({ length: 5 }, (_, i) => (
          <svg key={i} viewBox="-6 -6 12 12" width="13" height="13" data-on={i < flames || undefined} aria-hidden>
            <path d="M0 5.5 C-3.6 4.4 -3.8 0.6 -1.4 -1.6 C-1.2 0 0 0.6 0.4 -0.4 C0.6 -2.6 -0.4 -4 0.8 -5.6 C3.6 -3.6 4.4 1.6 0 5.5 Z" />
          </svg>
        ))}
        {s.committed && <span className={styles.tag}>reservas lançadas</span>}
        {s.retreating && <span className={styles.tag} data-bad>recuando</span>}
      </div>
    </div>
  );
}

export default function BattleCard({ bus, store, time }: BattleCardProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const [closing, setClosing] = useState(false);
  const [shown, setShown] = useState(0);
  const voicedEnd = useRef(new Set<number>());
  const prevDays = useRef(0);
  const rootRef = useRef<HTMLElement | null>(null);
  const camera = useMemo(() => cameraOf(bus), [bus]);

  const openId = store.battleOpen;
  const b = store.battle(shown || openId);

  // Open / close choreography (derived state during render; sounds and timers in effects).
  if (openId && openId !== shown) {
    setShown(openId);
    setClosing(false);
  } else if (!openId && shown && !closing) setClosing(true);
  else if (openId && openId === shown && closing) setClosing(false);

  useEffect(() => {
    if (!shown) return;
    const bi = store.battle(shown);
    const fresh = bi && bi.state === "fighting" && bi.act === 1;
    bus.emit("sfx", { name: fresh ? "battleStart" : "open" });
    haptic([20, 40, 20]);
    // GDD §2: a battle of yours pauses (the laws may have done it already).
    if (bi && bi.state === "fighting" && store.sideOf(bi) && !time.state.paused) time.pause("auto");
    prevDays.current = bi?.days ?? 0;
    // Keep the battle in the free map left of the card (not under the sheet, the Astrolábio or the
    // thumb zone): once the card has unfolded, fly the bubble there if it is not already close.
    if (!bi) return;
    const raf = requestAnimationFrame(() => {
      const cam = camera.cam;
      if (!cam) return;
      const spot = battleSpot(rootRef.current?.getBoundingClientRect() ?? null);
      const width = Math.min(1800, Math.max(500, cam.widthKm));
      const now = width === cam.widthKm ? screenOfApprox(cam, bi.lon, bi.lat) : null;
      if (now && Math.hypot(now.x - spot.x, now.y - spot.y) < 48) return;
      frameAt(bus, cam, bi.lon, bi.lat, spot, width);
    });
    return () => cancelAnimationFrame(raf);
  }, [shown, store, bus, time, camera]);

  useEffect(() => {
    if (!closing) return;
    bus.emit("sfx", { name: "close" });
    const t = window.setTimeout(
      () => {
        setShown(0);
        setClosing(false);
      },
      prefersReducedMotion() ? 0 : 320,
    );
    return () => window.clearTimeout(t);
  }, [closing, bus]);

  // The outcome: brass and bells, or the low choir.
  useEffect(() => {
    if (!b || b.state !== "ended" || voicedEnd.current.has(b.id)) return;
    voicedEnd.current.add(b.id);
    const side = store.sideOf(b);
    if (!side) return;
    window.setTimeout(() => bus.emit("sfx", { name: b.outcome === side ? "battleWon" : b.outcome === "draw" ? "battleRetreat" : "battleLost" }), 350);
  }, [b, store, bus]);

  // A new battle day: a dull clash under the card.
  useEffect(() => {
    if (!b) return;
    if (b.days > prevDays.current && b.state === "fighting") bus.emit("sfx", { name: "tick" });
    prevDays.current = b.days;
  }, [b, b?.days, bus]);

  // Never let an ended card linger while the clock runs (it would hide peace letters and moments):
  // once the battle is over and days keep passing, the card closes by itself. While paused it stays.
  const endedFor = b && b.state === "ended" && openId === b.id ? store.data.day - (b.startDay + b.days) : -1;
  useEffect(() => {
    if (endedFor >= ENDED_CARD_DAYS) store.closeBattle();
  }, [endedFor, store]);

  if (!shown || !b) return null;

  const mySide = store.sideOf(b);
  const leftIsAttacker = mySide !== "defender";
  const L = leftIsAttacker ? b.attacker : b.defender;
  const R = leftIsAttacker ? b.defender : b.attacker;
  const name = (s: BattleSide) => {
    const p = hud.polity(s.polityIds[0]);
    return p?.shortName ?? p?.name ?? "—";
  };
  const flag = (s: BattleSide) => hud.polity(s.polityIds[0])?.flag ?? null;
  const mine = mySide ? b[mySide] : null;
  const ended = b.state === "ended";
  const canDecide = !!mine && !ended && b.act === 2 && !mine.retreating;
  const won = ended && mySide && b.outcome === mySide;
  const lost = ended && mySide && b.outcome !== "draw" && b.outcome !== mySide && b.outcome !== "none";
  const outcome = !ended ? "" : !mySide ? (b.outcome === "attacker" ? `Vitória de ${name(b.attacker)}` : b.outcome === "defender" ? `Vitória de ${name(b.defender)}` : "Empate") : won ? "Vitória" : lost ? "Derrota" : "Empate";
  const pid = store.player;

  const commit = () => {
    haptic([12, 30, 12, 30, 20]);
    void store.submit({ kind: "commitReserves", polityId: pid, battleId: b.id }, "battleCommit");
  };
  const retreat = () => {
    haptic([30, 60, 20]);
    void store.submit({ kind: "retreat", polityId: pid, battleId: b.id }, "battleRetreat");
  };

  return (
    <aside ref={rootRef} className={styles.root} data-closing={closing || undefined} data-act={b.act} data-ended={ended || undefined} style={{ pointerEvents: "auto" }} aria-label={b.name}>
      <span className={styles.paper} aria-hidden />
      <header className={styles.head}>
        <span className={styles.acts} aria-label={`Ato ${ACT_ROMAN[b.act]}: ${ACT_LABEL[b.act]}`}>
          {[1, 2, 3].map((i) => (
            <span key={i} className={styles.act} data-on={i === b.act || undefined} data-past={i < b.act || undefined}>
              {ACT_ROMAN[i]}
            </span>
          ))}
          <em>{ACT_LABEL[b.act]}</em>
        </span>
        {!ended && mySide && time.maxSpeed < 5 && (
          <span className={styles.cap} title="Durante a batalha o tempo corre no máximo na velocidade 1">
            <svg viewBox="-12 -12 24 24" width="12" height="12" aria-hidden>
              <path d="M-7 -6 L1 0 L-7 6 Z" fill="currentColor" />
              <path d="M4 -6 L4 6" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" />
            </svg>
            vel. máx. 1
          </span>
        )}
        <button type="button" className={styles.close} aria-label="Fechar o cartão (Esc)" onClick={() => store.closeBattle()}>
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <h3 className={styles.name} key={ended ? "gold" : "ink"} data-gold={ended || undefined}>
        {b.name}
      </h3>
      <p className={styles.where}>
        {[TERRAIN_WORD[b.terrain], b.river ? "atravessando o rio" : "", `dia ${b.days} de ${6}`].filter(Boolean).join(" · ")}
      </p>
      <Vignette b={b} left={flag(L)} right={flag(R)} day={b.days} />
      <SideRow s={L} name={name(L)} mine={mySide !== null} />
      <SideRow s={R} name={name(R)} mine={false} flip />
      <div className={styles.days} aria-hidden>
        {Array.from({ length: 6 }, (_, i) => {
          const d = b.log[i];
          return <span key={i} className={styles.dayPip} data-on={!!d || undefined} data-act={i === 0 ? 1 : i < 3 ? 2 : 3} title={d ? `Dia ${i + 1}: −${fmtK(d.losses[0])} / −${fmtK(d.losses[1])}` : undefined} />;
        })}
      </div>
      {ended ? (
        <div className={styles.outcome} data-won={won || undefined} data-lost={lost || undefined}>
          <span className={styles.stamp}>{outcome}</span>
          <span className={styles.losses} aria-label={`Perdas: ${name(L)} ${fmtK(L.losses)}, ${name(R)} ${fmtK(R.losses)}`}>
            <span className={styles.lossesLabel}>Perdas</span>
            <span className={styles.loss} data-mine={mySide !== null || undefined}>
              {name(L)} <b>{fmtK(L.losses)}</b>
            </span>
            <span className={styles.loss}>
              {name(R)} <b>{fmtK(R.losses)}</b>
            </span>
          </span>
          <button type="button" className={styles.primary} onClick={() => store.closeBattle()}>
            Fechar
          </button>
        </div>
      ) : (
        <div className={styles.decisions}>
          {mine?.committed ? (
            <span className={styles.committed} role="status">
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                <path d="M-8 6 L0 -6 L8 6 M-4 6 L0 0 L4 6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
              </svg>
              Reservas lançadas
            </span>
          ) : (
          <button type="button" className={styles.primary} disabled={!canDecide || !mine || mine.committed || mine.reserves <= 0} onClick={commit}>
            <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
              <path d="M-8 6 L0 -6 L8 6 M-4 6 L0 0 L4 6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
            </svg>
            Comprometer reservas
          </button>
          )}
          <button type="button" className={styles.secondary} disabled={!canDecide} onClick={retreat}>
            <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
              <path d="M6 -6 L-2 0 L6 6 M-6 -6 L-6 6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
            </svg>
            Recuar
          </button>
          {!canDecide && mine && !mine.retreating && <span className={styles.wait}>{b.act === 1 ? "As decisões abrem no 2º dia" : "O desfecho se decide"}</span>}
          {mine && !mine.retreating && (
            <div className={styles.prodigyRow}>
              {mine.prodigy ? (
                <span className={styles.committed} role="status">
                  {PRODIGY_LABEL[mine.prodigy]} lançada
                </span>
              ) : (
                <ProdigyButtons bus={bus} store={store} battleId={b.id} kinds={["tormenta", "tremor"]} />
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
