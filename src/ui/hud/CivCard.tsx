"use client";
/**
 * ui-audio (docs/M1-SPEC.md §6): the civ card — a parchment charter that unfolds at the bottom of the
 * screen when a polity is tapped on the map (bus "mapTap" → sim.query "at" → "civSelect") or chosen
 * in the Crônica. Flag (cloth sheen), name, stage, people and tongue, capital, Nume, age, population,
 * lands, Lume, ancestry and the last Chronicle entries about it. Details via sim.query "polity",
 * refreshed while open; live numbers from the latest snapshot.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import {
  POLITY_STAGE_INDEX,
  POLITY_STAGE_LABEL,
  SETTLEMENT_FLAG,
  SETTLEMENT_STAGE_LABEL,
  SIM_CELL_KM_Y,
  type PolityDetail,
  type PolityId,
  type PolityInfo,
  type SettlementBlock,
  type SettlementId,
} from "@/game/sim/types";
import Flag from "./flags/Flag";
import { EventGlyph } from "./eventGlyphs";
import { haptic, prefersReducedMotion } from "./hudStore";
import { CITY_FLY_WIDTH_KM } from "./fly";
import { attachSimHud, fmtAge, fmtPeople, fmtYear, useSimState, useSimWorld } from "./simHud";
import { attachCrown, useCrownView } from "./crown/crownStore";
import RealmSection, { RealmDock } from "./crown/RealmSection";
import { attachEcon } from "./economy/econStore";
import { CITY_TAP_MAX_KM, CITY_TAP_PX, feiraRegionTap, mapTapBusy, nearestSettlement, routeRealmTap, teiaTap } from "./mapClick";
import styles from "./CivCard.module.css";

export interface CivCardProps {
  bus: Bus;
  sim: SimClient;
}

const REFRESH_MS = 2500;

/** The tapped settlement shown on the card's cartouche (live numbers refreshed from snapshots). */
interface CityView {
  id: SettlementId;
  name: string;
  stage: number;
  pop: number;
  capital: boolean;
  polityId: PolityId;
}

