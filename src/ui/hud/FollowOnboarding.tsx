"use client";
/**
 * ui-audio (docs/M2-SPEC.md §9.1, GDD §0): "Escolha seu povo" — the M1 onboarding re-skinned for the
 * dynasty. An illuminated banner shown after the sim is ready until a band is chosen. Tap a camp on
 * the map (bus "mapTap" → sim.query "at" → bandId) or one of the suggested bands, then confirm
 * ("Fundar a casa"); "Escolher por mim" picks the most fertile (bus "followBand" with polityId 0).
 * The first choice founds the dynasty (GameRoot sends `foundDynasty`) and the "Nasce um povo"
 * ceremony follows. "Só assistir" switches to the M1 spectator flow ("Escolha um bando para
 * acompanhar"): the pick is followed with `spectate: true` and no dynasty is founded.
 * `?follow=auto` (screenshots) picks at once.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { PolityId } from "@/game/sim/types";
import { haptic, prefersReducedMotion } from "./hudStore";
import { attachSimHud, useSimState } from "./simHud";
import { attachCrown } from "./crown/crownStore";
import { pendingCiv, takePendingCiv } from "./create/civStore";
import Flag from "./flags/Flag";
import styles from "./FollowOnboarding.module.css";

export interface FollowOnboardingProps {
  bus: Bus;
  sim: SimClient;
}

interface Pick {
  polityId: PolityId;
  name: string;
  lon: number;
  lat: number;
}

const FLY_WIDTH_KM = 1800;
/** Departure duration; matches `depart` in the CSS. */
const DEPART_MS = 700;

