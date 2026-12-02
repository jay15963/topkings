"use client";

/**
 * The crown part of the realm card (docs/M2-SPEC.md §9.4), rendered inside the CivCard once a dynasty
 * rules. Own realm: the ruler and heir, the economy (Riqueza, Grão, Mão de obra, Autoridade, Lume,
 * upkeep, weariness), the hosts in the field (tap = select + fly), the cities with their focus chips
 * (Crescer / Construir / Recrutar) and "Erguer hoste" (men slider with the cost preview). Foreign
 * realm: the relation (war / peace), "Declarar guerra" (cost, two-tap gold-seal confirmation) or
 * "Propor paz" (white / cede).
 *
 * Layout (critic M2a-1): the primary action lives in `RealmDock`, a sticky footer the CivCard renders
 * as the last row of the sheet, so "Erguer hoste" / "Declarar guerra" / "Propor paz" stay fully on
 * screen (≥ 44 px) however far the sheet is scrolled on a phone. The economy comes first, the lore last.
 */
import { useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import {
  ARMY_FLAG,
  FOCUS_LABEL,
  MIN_ARMY_MEN,
  ORDER_COST,
  PEACE_TERMS_LABEL,
  POLITY_STAGE_LABEL,
  SETTLEMENT_STAGE_LABEL,
  type PeaceTerms,
  type PolityDetail,
  type PolityId,
  type PolityInfo,
  type SettlementFocus,
  type SettlementId,
} from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic } from "../hudStore";
import { attachSimHud, fmtPeople, useSimWorld } from "../simHud";
import { attachCrown, useCrownData, useCrownView } from "./crownStore";
import { ageYears, fmtDelta, fmtK, rulerTitle } from "./format";
import { Envoy } from "./PeaceAnswer";
import { MAX_LISTED, marchNeighbours, marchText, reachDays } from "./marchNeighbours";
import { ReliquaryChip } from "./LumeSheets";
import styles from "./RealmSection.module.css";
import { FaithRow } from "./m3/DepthBits";

export interface RealmSectionProps {
  bus: Bus;
  polity: PolityInfo;
  detail: PolityDetail | null;
}

const FOCI: SettlementFocus[] = ["crescer", "construir", "recrutar"];

function FocusGlyph({ f }: { f: SettlementFocus }) {
  const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (f === "crescer") return <path {...s} d="M0 8 L0 -2 M0 2 C-5 1 -7 -3 -6 -7 C-2 -6 0 -3 0 2 M0 -1 C4 -2 6 -5 6 -8 C2 -8 0 -5 0 -1" />;
  if (f === "construir") return <path {...s} d="M-7 8 L-7 -1 L0 -7 L7 -1 L7 8 Z M-2 8 L-2 3 L2 3 L2 8" />;
  return <path {...s} d="M-6 7 L6 -7 M2 -7 L6 -7 L6 -3 M-7 -3 L-3 1 M-5 -5 L-1 -1" />;
}