/** Live entry for `id` in a settlement block (sorted by id), or null; tolerates detached buffers. */
function readSettlement(b: SettlementBlock | undefined | null, id: SettlementId): Omit<CityView, "name"> | null {
  if (!b || !b.count || b.id.length < b.count) return null;
  let lo = 0;
  let hi = b.count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = b.id[mid];
    if (v === id) {
      return {
        id,
        stage: Math.max(0, Math.min(4, b.stage[mid])),
        pop: b.pop[mid],
        capital: (b.flags[mid] & SETTLEMENT_FLAG.capital) !== 0,
        polityId: b.polityId[mid],
      };
    }
    if (v < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/** Gold-line miniature of a settlement stage: a tent, a hut, a hamlet, walls with a tower, a crowned city. */
function StageGlyph({ stage }: { stage: number }) {
  const ink = "#8a6421";
  const gold = "#f6d98a";
  const common = { fill: "none", stroke: ink, strokeWidth: 1.6, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  return (
    <svg viewBox="-16 -14 32 24" width="34" height="26" aria-hidden>
      <path d="M-15 9 L15 9" {...common} strokeWidth={1.2} opacity={0.7} />
      {stage === 0 && (
        <>
          <path d="M-8 9 L0 -6 L8 9 Z" {...common} fill={gold} fillOpacity={0.5} />
          <path d="M0 -6 L0 -10 M-1.5 9 L0 3 L1.5 9" {...common} />
        </>
      )}
      {stage === 1 && (
        <>
          <path d="M-7 9 L-7 1 L0 -6 L7 1 L7 9" {...common} fill={gold} fillOpacity={0.5} />
          <path d="M-2 9 L-2 4 L2 4 L2 9" {...common} />
        </>
      )}
      {stage === 2 && (
        <>
          <path d="M-13 9 L-13 3 L-8 -2 L-3 3 L-3 9" {...common} fill={gold} fillOpacity={0.45} />
          <path d="M-3 9 L-3 0 L3 -6 L9 0 L9 9" {...common} fill={gold} fillOpacity={0.6} />
          <path d="M9 9 L9 4 L12 1 L14 4 L14 9" {...common} />
        </>
      )}
      {stage >= 3 && (
        <>
          <path d="M-14 9 L-14 1 L-11 1 L-11 3 L-8 3 L-8 1 L-5 1 L-5 9" {...common} fill={gold} fillOpacity={0.4} />
          <path d="M5 9 L5 1 L8 1 L8 3 L11 3 L11 1 L14 1 L14 9" {...common} fill={gold} fillOpacity={0.4} />
          <path d="M-4 9 L-4 -5 L0 -9 L4 -5 L4 9" {...common} fill={gold} fillOpacity={0.7} />
          {stage === 4 ? (
            <path d="M-2.5 -9.5 L-1.2 -12.5 L0 -10 L1.2 -12.5 L2.5 -9.5" {...common} stroke="#9e2a14" />
          ) : (
            <path d="M0 -9 L0 -12.5 L3 -11.5 L0 -10.5" {...common} stroke="#9e2a14" />
          )}
          <path d="M-1.4 9 L-1.4 5 Q0 3.4 1.4 5 L1.4 9" {...common} />
        </>
      )}
    </svg>
  );
}

/** Approximate area of `cells` sim cells around latitude `lat`, km². */
export function areaKm2(cells: number, lat: number): number {
  return cells * SIM_CELL_KM_Y * SIM_CELL_KM_Y * Math.max(0.05, Math.cos((lat * Math.PI) / 180));
}

export function fmtArea(km2: number): string {
  if (km2 >= 1e6) return `${(km2 / 1e6).toFixed(1).replace(".", ",")} milhão de km²`.replace("milhão", km2 >= 2e6 ? "milhões" : "milhão");
  if (km2 >= 1e4) return `${Math.round(km2 / 1e3)} mil km²`;
  return `${Math.round(km2 / 100) * 100} km²`;
}

export default function CivCard({ bus, sim }: CivCardProps) {
  const store = useMemo(() => attachSimHud(bus), [bus]);
  useSimState(store);
  useSimWorld(store);
  // M2a: with a ruling dynasty the card is the realm card, a centre-right sheet (docs/M2-SPEC.md §9.4).
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useCrownView(crown);
  const [id, setId] = useState<PolityId>(0);
  const [shownId, setShownId] = useState<PolityId>(0);
  const [closing, setClosing] = useState(false);
  const [detail, setDetail] = useState<PolityDetail | null>(null);
  const [city, setCity] = useState<CityView | null>(null);
  const closeTimer = useRef(0);
  const idRef = useRef(0);
  const cityRef = useRef<CityView | null>(null);
  /** Set by a map tap that hit a settlement: the next civSelect keeps that city on the card. */
  const tapCity = useRef<CityView | null>(null);
  const widthKm = useRef(40000);
  /** The scrolling sheet (crown mode): `data-more` while content hides below the fold (scroll hint). */
  const rootRef = useRef<HTMLElement | null>(null);

  // Map taps → what is there → the one card it opens (the map-click router, see mapClick.ts).
  useEffect(
    () =>
      bus.on("mapTap", ({ lon, lat, unitId }) => {
        if (store.onboarding || store.ended || !sim.ready) return;
        // Taps on units, and every tap while an order flow is armed, belong to that flow.
        if (unitId || mapTapBusy(bus, crown)) return;
        const near = widthKm.current <= CITY_TAP_MAX_KM;
        const kmPerPx = widthKm.current / Math.max(1, window.innerWidth);
        void sim.query({ kind: "at", lon, lat }).then((r) => {
          if (r.kind !== "at") return;
          if (crown.player) {
            const sid = near ? nearestSettlement(store.settlements, lon, lat, CITY_TAP_PX * kmPerPx) : 0;
            routeRealmTap(bus, crown.player, r.hit, sid, !!idRef.current, store.settlements);
            return;
          }
          // Spectator in the Teia mode: a Feira medallion opens its window too.
          const feira = teiaTap(bus, r.hit.lon, r.hit.lat);
          if (feira) {
            attachEcon(bus).openWindow({ kind: "feira", id: feira });
            return;
          }
          // Spectator in the Feiras mode: land with no town under it opens the Feira of that region.
          const sid = near ? r.hit.settlementId || nearestSettlement(store.settlements, lon, lat, CITY_TAP_PX * kmPerPx) : 0;
          if (!sid && feiraRegionTap(bus, r.hit.lon, r.hit.lat)) return;
          // Spectator: the old charter, with the tapped settlement on its cartouche.
          const live = sid ? readSettlement(sim.latest?.settlements, sid) : null;
          const c: CityView | null = sid
            ? {
                id: sid,
                name: sid === r.hit.settlementId ? r.hit.settlementName : "",
                stage: live?.stage ?? 0,
                pop: live?.pop ?? 0,
                capital: live?.capital ?? false,
                polityId: live?.polityId || r.hit.owner || r.hit.bandId,
              }
            : null;
          const owner = c?.polityId || r.hit.owner || r.hit.bandId;
          if (owner) {
            tapCity.current = c;
            bus.emit("civSelect", { polityId: owner });
          } else if (idRef.current) bus.emit("civSelect", { polityId: 0 });
        });
      }),
    [bus, sim, store, crown],
  );

  // One card at a time: our city window opening (map, "Construir unidades", city list) folds the realm card.
  useEffect(() => {
    const econ = attachEcon(bus);
    let last = econ.cityId;
    return econ.subscribe(() => {
      if (econ.cityId === last) return;
      last = econ.cityId;
      if (econ.cityId && idRef.current && crown.player) bus.emit("civSelect", { polityId: 0 });
    });
  }, [bus, crown]);

  // Camera width (city taps only count at close zoom) and live numbers of the shown city.
  useEffect(() => {
    const offs = [
      bus.on("camera", (c) => {
        widthKm.current = c.widthKm;
      }),
      bus.on("simSnapshot", (s) => {
        const c = cityRef.current;
        if (!c) return;
        const live = readSettlement(s.settlements, c.id);
        if (!live) return;
        // Re-render only when something visible changed.
        if (live.stage !== c.stage || live.capital !== c.capital || live.polityId !== c.polityId || Math.abs(live.pop - c.pop) > c.pop * 0.004) {
          const next = { ...c, ...live };
          cityRef.current = next;
          setCity(next);
        }
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [bus]);

  useEffect(
    () =>
      bus.on("civSelect", ({ polityId }) => {
        window.clearTimeout(closeTimer.current);
        const tapped = tapCity.current;
        tapCity.current = null;
        // With a ruling realm this card is only ours: a foreign realm gets the DiploCard instead.
        if (crown.player && polityId !== crown.player) polityId = 0;
        // One card at a time: our realm card folds the city window.
        if (crown.player && polityId) {
          const econ = attachEcon(bus);
          if (econ.cityId) econ.setCity(0);
        }
        if (polityId) {
          const nextCity = tapped && tapped.polityId === polityId ? tapped : null;
          // Same realm, another (or no) city: turn the page softly.
          if (polityId === idRef.current && (nextCity?.id ?? 0) !== (cityRef.current?.id ?? 0)) bus.emit("sfx", { name: "rustle" });
          cityRef.current = nextCity;
          setCity(nextCity);
          if (polityId !== idRef.current) {
            crown.setRaise(0);
            bus.emit("sfx", { name: idRef.current ? "rustle" : "open" });
            haptic(8);
          }
          idRef.current = polityId;
          setId(polityId);
          setShownId(polityId);
          setClosing(false);
        } else if (idRef.current) {
          idRef.current = 0;
          crown.setRaise(0);
          bus.emit("sfx", { name: "close" });
          setId(0);
          setClosing(true);
          closeTimer.current = window.setTimeout(
            () => {
              setShownId(0);
              setClosing(false);
              setDetail(null);
              cityRef.current = null;
              setCity(null);
            },
            prefersReducedMotion() ? 0 : 320,
          );
        }
      }),
    [bus, crown],
  );

  // Details: on open and every few seconds while open.
  useEffect(() => {
    if (!id) return;
    let alive = true;
    const load = () =>
      void sim.query({ kind: "polity", id }).then((r) => {
        if (alive && r.kind === "polity" && idRef.current === id) setDetail(r.detail && r.detail.polity.id === id ? r.detail : null);
      });
    load();
    const iv = window.setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(iv);
    };
  }, [id, sim]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && idRef.current) bus.emit("civSelect", { polityId: 0 });
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(closeTimer.current);
    };
  }, [bus]);

  const close = useCallback(() => bus.emit("civSelect", { polityId: 0 }), [bus]);

  // Scroll hint: mark the sheet while more of it hides below the fold (fade + chevron on the dock).
  const crownOn = crown.player !== 0;
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !shownId || !crownOn) return;
    const check = () => {
      const more = el.scrollHeight - el.clientHeight - el.scrollTop > 6;
      if (more) el.setAttribute("data-more", "");
      else el.removeAttribute("data-more");
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    const main = el.querySelector(`.${styles.main}`);
    if (main) ro.observe(main);
    return () => {
      el.removeEventListener("scroll", check);
      ro.disconnect();
    };
  }, [shownId, crownOn]);

  if (!shownId) return null;
  const live: PolityInfo | undefined = store.polity(shownId);
  const p: PolityInfo | undefined = live ?? (detail?.polity.id === shownId ? detail.polity : undefined);
  if (!p) return null;
  const d = detail?.polity.id === shownId ? detail : null;
  const mine = store.follow.lineageId !== 0 && p.lineageId === store.follow.lineageId;
  const crownMode = crown.player !== 0;
  const capital = d?.cities.find((c) => c.id === p.capitalId)?.name ?? d?.cities[0]?.name ?? "";
  const stageIdx = POLITY_STAGE_INDEX[p.stage] ?? 0;
  const people = [d?.culture?.name, d?.language ? `fala ${d.language.name}` : ""].filter(Boolean).join(" · ");
  // GDD §4 "Povos que chegam": cultures settled on its border (share of its settlement population).
  const minorities = p.area > 0 ? store.minorities(p.id, p.cultureId).slice(0, 4) : [];
  const parent = d?.ancestry && d.ancestry.length > 1 ? d.ancestry[1] : null;
  const recent = (d?.eventIds ?? [])
    .map((eid) => store.byId.get(eid))
    .filter((e): e is NonNullable<typeof e> => !!e)
    .slice(0, 3);
  const age = Math.max(0, store.day - p.bornDay);
  const [r, g, b] = p.color;
  const shownCity = city && city.polityId === p.id ? city : null;

  return (
    <aside
      className={styles.root}
      data-closing={closing || undefined}
      data-beside={store.chronicleOpen || undefined}
      aria-label={shownCity ? `Ficha: ${shownCity.name}, ${p.name}` : `Ficha: ${p.name}`}
      data-city={shownCity ? true : undefined}
      data-crown={crownMode || undefined}
      style={{ pointerEvents: "auto", ["--civ" as string]: `rgb(${r},${g},${b})` }}
      key={shownId}
      ref={rootRef}
    >
      <span className={styles.paper} aria-hidden />
      <span className={styles.wash} aria-hidden />
      {mine && <span className={styles.ribbon}>{crownMode && p.id === crown.player ? "Seu reino" : "Sua linhagem"}</span>}
      <button type="button" className={styles.close} onClick={close} aria-label="Fechar a ficha">
        <svg viewBox="-12 -12 24 24" width="20" height="20" aria-hidden>
          <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </button>

      {shownCity && (
        <div className={styles.city} key={shownCity.id} role="group" aria-label={`Povoado: ${shownCity.name}`}>
          <span className={styles.cityGlyph}>
            <StageGlyph stage={shownCity.stage} />
          </span>
          <div className={styles.cityText}>
            <h4 className={styles.cityName}>{shownCity.name || SETTLEMENT_STAGE_LABEL[shownCity.stage]}</h4>
            <p className={styles.cityLine}>
              <span className={styles.cityStage}>{SETTLEMENT_STAGE_LABEL[shownCity.stage]}</span>
              {shownCity.pop > 0 && <span> · {fmtPeople(Math.round(shownCity.pop))} habitantes</span>}
              <span>
                {" · "}
                {shownCity.capital ? "capital de " : "de "}
                <em className={styles.cityRealm}>{p.name}</em>
              </span>
            </p>
          </div>
          <span className={styles.cityPips} aria-hidden>
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i} className={styles.pip} data-on={i <= shownCity.stage || undefined} />
            ))}
          </span>
        </div>
      )}

      <div className={styles.flagCol}>
        <div className={styles.flagWrap}>
          <Flag spec={p.flag} size={56} animated title={`Bandeira: ${p.name}`} className={styles.flag} />
        </div>
        <span className={styles.stage} data-stage={p.stage} title={POLITY_STAGE_LABEL[p.stage]}>
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i} className={styles.pip} data-on={i <= stageIdx || undefined} />
          ))}
        </span>
      </div>

      <div className={styles.main}>
        <h3 className={styles.name}>{p.name}</h3>
        <p className={styles.sub}>
          <span className={styles.stageLabel}>{POLITY_STAGE_LABEL[p.stage]}</span>
          {people && <span> · {people}</span>}
        </p>
        <dl className={styles.stats}>
          <div>
            <dt>Capital</dt>
            <dd>{capital || "—"}</dd>
          </div>
          <div>
            <dt>Nume</dt>
            <dd className={d?.nume ? styles.nume : styles.none}>{d?.nume?.fullName ?? "nenhum ainda"}</dd>
          </div>
          <div>
            <dt>Idade</dt>
            <dd title={`desde ${fmtYear(4000 - Math.floor(p.bornDay / 365))}`}>{fmtAge(age)}</dd>
          </div>
          <div>
            <dt>Gente</dt>
            <dd title="Gente das cidades e do campo. É este total que faz o povo subir de estágio: Chefia com 30 mil, Reino com 110 mil (e capital Vila com escrita).">{fmtPeople(p.pop)}</dd>
          </div>
          <div>
            <dt>Terras</dt>
            <dd>{p.area > 0 ? fmtArea(areaKm2(p.area, p.capitalLat)) : "errantes"}</dd>
          </div>
          <div>
            <dt>Lume</dt>
            <dd className={p.lumeIncome > 0 ? styles.lume : undefined}>
              {Math.round(p.lume)}
              {p.lumeIncome > 0 && <small> +{p.lumeIncome.toFixed(1).replace(".", ",")}/ano</small>}
            </dd>
          </div>
        </dl>
        {crownMode && <RealmSection bus={bus} polity={p} detail={d} />}
        {minorities.length > 0 && !crownMode && (
          <div className={styles.minorities}>
            <p className={styles.minTitle}>Minorias</p>
            <ul className={styles.minList}>
              {minorities.map((m) => {
                const pct = Math.max(1, Math.round(m.share * 100));
                return (
                  <li key={m.cultureId} className={styles.minItem} title={`${m.name}: cerca de ${pct}% da gente`}>
                    <span className={styles.minSwatch} style={{ background: `rgb(${m.color[0]},${m.color[1]},${m.color[2]})` }} aria-hidden />
                    <span className={styles.minName}>{m.name}</span>
                    <span className={styles.minBar} aria-hidden>
                      <span style={{ width: `${Math.min(100, pct * 2)}%` }} />
                    </span>
                    <span className={styles.minPct}>{pct}%</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {(parent || recent.length > 0) && (
          <div className={styles.lore}>
            {parent && (
              <p className={styles.lineage}>
                Filha de{" "}
                <button type="button" className={styles.link} onClick={() => bus.emit("civSelect", { polityId: parent.id })}>
                  {parent.name}
                </button>
                {d && d.daughters.length > 0 && <span> · mãe de {d.daughters.length === 1 ? "um povo" : `${d.daughters.length} povos`}</span>}
              </p>
            )}
            {recent.length > 0 && (
              <ul className={styles.recent}>
                {recent.map((e) => (
                  <li key={e.id}>
                    <button type="button" className={styles.recentItem} onClick={() => bus.emit("chronicleToggle", { open: true, eventId: e.id })}>
                      <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
                        <EventGlyph kind={e.type} category={e.category} paint="#8a6421" />
                      </svg>
                      <span className={styles.recentYear}>{fmtYear(e.yearAS)}</span>
                      <span className={styles.recentTitle}>{e.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.action}
            onClick={() => bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: CITY_FLY_WIDTH_KM })}
          >
            <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
              <path d="M-8 7 C-4 6 2 1 7 -7" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
              <path d="M2 -7 L7 -7 L7 -2" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {p.capitalId ? "Ir à capital" : "Ir até lá"}
          </button>
          <button type="button" className={styles.action} onClick={() => bus.emit("chronicleToggle", { open: true, eventId: d?.eventIds[0] })}>
            <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
              <path d="M0 -6 C-3 -8 -6.6 -8 -9 -7 L-9 7 C-6.6 6 -3 6 0 8 C3 6 6.6 6 9 7 L9 -7 C6.6 -8 3 -8 0 -6 Z M0 -6 L0 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
            </svg>
            Crônica
          </button>
        </div>
      </div>
      {crownMode && <RealmDock bus={bus} polity={p} detail={d} />}
    </aside>
  );
}
