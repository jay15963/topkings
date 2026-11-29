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
import { POLITY_STAGE_INDEX, POLITY_STAGE_LABEL, SIM_CELL_KM_Y, type PolityDetail, type PolityId, type PolityInfo } from "@/game/sim/types";
import Flag from "./flags/Flag";
import { EventGlyph } from "./eventGlyphs";
import { haptic, prefersReducedMotion } from "./hudStore";
import { attachSimHud, fmtAge, fmtPeople, fmtYear, useSimState, useSimWorld } from "./simHud";
import styles from "./CivCard.module.css";

export interface CivCardProps {
  bus: Bus;
  sim: SimClient;
}

const REFRESH_MS = 2500;
const FLY_WIDTH_KM = 2200;

/** Approximate area of `cells` sim cells around latitude `lat`, km². */
function areaKm2(cells: number, lat: number): number {
  return cells * SIM_CELL_KM_Y * SIM_CELL_KM_Y * Math.max(0.05, Math.cos((lat * Math.PI) / 180));
}

function fmtArea(km2: number): string {
  if (km2 >= 1e6) return `${(km2 / 1e6).toFixed(1).replace(".", ",")} milhão de km²`.replace("milhão", km2 >= 2e6 ? "milhões" : "milhão");
  if (km2 >= 1e4) return `${Math.round(km2 / 1e3)} mil km²`;
  return `${Math.round(km2 / 100) * 100} km²`;
}

export default function CivCard({ bus, sim }: CivCardProps) {
  const store = useMemo(() => attachSimHud(bus), [bus]);
  useSimState(store);
  useSimWorld(store);
  const [id, setId] = useState<PolityId>(0);
  const [shownId, setShownId] = useState<PolityId>(0);
  const [closing, setClosing] = useState(false);
  const [detail, setDetail] = useState<PolityDetail | null>(null);
  const closeTimer = useRef(0);
  const idRef = useRef(0);

  // Map taps → what is there → open (or close) the card.
  useEffect(
    () =>
      bus.on("mapTap", ({ lon, lat }) => {
        if (store.onboarding || store.ended || !sim.ready) return;
        void sim.query({ kind: "at", lon, lat }).then((r) => {
          if (r.kind !== "at") return;
          const owner = r.hit.owner || r.hit.bandId;
          if (owner) bus.emit("civSelect", { polityId: owner });
          else if (idRef.current) bus.emit("civSelect", { polityId: 0 });
        });
      }),
    [bus, sim, store],
  );

  useEffect(
    () =>
      bus.on("civSelect", ({ polityId }) => {
        window.clearTimeout(closeTimer.current);
        if (polityId) {
          if (polityId !== idRef.current) {
            bus.emit("sfx", { name: idRef.current ? "rustle" : "open" });
            haptic(8);
          }
          idRef.current = polityId;
          setId(polityId);
          setShownId(polityId);
          setClosing(false);
        } else if (idRef.current) {
          idRef.current = 0;
          bus.emit("sfx", { name: "close" });
          setId(0);
          setClosing(true);
          closeTimer.current = window.setTimeout(
            () => {
              setShownId(0);
              setClosing(false);
              setDetail(null);
            },
            prefersReducedMotion() ? 0 : 320,
          );
        }
      }),
    [bus],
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

  if (!shownId) return null;
  const live: PolityInfo | undefined = store.polity(shownId);
  const p: PolityInfo | undefined = live ?? (detail?.polity.id === shownId ? detail.polity : undefined);
  if (!p) return null;
  const d = detail?.polity.id === shownId ? detail : null;
  const mine = store.follow.lineageId !== 0 && p.lineageId === store.follow.lineageId;
  const capital = d?.cities.find((c) => c.id === p.capitalId)?.name ?? d?.cities[0]?.name ?? "";
  const stageIdx = POLITY_STAGE_INDEX[p.stage] ?? 0;
  const people = [d?.culture?.name, d?.language ? `fala ${d.language.name}` : ""].filter(Boolean).join(" · ");
  const parent = d?.ancestry && d.ancestry.length > 1 ? d.ancestry[1] : null;
  const recent = (d?.eventIds ?? [])
    .map((eid) => store.byId.get(eid))
    .filter((e): e is NonNullable<typeof e> => !!e)
    .slice(0, 3);
  const age = Math.max(0, store.day - p.bornDay);
  const [r, g, b] = p.color;

  return (
    <aside
      className={styles.root}
      data-closing={closing || undefined}
      data-beside={store.chronicleOpen || undefined}
      aria-label={`Ficha: ${p.name}`}
      style={{ pointerEvents: "auto", ["--civ" as string]: `rgb(${r},${g},${b})` }}
      key={shownId}
    >
      <span className={styles.paper} aria-hidden />
      <span className={styles.wash} aria-hidden />
      {mine && <span className={styles.ribbon}>Sua linhagem</span>}
      <button type="button" className={styles.close} onClick={close} aria-label="Fechar a ficha">
        <svg viewBox="-12 -12 24 24" width="20" height="20" aria-hidden>
          <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </button>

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
            <dd>{fmtPeople(p.pop)}</dd>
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
            onClick={() => bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: FLY_WIDTH_KM })}
          >
            <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
              <path d="M-8 7 C-4 6 2 1 7 -7" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
              <path d="M2 -7 L7 -7 L7 -2" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Ir até lá
          </button>
          <button type="button" className={styles.action} onClick={() => bus.emit("chronicleToggle", { open: true, eventId: d?.eventIds[0] })}>
            <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
              <path d="M0 -6 C-3 -8 -6.6 -8 -9 -7 L-9 7 C-6.6 6 -3 6 0 8 C3 6 6.6 6 9 7 L9 -7 C6.6 -8 3 -8 0 -6 Z M0 -6 L0 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
            </svg>
            Crônica
          </button>
        </div>
      </div>
    </aside>
  );
}