export default function FollowOnboarding({ bus, sim }: FollowOnboardingProps) {
  const store = useMemo(() => attachSimHud(bus), [bus]);
  useSimState(store);
  const [pick, setPick] = useState<Pick | null>(null);
  const [gone, setGone] = useState(false);
  /** "Só assistir": the M1 spectator flow (no dynasty). */
  const [watch, setWatch] = useState(false);
  /** Folded into a small seal so the map can be explored first (mobile: the charter covers a lot). */
  const [folded, setFolded] = useState(false);
  const [readyAt, setReadyAt] = useState(() => (sim.ready ? 1 : 0));
  // `?follow=auto` (screenshots, demos) never shows the charter: it would only flash and leave.
  const [auto] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("follow") === "auto");

  /** M5 Passada B: the identity made in "Criar civilização" (null = the normal flow). */
  const [custom] = useState(() => pendingCiv());
  const realmName = custom?.civ.realmName || "seu povo";

  const followed = store.follow.polityId !== 0;
  const ready = readyAt > 0 || store.ready;
  const active = ready && !followed && !gone && !store.ended;
  /** Followed: the banner rolls away (stays mounted for its exit animation). */
  const leaving = followed && !gone;

  useEffect(() => {
    if (sim.ready) return;
    return bus.on("simReady", () => setReadyAt(1));
  }, [bus, sim]);

  // Tell the civ card to leave map taps to us while we are open.
  useEffect(() => {
    store.setOnboarding(active && !leaving);
    return () => store.setOnboarding(false);
  }, [store, active, leaving]);

  // `?follow=auto`: choose at once (screenshots, demos).
  useEffect(() => {
    if (active && auto) bus.emit("followBand", { polityId: 0, auto: true });
  }, [active, auto, bus]);

  // Followed: roll the banner away as one piece. It stays mounted with its contents intact (their
  // staggered entrances are cut short by CSS, see .root[data-leaving]) until the exit ends.
  useEffect(() => {
    if (!followed || gone) return;
    const t = window.setTimeout(() => setGone(true), prefersReducedMotion() || auto ? 0 : DEPART_MS);
    return () => window.clearTimeout(t);
  }, [followed, gone, auto]);

  const candidates = (sim.static?.followCandidates ?? []).slice(0, 4);

  const propose = useCallback(
    (p: Pick, fly: boolean) => {
      setPick(p);
      setFolded(false);
      bus.emit("sfx", { name: "tick" });
      haptic(8);
      if (fly) bus.emit("flyTo", { lon: p.lon, lat: p.lat, widthKm: FLY_WIDTH_KM });
    },
    [bus],
  );

  useEffect(() => {
    if (!active) return;
    return bus.on("mapTap", ({ lon, lat }) => {
      void sim.query({ kind: "at", lon, lat }).then((r) => {
        if (r.kind !== "at") return;
        const id = r.hit.bandId;
        if (!id) {
          bus.emit("sfx", { name: "tick" });
          return;
        }
        const p = store.polity(id);
        const c = sim.static?.followCandidates.find((x) => x.polityId === id);
        propose({ polityId: id, name: p?.name ?? c?.name ?? "um bando", lon: p?.capitalLon ?? c?.lon ?? lon, lat: p?.capitalLat ?? c?.lat ?? lat }, false);
      });
    });
  }, [active, bus, sim, store, propose]);

  const follow = useCallback(
    (polityId: PolityId) => {
      bus.emit("sfx", { name: "tick" });
      haptic([12, 40, 18]);
      attachCrown(bus).spectator = watch;
      // Keep the chosen row on the charter while it rolls away (no re-render of its contents).
      // `spectate` (bus contract addition requested from the lead): follow without founding a dynasty.
      bus.emit("followBand", { polityId, spectate: watch } as { polityId: PolityId });
      // M5 Passada B: the custom identity rides right behind foundDynasty (same day boundary, logged).
      const pc = watch ? null : takePendingCiv();
      if (pc) bus.emit("order", { order: { kind: "customCiv", polityId, civ: pc.civ } });
    },
    [bus, watch],
  );

  // M5 Passada B: "Sortear" start place — the most fertile band, at once.
  const autoCustom = useRef(false);
  useEffect(() => {
    if (!active || auto || autoCustom.current || custom?.place !== "random") return;
    autoCustom.current = true;
    const t = window.setTimeout(() => follow(0), 900);
    return () => window.clearTimeout(t);
  }, [active, auto, custom, follow]);

  const toggleWatch = useCallback(() => {
    bus.emit("sfx", { name: "rustle" });
    setPick(null);
    setWatch((w) => !w);
  }, [bus]);

  const fold = useCallback(
    (f: boolean) => {
      bus.emit("sfx", { name: f ? "close" : "rustle" });
      haptic(8);
      setFolded(f);
    },
    [bus],
  );

  // Esc folds the charter away (desktop); the seal brings it back.
  useEffect(() => {
    if (!active || folded) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && fold(true);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, folded, fold]);

  if (!ready || gone || store.ended || auto) return null;

  if (folded && !leaving)
    return (
      <div className={styles.root} data-folded role="dialog" data-nopause aria-label={watch ? "Escolha um bando para acompanhar" : "Escolha seu povo"}>
        <button type="button" className={styles.unfold} style={{ pointerEvents: "auto" }} onClick={() => fold(false)}>
          <span className={styles.unfoldSeal} aria-hidden>
            <svg viewBox="-12 -12 24 24" width="22" height="22">
              <path d="M-8 7 L0 -7 L8 7 Z" fill="#f6d98a" stroke="#4d360f" strokeWidth={1} strokeLinejoin="round" />
              <path d="M0 -7 L0 7 M-2.4 7 L0 2 L2.4 7" stroke="#4d360f" strokeWidth={0.9} fill="none" />
            </svg>
          </span>
          <span>{watch ? "Escolher um bando" : "Escolha seu povo"}</span>
          <svg viewBox="-12 -12 24 24" width="14" height="14" aria-hidden>
            <path d="M-6 3 L0 -3 L6 3" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    );

  return (
    <div className={styles.root} data-leaving={leaving || undefined} data-beside={store.chronicleOpen || undefined} role="dialog" data-nopause aria-label={watch ? "Escolha um bando para acompanhar" : "Escolha seu povo"} data-watch={watch || undefined}>
      <div className={styles.banner} style={{ pointerEvents: "auto" }}>
        <span className={styles.paper} aria-hidden />
        <button type="button" className={styles.foldBtn} onClick={() => fold(true)} aria-label="Recolher e explorar o mapa" title="Recolher (Esc)">
          <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
            <path d="M-6 -3 L0 3 L6 -3" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <span className={styles.flourish} aria-hidden>
          <svg viewBox="-30 -10 60 20" width="90" height="30">
            <path d="M-28 0 C-18 -8 -8 8 0 0 C8 -8 18 8 28 0" fill="none" stroke="#8a6421" strokeWidth={1.2} />
            <circle r={2.6} fill="#d4a94a" stroke="#4d360f" strokeWidth={0.6} />
          </svg>
        </span>
        {custom && !watch && (
          <span className={styles.customFlag} aria-hidden>
            <Flag spec={custom.civ.flag ?? { division: "plain", tinctures: [1], charge: null, totemic: true }} size={40} animated />
          </span>
        )}
        <h2 className={styles.title} key={watch ? "w" : "p"}>
          {watch ? "Escolha um bando para acompanhar" : custom ? (custom.place === "random" ? `Sorteando onde nasce ${realmName}…` : `Onde nasce ${realmName}?`) : "Escolha seu povo"}
        </h2>
        <p className={styles.hint}>
          {watch
            ? "Só assistir: toque num acampamento. O mar de nuvens se abre por onde a linhagem dele passar."
            : custom
              ? "Toque num acampamento no mapa. Esse bando recebe a bandeira, a cor e os nomes que você criou."
              : "Toque num acampamento no mapa. Esse bando será a sua casa, de geração em geração."}
        </p>

        {pick ? (
          <div className={styles.confirm} key={pick.polityId}>
            <span className={styles.confirmText}>
              {watch ? "Acompanhar" : "Governar"} <strong>{pick.name}</strong>
              {custom && !watch ? (
                <>
                  {" "}
                  como <strong>{realmName}</strong>?
                </>
              ) : (
                "?"
              )}
            </span>
            <button type="button" className={styles.primary} onClick={() => follow(pick.polityId)}>
              {watch ? "Acompanhar" : "Fundar a casa"}
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                bus.emit("sfx", { name: "tick" });
                setPick(null);
              }}
            >
              Outro
            </button>
          </div>
        ) : (
          <div className={styles.row}>
            {candidates.map((c, i) => (
              <button
                key={c.polityId}
                type="button"
                className={styles.candidate}
                style={{ animationDelay: `${0.35 + i * 0.08}s` }}
                onClick={() => propose({ polityId: c.polityId, name: c.name, lon: c.lon, lat: c.lat }, true)}
              >
                <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                  <path d="M-8 7 L0 -7 L8 7 Z" fill="#c9a46a" stroke="#4d360f" strokeWidth={1} strokeLinejoin="round" />
                  <path d="M0 -7 L0 7 M-2.4 7 L0 2 L2.4 7" stroke="#4d360f" strokeWidth={0.9} fill="none" />
                  <path className={styles.smoke} d="M0 -8 C2 -10 -2 -11 0 -13" stroke="#8a6a44" strokeWidth={0.9} fill="none" strokeLinecap="round" />
                </svg>
                {c.name}
              </button>
            ))}
            <button type="button" className={styles.primary} onClick={() => follow(0)} style={{ animationDelay: `${0.35 + candidates.length * 0.08}s` }}>
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                <path d="M0 -10 L2.2 -2.6 L10 0 L2.2 2.6 L0 10 L-2.2 2.6 L-10 0 L-2.2 -2.6 Z" fill="currentColor" />
              </svg>
              Escolher por mim
            </button>
            {!custom && (
            <button type="button" className={styles.secondary} onClick={toggleWatch} style={{ animationDelay: `${0.43 + candidates.length * 0.08}s` }}>
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                {watch ? (
                  <path d="M-7 4 L-7 -2 L0 -8 L7 -2 L7 4 M-9 8 L9 8 M-3 8 L-3 2 L3 2 L3 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
                ) : (
                  <>
                    <path d="M-10 0 C-6 -6 6 -6 10 0 C6 6 -6 6 -10 0 Z" fill="none" stroke="currentColor" strokeWidth={1.6} />
                    <circle r={2.6} fill="currentColor" />
                  </>
                )}
              </svg>
              {watch ? "Governar um povo" : "Só assistir"}
            </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