export default function RealmSection({ bus, polity, detail }: RealmSectionProps) {
  const store = useMemo(() => attachCrown(bus), [bus]);
  useCrownData(store);
  useCrownView(store);

  const dy = store.data.dynasty;
  if (!dy || dy.status !== "ruling") return null;
  const pid = store.player;
  // A foreign realm: the relation and its actions live in the dock.
  if (polity.id !== pid) return null;

  const r = store.data.realm;
  const ruler = dy.ruler;
  const own = store.own();
  const cities = detail?.cities ?? [];
  const atLimit = !!r && r.armies >= r.armyLimit;

  const focus = (sid: SettlementId, f: SettlementFocus) => {
    haptic(8);
    void store.submit({ kind: "setFocus", polityId: pid, settlementId: sid, focus: f }, "cityGrow").then((res) => {
      if (res.ok) {
        store.focus.set(sid, f);
        store.bumpView();
      }
    });
  };

  // "Delegar o reino" (M2a-3): every host to the generals (the war AI, same orders). Until the sim has a
  // realm-wide switch, it flips each host's delegation; new hosts follow the realm's choice (CrownHud).
  const allDelegated = own.length > 0 && own.every((a) => (a.flags & ARMY_FLAG.delegated) !== 0);
  const delegateRealm = () => {
    const on = !allDelegated;
    haptic([10, 24, 10]);
    store.setRealmDelegated(on);
    bus.emit("sfx", { name: on ? "orderGiven" : "tick" });
    for (const a of own) {
      const is = (a.flags & ARMY_FLAG.delegated) !== 0;
      if (is !== on) void store.submit({ kind: "setDelegated", polityId: pid, armyId: a.id, delegated: on }, null);
    }
    store.say(on ? "Os generais conduzem as hostes." : "As hostes voltam às suas ordens.", "gold", 2600);
  };

  return (
    <div className={styles.root}>
      {r && (
        <dl className={styles.econ}>
          <div>
            <dt>Riqueza</dt>
            <dd data-warn={r.riquezaNet < 0 || undefined}>
              {fmtK(r.riqueza)} <small>{fmtDelta(r.riquezaNet)}/mês</small>
            </dd>
          </div>
          <div>
            <dt>Grão</dt>
            <dd data-warn={r.comida < 0 || undefined}>{fmtK(r.comida)}</dd>
          </div>
          <div>
            <dt>Mão de obra</dt>
            <dd>
              {fmtK(r.maoDeObra)} <small>/ {fmtK(r.maoDeObraMax)}</small>
            </dd>
          </div>
          <div>
            <dt>Autoridade</dt>
            <dd>
              {Math.round(r.autoridade)}% <small>{fmtDelta(r.autoridadeNet, 1)}</small>
            </dd>
          </div>
          <div>
            <dt>Manutenção</dt>
            <dd>{fmtK(r.upkeep)}/mês</dd>
          </div>
          <div>
            <dt>Cansaço</dt>
            <dd data-warn={r.weariness > 0.5 || undefined}>{Math.round(r.weariness * 100)}%</dd>
          </div>
          <FaithRow bus={bus} cultureId={polity.cultureId} />
        </dl>
      )}

      <h4 className={styles.h}>
        Hostes <small>{r ? `${r.armies} de ${r.armyLimit}` : own.length}</small>
      </h4>
      {own.length > 0 && (
        <button
          type="button"
          className={styles.chip}
          data-delegate
          role="switch"
          aria-checked={allDelegated}
          data-on={allDelegated || undefined}
          title="Os generais conduzem todas as hostes com as mesmas ordens da IA"
          onClick={delegateRealm}
        >
          <svg viewBox="-12 -12 24 24" width="15" height="15" aria-hidden>
            <circle cy={-4} r={3.6} fill="none" stroke="currentColor" strokeWidth={1.6} />
            <path d="M-7 8 C-6 2 6 2 7 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
          </svg>
          {allDelegated ? "Reino delegado aos generais" : "Delegar o reino"}
        </button>
      )}
      {own.length === 0 ? (
        <p className={styles.empty}>{r && r.armyLimit === 0 ? `Um ${POLITY_STAGE_LABEL[polity.stage].toLowerCase()} ainda não ergue hostes.` : "Nenhuma hoste em campo."}</p>
      ) : (
        <ul className={styles.list}>
          {own.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                className={styles.armyRow}
                data-fighting={a.flags & ARMY_FLAG.inBattle ? true : undefined}
                onClick={() => {
                  store.select(a.id);
                  bus.emit("flyTo", { lon: a.lon, lat: a.lat, widthKm: 1400 });
                  bus.emit("civSelect", { polityId: 0 });
                }}
              >
                <span className={styles.armyName}>{a.name}</span>
                <span className={styles.armyMen}>{fmtK(a.men)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Neighbours bus={bus} />

      {cities.length > 0 && (
        <>
          <h4 className={styles.h}>Cidades</h4>
          <ul className={styles.list}>
            {cities.map((c) => {
              const f = store.focus.get(c.id);
              return (
                <li key={c.id} className={styles.city}>
                  <div className={styles.cityHead}>
                    <span className={styles.cityName}>{c.name}</span>
                    <span className={styles.cityMeta}>
                      {SETTLEMENT_STAGE_LABEL[c.stage]} · {fmtPeople(c.pop)}
                    </span>
                  </div>
                  <div className={styles.row} role="radiogroup" aria-label={`Foco de ${c.name}`}>
                    {FOCI.map((k) => (
                      <button key={k} type="button" role="radio" aria-checked={f === k} className={styles.chip} data-on={f === k || undefined} onClick={() => focus(c.id, k)}>
                        <svg viewBox="-12 -12 24 24" width="15" height="15" aria-hidden>
                          <FocusGlyph f={k} />
                        </svg>
                        {FOCUS_LABEL[k]}
                      </button>
                    ))}
                    <ReliquaryChip bus={bus} store={store} settlementId={c.id} stage={c.stage} className={styles.chip} />
                    {(c.stage >= 1 || store.fake) && (
                      <button
                        type="button"
                        className={styles.chip}
                        data-raise
                        data-on={store.raiseFor === c.id || undefined}
                        disabled={atLimit}
                        title={atLimit ? "Limite de hostes alcançado" : `Erguer hoste em ${c.name}`}
                        aria-label={`Erguer hoste em ${c.name}`}
                        onClick={() => {
                          bus.emit("sfx", { name: "tick" });
                          store.setRaise(store.raiseFor === c.id ? 0 : c.id);
                        }}
                      >
                        <svg viewBox="-12 -12 24 24" width="15" height="15" aria-hidden>
                          <RaiseGlyph />
                        </svg>
                        Erguer aqui
                      </button>
                    )}
                    {(c.stage >= 2 || store.fake) && (
                      <button
                        type="button"
                        className={styles.chip}
                        data-on={store.colonistFrom === c.id || undefined}
                        disabled={c.pop < 3000 || (!!r && r.riqueza < ORDER_COST.colonistsRiqueza)}
                        title={c.pop < 3000 ? "Precisa de 3 mil almas para enviar colonos" : `Enviar colonos de ${c.name}`}
                        aria-label={`Enviar colonos de ${c.name}`}
                        onClick={() => {
                          bus.emit("sfx", { name: "colonists" });
                          haptic([8, 20, 8]);
                          store.setColonists(c.id, null, c.name);
                          bus.emit("civSelect", { polityId: 0 });
                          bus.emit("flyTo", { lon: polity.capitalLon, lat: polity.capitalLat, widthKm: 1800 });
                          store.say("Toque onde fundar a aldeia", "gold", 3200);
                        }}
                      >
                        <svg viewBox="-12 -12 24 24" width="15" height="15" aria-hidden>
                          <path d="M-9 4 L5 4 L7 -2 L-7 -2 Z M-5 -2 C-4 -7 3 -7 4 -2 M-5 7 a2 2 0 1 0 0.1 0 M3 7 a2 2 0 1 0 0.1 0" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
                        </svg>
                        Colonos
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {ruler && (
        <p className={styles.ruler}>
          Governa <strong>{rulerTitle(ruler.name, ruler.ordinal)}</strong>
          {ruler.epithet && <em>, {ruler.epithet}</em>} · {ageYears(ruler.bornDay, store.data.day)} anos
          {dy.heirName && <span> · herdeiro {dy.heirName}</span>}
        </p>
      )}
    </div>
  );
}

/**
 * "Ao alcance da guerra" (docs/M2-SPEC.md §12, option b): the tribe-or-larger realms a host of ours can
 * reach within the war reach, nearest first, as 44 px rows — standard, name, stage, "a N dias de
 * marcha" over a little road whose length is the share of the reach. Tap = open that realm's card
 * (where "Declarar guerra" lives) and fly there.
 */
function Neighbours({ bus }: { bus: Bus }) {
  const store = useMemo(() => attachCrown(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const pid = store.player;
  const enemies: PolityId[] = [];
  for (const w of store.data.wars) {
    if (w.attackers.includes(pid)) enemies.push(...w.defenders);
    else if (w.defenders.includes(pid)) enemies.push(...w.attackers);
  }
  const all = marchNeighbours(hud, store.data.realm, pid, enemies);
  const reach = reachDays(store.data.realm);
  const shown = all.slice(0, MAX_LISTED);
  const me = hud.polity(pid);
  const isBand = me?.stage === "band";
  return (
    <>
      <h4 className={styles.h}>
        Ao alcance da guerra <small>{`até ${reach} dias de marcha`}</small>
      </h4>
      {isBand ? (
        <p className={styles.empty}>Um bando não declara guerras.</p>
      ) : shown.length === 0 ? (
        <p className={styles.empty}>Nenhum reino a menos de {reach} dias de marcha. Bandos não se atacam.</p>
      ) : (
        <ul className={styles.list} aria-label="Reinos ao alcance da guerra">
          {shown.map((n, i) => {
            const p = hud.polity(n.polityId);
            if (!p) return null;
            const war = enemies.includes(n.polityId);
            const share = n.days < 0 ? 1 : Math.min(1, n.days / reach);
            return (
              <li key={n.polityId} style={{ animationDelay: `${0.08 * i}s` }} className={styles.nbItem}>
                <button
                  type="button"
                  className={styles.nbRow}
                  data-war={war || undefined}
                  aria-label={`${p.name}, ${marchText(n)}${war ? ", em guerra" : ""}`}
                  onClick={() => {
                    haptic(8);
                    bus.emit("sfx", { name: "flyTo" });
                    bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: 1400 });
                    bus.emit("civSelect", { polityId: p.id });
                  }}
                >
                  <span className={styles.nbFlag}>
                    <Flag spec={p.flag} size={22} />
                  </span>
                  <span className={styles.nbText}>
                    <span className={styles.nbName}>{p.shortName}</span>
                    <span className={styles.nbMeta}>
                      {POLITY_STAGE_LABEL[p.stage]} · {marchText(n)}
                    </span>
                    <span className={styles.nbRoad} aria-hidden>
                      <span className={styles.nbRoadInk} style={{ width: `${(share * 100).toFixed(1)}%` }} />
                    </span>
                  </span>
                  {war ? (
                    <span className={styles.nbWar}>Em guerra</span>
                  ) : (
                    <svg className={styles.nbChevron} viewBox="-6 -6 12 12" width="12" height="12" aria-hidden>
                      <path d="M-2 -4 L2 0 L-2 4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {all.length > shown.length && <p className={styles.empty}>e mais {all.length - shown.length} mais longe.</p>}
    </>
  );
}

function daysAgo(d: number): string {
  const n = Math.max(0, Math.floor(d));
  return n === 0 ? "hoje" : n === 1 ? "há 1 dia" : `há ${n} dias`;
}

function RaiseGlyph() {
  return <path d="M-5 9 L-5 -9 L7 -6 L1 -3 L7 0 L-5 1" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />;
}

/**
 * The sheet's sticky footer: the realm card's primary action, always fully visible. Own realm:
 * "Erguer hoste" (at the chosen city, else the capital) unfolding into the men slider + "Erguer".
 * Foreign realm: the relation line and "Declarar guerra" / "Propor paz".
 */
export function RealmDock({ bus, polity, detail }: RealmSectionProps) {
  const store = useMemo(() => attachCrown(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useCrownData(store);
  useCrownView(store);
  const [armedWar, setArmedWar] = useState(false);
  const [peaceOpen, setPeaceOpen] = useState(false);

  const dy = store.data.dynasty;
  if (!dy || dy.status !== "ruling") return null;
  const pid = store.player;

  if (polity.id !== pid) {
    const war = store.warWith(polity.id);
    const pending = war ? store.data.peaceOffers.find((o) => o.warId === war.id && o.from === pid) : undefined;
    const enemies = war ? [polity.id] : [];
    const near = marchNeighbours(hud, store.data.realm, pid, enemies).find((n) => n.polityId === polity.id);
    const reach = reachDays(store.data.realm);
    const isBand = polity.stage === "band";
    const meBand = hud.polity(pid)?.stage === "band";
    // Out of reach is only certain with the sim's own list; an estimate leaves the judgement to the sim.
    const exactList = !!(store.data.realm as { marchNeighbours?: unknown } | null)?.marchNeighbours;
    const outOfReach = !near && exactList;
    const blockWhy = isBand ? "Bandos não podem ser atacados." : meBand ? "Um bando não declara guerras." : outOfReach ? `Longe demais: mais de ${reach} dias de marcha.` : "";
    const declare = () => {
      if (blockWhy) {
        bus.emit("sfx", { name: "orderRejected" });
        store.say(blockWhy, "vermilion");
        return;
      }
      if (!armedWar) {
        setArmedWar(true);
        bus.emit("sfx", { name: "tick" });
        haptic(10);
        return;
      }
      setArmedWar(false);
      haptic([20, 50, 30]);
      void store.submit({ kind: "declareWar", polityId: pid, targetId: polity.id }, "warDeclared");
    };
    const offer = (terms: PeaceTerms) => {
      if (!war) return;
      setPeaceOpen(false);
      haptic([10, 30, 16]);
      // The envoy rides out: the seal is pressed now, the answer letter comes with its own sound.
      void store.submit({ kind: "offerPeace", polityId: pid, warId: war.id, terms }, "seal").then((r) => {
        if (r.ok) store.notePeaceSent(war.id, polity.id, terms);
      });
    };
    return (
      <div className={styles.dock} data-foreign>
        <p className={styles.relation} data-war={war ? true : undefined}>
          {war ? (
            <>
              <strong>Em guerra</strong> · {war.name}
            </>
          ) : isBand ? (
            <>Um bando errante · não pode ser atacado</>
          ) : near ? (
            <>
              Em paz · <span className={styles.march}>{marchText(near)}</span>
            </>
          ) : (
            <>Em paz · fora do alcance da guerra ({`mais de ${reach} dias de marcha`})</>
          )}
        </p>
        {war ? (
          pending ? (
            <div className={styles.awaiting} role="status" aria-live="polite">
              <Envoy />
              <span className={styles.awaitText}>
                <b>Aguardando resposta</b>
                <small>
                  {PEACE_TERMS_LABEL[pending.terms]} · enviada {daysAgo(store.data.day - pending.day)}
                </small>
              </span>
            </div>
          ) : peaceOpen ? (
            <div className={styles.row} data-fill>
              {(["white", "cede"] as PeaceTerms[]).map((t) => (
                <button key={t} type="button" className={styles.btn} onClick={() => offer(t)}>
                  {PEACE_TERMS_LABEL[t]}
                </button>
              ))}
            </div>
          ) : (
            <button
              type="button"
              className={styles.gold}
              onClick={() => {
                bus.emit("sfx", { name: "tick" });
                setPeaceOpen(true);
              }}
            >
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                <path d="M-8 2 C-4 -6 4 -6 8 2 M-5 6 L5 6 M0 -6 L0 6" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" />
              </svg>
              Propor paz
            </button>
          )
        ) : (
          <button
            type="button"
            className={styles.war}
            data-armed={armedWar || undefined}
            data-blocked={blockWhy ? true : undefined}
            aria-disabled={blockWhy ? true : undefined}
            title={blockWhy || undefined}
            onClick={declare}
          >
            <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
              <path d="M-8 8 L6 -6 M3 -8 L8 -3 M-8 -8 L6 6 M3 8 L8 3" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
            </svg>
            {armedWar ? "Confirmar a guerra" : "Declarar guerra"}
            <small>{blockWhy || `${ORDER_COST.declareWarAutoridade} de Autoridade`}</small>
          </button>
        )}
      </div>
    );
  }

  const r = store.data.realm;
  if (!r || r.armyLimit === 0) return null;
  const cities = (detail?.cities ?? []).filter((c) => c.stage >= 1 || store.fake);
  const capital = cities.find((c) => c.id === polity.capitalId) ?? cities[0];
  const city = cities.find((c) => c.id === store.raiseFor) ?? null;
  const atLimit = r.armies >= r.armyLimit;
  const maxMen = Math.max(MIN_ARMY_MEN, Math.floor(r.maoDeObra / 100) * 100);
  const men = Math.min(Math.max(MIN_ARMY_MEN, store.raiseMen), maxMen);
  const cost = Math.ceil(men / 1000) * ORDER_COST.raisePer1000;

  const raise = (settlementId: SettlementId) => {
    haptic([12, 30, 12, 30, 12]);
    void store.submit({ kind: "raiseArmy", polityId: pid, settlementId, men }, "armyRaised").then((res) => {
      if (!res.ok) return;
      store.setRaise(0);
      if (res.createdId) store.select(res.createdId, { quiet: true });
      bus.emit("civSelect", { polityId: 0 });
    });
  };

  if (!city) {
    return (
      <div className={styles.dock}>
        <button
          type="button"
          className={styles.cta}
          disabled={atLimit || !capital}
          onClick={() => {
            if (!capital) return;
            bus.emit("sfx", { name: "tick" });
            haptic(8);
            store.setRaise(capital.id);
          }}
        >
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <RaiseGlyph />
          </svg>
          Erguer hoste
          <small>{atLimit ? `limite de ${r.armyLimit} alcançado` : capital ? `em ${capital.name}` : "nenhuma cidade pode"}</small>
        </button>
      </div>
    );
  }

  return (
    <div className={styles.dock} data-open>
      <div className={styles.raise}>
        <span className={styles.raiseWhere}>
          Erguer hoste em <b>{city.name}</b>
        </span>
        <input
          type="range"
          min={MIN_ARMY_MEN}
          max={maxMen}
          step={100}
          value={men}
          aria-label="Homens"
          onChange={(e) => store.setRaise(city.id, Number(e.target.value))}
          className={styles.slider}
        />
        <span className={styles.raiseLine}>
          <b>{fmtK(men)}</b> homens · {cost} de Riqueza · {ORDER_COST.raiseAutoridade} de Autoridade
        </span>
        <div className={styles.row} data-fill>
          <button
            type="button"
            className={styles.btn}
            onClick={() => {
              bus.emit("sfx", { name: "close" });
              store.setRaise(0);
            }}
          >
            Cancelar
          </button>
          <button type="button" className={styles.gold} disabled={atLimit || men > r.maoDeObra || cost > r.riqueza} onClick={() => raise(city.id)}>
            Erguer
          </button>
        </div>
      </div>
    </div>
  );
}
