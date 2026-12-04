"use client";

/**
 * M2a-2/3 crown sheets (docs/M2-SPEC.md §9.5, §9.7, §9.4 colonists, §8 Prodígios), owned by ui-audio:
 *
 * - `WarsButton` + `WarsPanel`: the "Guerras" seal (top-right, beside the menu) while the realm is at
 *   war; the centre-right sheet lists each war with its score bar (ink vs gold), weariness of both
 *   camps, land held, battles and "Propor paz" (white / cede).
 * - `SiegeCard`: the stone crown cracking with the walls, the garrison, bread loaves for the food,
 *   "Assaltar", "Levantar cerco" and the Prodígio "Tremor" (two taps: aim, then loose).
 * - `ColonistBar`: "Enviar colonos" flow — the realm card arms it, a tap on the map plants the stake,
 *   OK sends the cart; "Nova aldeia" arrives as a gold ink note with the colony sound.
 * - `ProdigyButtons`: Tormenta / Tremor with their Lume cost, cooldown and the reason when disabled;
 *   used by the battle card and the siege card.
 */
import { useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import {
  COLONIST_MEN,
  ORDER_COST,
  PEACE_TERMS_LABEL,
  PRODIGY_LABEL,
  type BattleId,
  type PeaceTerms,
  type ProdigyKind,
  type SiegeInfo,
  type ArmyInfo,
  type WarInfo,
} from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import { fmtK } from "./format";
import ColonyPreview from "./ColonyPreview";
import { ATTRITION_REASON_TEXT, ATTRITION_TIER_TEXT, UNIT_DEFS } from "@/game/sim/war/units";
import sheet from "./Sheet.module.css";
import styles from "./WarSheets.module.css";

interface Props {
  bus: Bus;
  store: CrownStore;
}

const LUME_COST: Record<ProdigyKind, number> = { tormenta: ORDER_COST.tormentaLume, tremor: ORDER_COST.tremorLume };

// ------------------------------------------------------------------------------- Prodígios

/** Why a Prodígio cannot be worked now ("" = it can). */
export function prodigyBlock(store: CrownStore, kind: ProdigyKind): string {
  const r = store.data.realm;
  if (!r) return "Sem reino";
  const wait = Math.ceil((r.prodigyReadyDay ?? 0) - store.data.day);
  if (wait > 0) return `O Lume repousa: ${wait} dias`;
  if (r.lume < LUME_COST[kind]) return `Lume insuficiente (${Math.floor(r.lume)}/${LUME_COST[kind]})`;
  return "";
}

export function ProdigyGlyph({ kind }: { kind: ProdigyKind }) {
  if (kind === "tormenta")
    return (
      <>
        <path d="M-8 -1 C-10 -6 -4 -10 0 -7 C2 -11 9 -9 8 -3 C11 -2 10 3 6 3 L-6 3 C-10 3 -11 0 -8 -1 Z" fill="currentColor" opacity={0.35} stroke="currentColor" strokeWidth={1.3} />
        <path d="M1 3 L-2 8 L1 8 L-1 12" fill="none" stroke="#f6d98a" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      </>
    );
  return <path d="M-10 4 L-5 1 L-2 5 L2 -2 L5 2 L10 -3 M-3 -9 L-1 -5 L-4 -2 M4 -9 L3 -6 M-7 9 L7 9" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />;
}

/** Tormenta / Tremor: first tap aims (the button glows), the second looses it. */
export function ProdigyButtons({ bus, store, battleId, siegeId, kinds }: Props & { battleId?: BattleId; siegeId?: number; kinds: ProdigyKind[] }) {
  useCrownView(store);
  const aim = store.prodigyAim;
  const fire = (kind: ProdigyKind) => {
    const why = prodigyBlock(store, kind);
    if (why) {
      bus.emit("sfx", { name: "orderRejected" });
      store.say(why, "vermilion");
      return;
    }
    const armed = aim && aim.prodigy === kind && aim.battleId === battleId && aim.siegeId === siegeId;
    if (!armed) {
      store.setProdigyAim({ prodigy: kind, battleId, siegeId });
      bus.emit("sfx", { name: "tick" });
      haptic(10);
      store.say(kind === "tormenta" ? "Tormenta sobre o inimigo: toque de novo para lançar" : "Tremor sob as muralhas: toque de novo para lançar", "gold", 2800);
      return;
    }
    store.setProdigyAim(null);
    haptic([20, 40, 20, 40, 30]);
    void store.submit({ kind: "prodigy", polityId: store.player, prodigy: kind, battleId, siegeId }, kind).then((r) => {
      if (r.ok) {
        store.say(kind === "tormenta" ? "O céu escurece sobre o inimigo." : "A terra treme sob as muralhas.", "gold", 3200);
      }
    });
  };
  return (
    <div className={styles.prodigies} role="group" aria-label="Prodígios">
      {kinds.map((k) => {
        const why = prodigyBlock(store, k);
        const armed = aim && aim.prodigy === k && aim.battleId === battleId && aim.siegeId === siegeId;
        return (
          <button
            key={k}
            type="button"
            className={styles.prodigy}
            data-kind={k}
            data-armed={armed || undefined}
            aria-disabled={why ? true : undefined}
            title={why || `${PRODIGY_LABEL[k]} · ${LUME_COST[k]} de Lume`}
            onClick={() => fire(k)}
          >
            <svg viewBox="-12 -12 24 24" width="20" height="20" aria-hidden>
              <ProdigyGlyph kind={k} />
            </svg>
            <span className={styles.prodigyText}>
              <b>{armed ? "Lançar!" : PRODIGY_LABEL[k]}</b>
              <small>{why || `${LUME_COST[k]} de Lume`}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------- Guerras

function playerWars(store: CrownStore): WarInfo[] {
  const p = store.player;
  return store.data.wars.filter((w) => w.attackers.includes(p) || w.defenders.includes(p));
}

export function WarsButton({ bus, store }: Props) {
  useCrownData(store);
  useCrownView(store);
  const wars = store.player ? playerWars(store) : [];
  if (!wars.length) return null;
  return (
    <button
      type="button"
      className={styles.warsBtn}
      aria-expanded={store.warsOpen}
      aria-label={`Guerras (${wars.length})`}
      onClick={() => {
        bus.emit("sfx", { name: store.warsOpen ? "close" : "open" });
        if (!store.warsOpen) bus.emit("civSelect", { polityId: 0 });
        store.setWarsOpen(!store.warsOpen);
      }}
    >
      <svg viewBox="-12 -12 24 24" width="26" height="26" aria-hidden>
        <path d="M-8 8 L6 -6 M3 -8 L8 -3 M-8 -8 L6 6 M3 8 L8 3" fill="none" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
      </svg>
      <span className={styles.warsCount}>{wars.length}</span>
      <span className={styles.warsLabel}>Guerras</span>
    </button>
  );
}

export function WarsPanel({ bus, store }: Props) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const [peaceFor, setPeaceFor] = useState(0);
  const pid = store.player;
  const wars = pid ? playerWars(store) : [];

  useEffect(() => {
    if (store.warsOpen && (!pid || wars.length === 0)) store.setWarsOpen(false);
  });
  useEffect(() => {
    const off = bus.on("civSelect", ({ polityId }) => {
      if (polityId) store.setWarsOpen(false);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && store.warsOpen) store.setWarsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
    };
  }, [bus, store]);

  if (!store.warsOpen || !wars.length || store.battleOpen) return null;

  const offer = (w: WarInfo, terms: PeaceTerms) => {
    setPeaceFor(0);
    haptic([10, 30, 16]);
    const foe = w.attackers.includes(pid) ? w.defenders[0] : w.attackers[0];
    void store.submit({ kind: "offerPeace", polityId: pid, warId: w.id, terms }, "seal").then((r) => {
      if (r.ok) store.notePeaceSent(w.id, foe, terms);
    });
  };

  return (
    <section className={`${sheet.root} ${styles.wars}`} aria-label="Guerras">
      <span className={sheet.paper} aria-hidden />
      <span className={sheet.ribbon}>Guerras</span>
      <button type="button" className={styles.close} aria-label="Fechar" onClick={() => store.setWarsOpen(false)}>
        <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
          <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </button>
      {wars.map((w, i) => {
        const att = w.attackers.includes(pid);
        const foeId = att ? w.defenders[0] : w.attackers[0];
        const foe = hud.polity(foeId);
        // Score from our side: −100..100 → 0..1 along the ink→gold track.
        const ours = att ? w.score : -w.score;
        const t = (ours + 100) / 200;
        const wMine = w.weariness[att ? 0 : 1];
        const wFoe = w.weariness[att ? 1 : 0];
        const heldByUs = w.occupiedPop[att ? 0 : 1];
        const heldByThem = w.occupiedPop[att ? 1 : 0];
        const pending = store.data.peaceOffers.find((o) => o.warId === w.id && o.from === pid);
        const days = Math.max(0, Math.floor(store.data.day - w.startDay));
        return (
          <article key={w.id} className={styles.war} style={{ animationDelay: `${0.12 + i * 0.08}s` }}>
            <header className={styles.warHead}>
              <button
                type="button"
                className={styles.foeFlag}
                aria-label={foe ? `Abrir ${foe.name}` : "Inimigo"}
                onClick={() => foe && bus.emit("civSelect", { polityId: foe.id })}
              >
                {foe ? <Flag spec={foe.flag} size={26} /> : null}
              </button>
              <span className={styles.warTitle}>
                <b>{w.name}</b>
                <small>
                  {att ? "Atacamos" : "Defendemos"} · há {days >= 365 ? `${Math.floor(days / 365)} a ${Math.floor((days % 365) / 30)} m` : `${days} dias`}
                  {w.mode === "abstract" ? " · distante" : ""}
                </small>
              </span>
            </header>
            <div className={sheet.score}>
              <div className={sheet.scoreTrack}>
                <span className={sheet.scoreMark} style={{ left: `${Math.round(t * 100)}%` }} />
              </div>
              <div className={sheet.scoreLabels}>
                <span>{foe?.shortName ?? "eles"}</span>
                <span className={styles.scoreNum} data-good={ours > 5 || undefined} data-bad={ours < -5 || undefined}>
                  {ours > 0 ? "+" : ""}
                  {Math.round(ours)}
                </span>
                <span>nós</span>
              </div>
            </div>
            <dl className={styles.facts}>
              <div>
                <dt>Cansaço</dt>
                <dd>
                  <span className={styles.wear} style={{ ["--w" as string]: wMine }} aria-label={`nosso ${Math.round(wMine * 100)}%`} />
                  <small>{Math.round(wMine * 100)}% · eles {Math.round(wFoe * 100)}%</small>
                </dd>
              </div>
              <div>
                <dt>Ocupação</dt>
                <dd>
                  {heldByUs <= 0 && heldByThem <= 0 ? (
                    <small>nenhuma terra tomada</small>
                  ) : (
                    <>
                      {heldByUs > 0 ? `tomamos ${fmtK(heldByUs)}` : "nada tomado"}
                      <small> · {heldByThem > 0 ? `perdemos ${fmtK(heldByThem)}` : "nada perdido"}</small>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>Batalhas</dt>
                <dd>{store.battlesIn(w.id, w.battles)}</dd>
              </div>
            </dl>
            {pending ? (
              <p className={styles.pending}>
                Enviada: {PEACE_TERMS_LABEL[pending.terms]} · aguardando resposta
              </p>
            ) : peaceFor === w.id ? (
              <div className={sheet.row}>
                {(["white", "cede"] as PeaceTerms[]).map((t2) => (
                  <button key={t2} type="button" className={t2 === "cede" ? sheet.primary : sheet.secondary} onClick={() => offer(w, t2)}>
                    {PEACE_TERMS_LABEL[t2]}
                  </button>
                ))}
              </div>
            ) : (
              <button
                type="button"
                className={sheet.secondary}
                onClick={() => {
                  bus.emit("sfx", { name: "tick" });
                  setPeaceFor(w.id);
                }}
              >
                Propor paz
              </button>
            )}
          </article>
        );
      })}
    </section>
  );
}

// ------------------------------------------------------------------------------- Cerco

function siegeOfPlayer(store: CrownStore): SiegeInfo | undefined {
  const pid = store.player;
  if (!pid) return undefined;
  const live = (s: SiegeInfo) => s.state === "investing" || s.state === "starving" || s.state === "breached";
  if (store.siegeOpen) return store.data.sieges.find((s) => s.id === store.siegeOpen);
  return store.data.sieges.find((s) => live(s) && (s.besiegerPolity === pid || s.defenderPolity === pid) && !store.siegeDismissed.has(s.id));
}

/** The stone crown of the walls: towers fall away and cracks spread as wallHp drops. */
function StoneCrown({ hp }: { hp: number }) {
  const towers = [-30, -15, 0, 15, 30];
  const broken = Math.round((1 - hp) * towers.length);
  return (
    <svg viewBox="-44 -30 88 46" className={styles.crown} aria-hidden>
      <defs>
        <linearGradient id="ws-stone" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#d9c7a0" />
          <stop offset="1" stopColor="#8f7a55" />
        </linearGradient>
      </defs>
      <path d="M-40 14 L40 14 L36 -2 L-36 -2 Z" fill="url(#ws-stone)" stroke="#4d360f" strokeWidth={1.2} />
      {towers.map((x, i) => {
        const down = (i * 3 + 1) % towers.length < broken;
        return (
          <g key={x} className={down ? styles.towerDown : styles.tower} style={{ animationDelay: `${i * 0.07}s` }}>
            <path d={`M${x - 5} -2 L${x - 5} -18 L${x - 3} -18 L${x - 3} -21 L${x - 1} -21 L${x - 1} -18 L${x + 1} -18 L${x + 1} -21 L${x + 3} -21 L${x + 3} -18 L${x + 5} -18 L${x + 5} -2 Z`} fill="url(#ws-stone)" stroke="#4d360f" strokeWidth={1} />
          </g>
        );
      })}
      {hp < 0.85 && <path className={styles.crack} d="M-12 -2 L-9 4 L-13 8 L-10 14" fill="none" stroke="#2b1d0a" strokeWidth={1.2} />}
      {hp < 0.55 && <path className={styles.crack} d="M10 -2 L14 3 L11 7 L15 14 M14 3 L19 5" fill="none" stroke="#2b1d0a" strokeWidth={1.2} />}
      {hp < 0.25 && <path className={styles.crack} d="M-28 -2 L-24 5 L-29 9 L-26 14 M0 -2 L-2 6 L3 14" fill="none" stroke="#2b1d0a" strokeWidth={1.3} />}
    </svg>
  );
}

export function SiegeCard({ bus, store }: Props) {
  useCrownData(store);
  useCrownView(store);
  const [armedFor, setArmedFor] = useState(0);
  const s = siegeOfPlayer(store);
  const blocked = !!store.battleOpen || !!store.civOpen || store.warsOpen || !!store.heir;
  const sid = s?.id ?? 0;
  useEffect(() => {
    if (sid) bus.emit("sfx", { name: "open" });
  }, [bus, sid]);
  const armedAssault = armedFor !== 0 && armedFor === sid;
  if (!s || blocked) return null;
  const pid = store.player;
  const ours = s.besiegerPolity === pid;
  const hp = s.wallHpMax > 0 ? Math.max(0, s.wallHp / s.wallHpMax) : 0;
  const gar = s.garrisonMax > 0 ? Math.max(0, s.garrison / s.garrisonMax) : 0;
  const loaves = Math.min(8, Math.ceil(Math.max(0, s.foodDays) / 15));
  const ended = s.state === "fallen" || s.state === "lifted";
  const close = () => {
    bus.emit("sfx", { name: "close" });
    store.setSiegeOpen(0);
  };
  const assault = () => {
    if (!armedAssault) {
      setArmedFor(s.id);
      bus.emit("sfx", { name: "tick" });
      haptic(10);
      return;
    }
    setArmedFor(0);
    haptic([20, 40, 30]);
    void store.submit({ kind: "assault", polityId: pid, siegeId: s.id }, "battleCommit");
  };
  const lift = () => {
    haptic(10);
    void store.submit({ kind: "liftSiege", polityId: pid, siegeId: s.id }, "battleRetreat").then((r) => {
      if (r.ok) store.setSiegeOpen(0);
    });
  };
  const stateText =
    s.state === "starving" ? "A fome entra pelas portas" : s.state === "breached" ? "As muralhas cederam" : s.state === "fallen" ? "A cidade caiu" : s.state === "lifted" ? "O cerco foi levantado" : "Cerco posto";
  return (
    <section className={`${sheet.root} ${styles.siege}`} aria-label={`Cerco de ${s.settlementName}`}>
      <span className={sheet.paper} aria-hidden />
      <span className={sheet.ribbon}>{ours ? "Cerco" : "Sitiados"}</span>
      <button type="button" className={styles.close} aria-label="Fechar" onClick={close}>
        <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
          <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </button>
      <h3 className={styles.siegeTitle}>{s.settlementName}</h3>
      <p className={styles.siegeState} data-state={s.state}>
        {stateText} · dia {Math.max(1, Math.floor(store.data.day - s.startDay))}
      </p>
      <StoneCrown hp={hp} />
      <div className={styles.meter}>
        <span>Muralhas</span>
        <span className={styles.track}>
          <i style={{ width: `${hp * 100}%` }} data-kind="wall" />
        </span>
        <em>{s.wallHpMax > 0 ? `${Math.round(hp * 100)}%` : "sem muros"}</em>
      </div>
      <div className={styles.meter}>
        <span>Guarnição</span>
        <span className={styles.track}>
          <i style={{ width: `${gar * 100}%` }} data-kind="garrison" />
        </span>
        <em>{fmtK(s.garrison)}</em>
      </div>
      <div className={styles.meter}>
        <span>Comida</span>
        <span className={styles.loaves} aria-label={`${Math.round(s.foodDays)} dias de comida`}>
          {Array.from({ length: 8 }, (_, i) => (
            <svg key={i} viewBox="-8 -6 16 12" width="16" height="12" data-gone={i >= loaves || undefined} aria-hidden>
              <path d="M-7 3 C-7 -4 7 -4 7 3 Z" fill="#c98a3a" stroke="#5a3a12" strokeWidth={1} />
              <path d="M-3 -1 L-2 1 M1 -2 L2 0" stroke="#5a3a12" strokeWidth={0.8} />
            </svg>
          ))}
        </span>
        <em>{Math.max(0, Math.round(s.foodDays))} d</em>
      </div>
      <div className={styles.progress} aria-label={`Rumo à queda: ${Math.round(s.progress * 100)}%`}>
        <i style={{ width: `${Math.round(s.progress * 100)}%` }} />
      </div>
      {ours && !ended ? (
        <>
          <div className={sheet.row}>
            <button type="button" className={sheet.primary} data-armed={armedAssault || undefined} onClick={assault}>
              {armedAssault ? "Confirmar assalto" : "Assaltar"}
            </button>
            <button type="button" className={sheet.secondary} onClick={lift}>
              Levantar cerco
            </button>
          </div>
          <ProdigyButtons bus={bus} store={store} siegeId={s.id} kinds={["tremor"]} />
        </>
      ) : (
        <button type="button" className={sheet.secondary} onClick={() => bus.emit("flyTo", { lon: s.lon, lat: s.lat, widthKm: 700 })}>
          Ir até lá
        </button>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------- Colonos

export function ColonistBar({ bus, store }: Props) {
  useCrownView(store);
  // "Nova aldeia": our colony founded → gold note + the colony voice (simEvents voices it too; the
  // note is the HUD's own confirmation next to the thumb).
  useEffect(
    () =>
      bus.on("chronicleEvent", (e) => {
        if (e.type !== "colonyFounded" || !store.player || !e.actors.includes(store.player)) return;
        store.say(`Nova aldeia: ${e.place.name || "colonos assentados"}`, "gold", 4200);
      }),
    [bus, store],
  );
  const from = store.colonistFrom;
  if (!from || !store.player) return null;
  const cityName = store.colonistFromName;
  const t = store.colonistTarget;
  const cancel = () => {
    bus.emit("sfx", { name: "close" });
    store.setColonists(0);
  };
  const send = () => {
    if (!t) return;
    haptic([10, 30, 14]);
    void store.submit({ kind: "sendColonists", polityId: store.player, settlementId: from, toLon: t.lon, toLat: t.lat }, "colonists").then((r) => {
      if (r.ok) {
        store.setColonists(0);
        store.say("Os colonos partem com seus carros de boi.", "gold", 3200);
      }
    });
  };
  return (
    <div className={styles.colonists} role="toolbar" aria-label="Enviar colonos">
      <span className={styles.colIcon} aria-hidden>
        <svg viewBox="-14 -10 28 20" width="34" height="24">
          <path d="M-12 2 L6 2 L8 -4 L-10 -4 Z" fill="#a8743a" stroke="#4d360f" strokeWidth={1} />
          <path d="M-8 -4 C-6 -10 4 -10 6 -4" fill="#efe1bd" stroke="#4d360f" strokeWidth={1} />
          <circle className={styles.wheel} cx={-6} cy={4} r={3.4} fill="none" stroke="#4d360f" strokeWidth={1.4} />
          <circle className={styles.wheel} cx={3} cy={4} r={3.4} fill="none" stroke="#4d360f" strokeWidth={1.4} />
          <path d="M8 -1 L13 -1" stroke="#4d360f" strokeWidth={1.2} />
        </svg>
      </span>
      <span className={styles.colText}>
        <b>{t ? "Fundar a aldeia aqui?" : "Toque onde fundar a aldeia"}</b>
        <small>
          {cityName ? `de ${cityName} · ` : ""}
          {fmtK(COLONIST_MEN)} colonos · {ORDER_COST.colonistsRiqueza} Riqueza · {ORDER_COST.colonistsAutoridade} Autoridade
        </small>
      </span>
      <button type="button" className={styles.colBtn} onClick={cancel}>
        Cancelar
      </button>
      <button type="button" className={styles.colOk} disabled={!t} data-ready={t ? true : undefined} onClick={send}>
        OK
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ M5 army actions (ui-windows)

interface UnitLite {
  id: number;
  kind: string;
  domain: "land" | "sea";
  men: number;
  wounded: number;
  maxMen: number;
  coastal?: boolean;
}
interface AttritionLite {
  tier: "red" | "yellow" | "green";
  reasons: string[];
}

const UNIT_LABEL: Record<string, string> = Object.fromEntries(Object.values(UNIT_DEFS).map((d) => [d.kind, d.label]));
const TIER_TEXT = ATTRITION_TIER_TEXT;
const REASON_TEXT: Record<string, string> = {
  ...ATTRITION_REASON_TEXT,
  overSupply: "a cidade não sustenta tantas unidades",
  supplyLimit: "a cidade não sustenta tantas unidades",
  farFromCities: "longe de cidades",
  far: "longe de cidades",
  closedTerritory: "território fechado",
  closedBorder: "território fechado",
  budget: "orçamento cortado",
  budgetCut: "orçamento cortado",
};

function unitsOf(a: unknown): UnitLite[] {
  const raw = (a as { units?: unknown }).units;
  if (!Array.isArray(raw)) return [];
  return raw.map((u: Record<string, unknown>) => ({
    id: Number(u.id),
    kind: String(u.kind ?? ""),
    domain: u.domain === "sea" ? "sea" : "land",
    men: Number(u.men ?? 0),
    wounded: Number(u.wounded ?? 0),
    maxMen: Number(u.maxMen ?? u.men ?? 1) || 1,
    coastal: typeof u.coastal === "boolean" ? u.coastal : undefined,
  }));
}
function attritionOf(a: unknown): AttritionLite | null {
  const t = (a as { attrition?: { tier?: string; reasons?: unknown[]; supplyUsed?: number; supplyLimit?: number } }).attrition;
  if (!t || (t.tier !== "red" && t.tier !== "yellow" && t.tier !== "green")) return null;
  const sup = typeof t.supplyUsed === "number" && typeof t.supplyLimit === "number" ? ` (${t.supplyUsed} de ${t.supplyLimit})` : "";
  const reasons = Array.isArray(t.reasons) ? t.reasons.map((r) => (typeof r === "string" ? r : String((r as { kind?: string; text?: string }).text ?? (r as { kind?: string }).kind ?? ""))) : [];
  return { tier: t.tier, reasons: reasons.map((r) => (r === "overSupply" ? `${REASON_TEXT[r]}${sup}` : r)) };
}
const kmBetween = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};

/**
 * M5 closed-border warning (GDD §6c): shown when the sim refuses a move with `closedBorder`. Mounted by
 * EconHud. The selected army's units and their actions live inside the ArmyBar panel (`ArmyUnits`), so
 * the bottom-left column is one stack and nothing covers the order bar.
 */
export function ArmyActions({ bus }: Props) {
  const [border, setBorder] = useState(false);
  useEffect(() => {
    let t = 0;
    const off = bus.on("orderResult", (r) => {
      if (r.ok || (r.reason as string) !== "closedBorder") return;
      setBorder(true);
      window.clearTimeout(t);
      t = window.setTimeout(() => setBorder(false), 5200);
    });
    return () => {
      off();
      window.clearTimeout(t);
    };
  }, [bus]);
  if (!border) return null;
  return (
    <div className={styles.borderWarn} role="alert">
      <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
        <path d="M-9 9 L-9 -3 L-4 -8 M9 9 L9 -3 L4 -8 M-6 0 L6 0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
        <path d="M-4 -4 L4 4 M4 -4 L-4 4" stroke="#ffd2c4" strokeWidth={2} strokeLinecap="round" />
      </svg>
      <span>
        <b>Fronteira fechada</b>
        <small>Sem fronteiras abertas, aliança ou guerra, nossas tropas não entram nesse reino. Proponha fronteiras abertas na carta diplomática.</small>
      </span>
    </div>
  );
}

/** Colonizar on the order bar (folded panel): the selected army's colono unit, if any. */
export function colonoOf(a: unknown): { id: number; coastal?: boolean } | undefined {
  return unitsOf(a).find((u) => u.kind === "colono");
}

/**
 * M5 units of the selected army (GDD §6c), a section of the ArmyBar panel: its units (healthy /
 * wounded bars) with "Dissolver", "Separar" (pick units → new army), "Juntar" (with a host of ours
 * within 40 km), "Colonizar" (colono unit, land/sea icon) and the attrition line with its reasons.
 */
export function ArmyUnits({ bus, store, army: a }: Props & { army: ArmyInfo }) {
  const [picked, setPicked] = useState<{ army: number; ids: number[] }>({ army: 0, ids: [] });
  const pick = picked.army === a.id ? picked.ids : [];
  const setPick = (f: number[] | ((p: number[]) => number[])) => setPicked({ army: a.id, ids: typeof f === "function" ? f(pick) : f });
  const [armed, setArmed] = useState(0);
  const pid = store.player;
  if (a.polityId !== pid) return null;
  const units = unitsOf(a);
  const att = attritionOf(a);
  const near = store.own().filter((o) => o.id !== a.id && kmBetween(o, a) < 40);
  const colono = units.find((u) => u.kind === "colono");
  const send = (o: Record<string, unknown>, sfx: Parameters<CrownStore["submit"]>[1]) => {
    haptic(10);
    return store.submit({ polityId: pid, ...o } as unknown as Parameters<CrownStore["submit"]>[0], sfx);
  };
  const toggle = (id: number) => {
    bus.emit("sfx", { name: "tick" });
    setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };

  return (
    <section className={styles.armyActs} aria-label={`Unidades de ${a.name}`}>
      <header className={styles.actsHead}>
        <b>Unidades</b>
        {att && (
          <span className={styles.attr} data-tier={att.tier} title={att.reasons.map((r) => REASON_TEXT[r] ?? r).join("; ") || TIER_TEXT[att.tier]}>
            <i />
            {TIER_TEXT[att.tier]}
            {att.reasons.length > 0 && <small> · {att.reasons.map((r) => REASON_TEXT[r] ?? r).join(", ")}</small>}
          </span>
        )}
      </header>
      {units.length === 0 ? (
        <p className={styles.actsEmpty}>{fmtK(a.men)} homens · as unidades aparecem quando a cidade as constrói.</p>
      ) : (
        <ul className={styles.units}>
          {units.map((u, i) => (
            <li key={u.id} className={styles.unit} data-picked={pick.includes(u.id) || undefined} style={{ animationDelay: `${0.04 * i}s` }}>
              <button type="button" className={styles.unitPick} aria-pressed={pick.includes(u.id)} onClick={() => toggle(u.id)} title="Marcar para separar">
                <span className={styles.unitName}>
                  {u.domain === "sea" ? "⚓ " : ""}
                  {UNIT_LABEL[u.kind] ?? u.kind}
                  {u.kind === "colono" && u.coastal !== undefined && <em className={styles.coast}>{u.coastal ? "litoral" : "interior"}</em>}
                </span>
                <span className={styles.menBar} title={`${fmtK(u.men)} sãos · ${fmtK(u.wounded)} feridos · ${fmtK(Math.max(0, u.maxMen - u.men - u.wounded))} mortos`}>
                  <i style={{ width: `${(u.men / u.maxMen) * 100}%` }} />
                  <i data-w style={{ width: `${(u.wounded / u.maxMen) * 100}%` }} />
                </span>
                <small>{fmtK(u.men)}{u.wounded > 0 ? ` +${fmtK(u.wounded)} feridos` : ""}</small>
              </button>
              <button
                type="button"
                className={styles.unitX}
                data-armed={armed === u.id || undefined}
                aria-label={`Dissolver ${UNIT_LABEL[u.kind] ?? u.kind}`}
                title={armed === u.id ? "Confirmar: os homens voltam para casa" : "Dissolver unidade"}
                onClick={() => {
                  if (armed !== u.id) {
                    setArmed(u.id);
                    bus.emit("sfx", { name: "tick" });
                    return;
                  }
                  setArmed(0);
                  void send({ kind: "disbandUnit", unitId: u.id }, "close");
                }}
              >
                {armed === u.id ? "✓" : "✕"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.actsRow}>
        <button
          type="button"
          className={styles.actBtn}
          disabled={pick.length === 0 || pick.length >= units.length}
          title={pick.length === 0 ? "Marque as unidades que formam o novo exército" : undefined}
          onClick={() => void send({ kind: "splitArmy", armyId: a.id, unitIds: pick }, "armyRaised").then((r) => r.ok && setPick([]))}
        >
          Separar{pick.length ? ` (${pick.length})` : ""}
        </button>
        {near.slice(0, 2).map((o) => (
          <button key={o.id} type="button" className={styles.actBtn} onClick={() => void send({ kind: "mergeArmies", armyId: o.id, intoArmyId: a.id }, "orderGiven")}>
            Juntar com {o.name}
          </button>
        ))}
        {colono && (
          <button
            type="button"
            className={styles.actBtn}
            data-gold={a.foundHere && !a.foundHere.ok ? undefined : true}
            title={a.foundHere && !a.foundHere.ok ? `Não se pode fundar aqui: ${a.foundHere.text}` : "Fundar uma aldeia exatamente onde a hoste está"}
            onClick={() => void send({ kind: "colonize", armyId: a.id, unitId: colono.id }, "colonists")}
          >
            Colonizar aqui {colono.coastal === undefined ? "" : colono.coastal ? "· com mar" : "· sem mar"}
          </button>
        )}
      </div>
      {colono && <ColonyPreview bus={bus} army={a} coastal={colono.coastal} />}
    </section>
  );
}
