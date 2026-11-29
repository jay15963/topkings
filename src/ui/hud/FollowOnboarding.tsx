"use client";
/**
 * ui-audio (docs/M1-SPEC.md §6, GDD §0 "M1 sem dinastia"): "Escolha um bando para acompanhar".
 * An illuminated banner under the date plate, shown after the sim is ready until a band is followed.
 * Tap a camp on the map (bus "mapTap" → sim.query "at" → bandId) or one of the suggested bands, then
 * confirm; "Escolher por mim" picks the most fertile (bus "followBand" with polityId 0). GameRoot
 * plays the "follow" sound on "followChanged". `?follow=auto` (screenshots) picks at once.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { PolityId } from "@/game/sim/types";
import { haptic, prefersReducedMotion } from "./hudStore";
import { attachSimHud, useSimState } from "./simHud";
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
  const [readyAt, setReadyAt] = useState(() => (sim.ready ? 1 : 0));
  // `?follow=auto` (screenshots, demos) never shows the charter: it would only flash and leave.
  const [auto] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("follow") === "auto");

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
      // Keep the chosen row on the charter while it rolls away (no re-render of its contents).
      bus.emit("followBand", { polityId });
    },
    [bus],
  );

  if (!ready || gone || store.ended || auto) return null;

  return (
    <div className={styles.root} data-leaving={leaving || undefined} data-beside={store.chronicleOpen || undefined} role="dialog" aria-label="Escolha um bando para acompanhar">
      <div className={styles.banner} style={{ pointerEvents: "auto" }}>
        <span className={styles.paper} aria-hidden />
        <span className={styles.flourish} aria-hidden>
          <svg viewBox="-30 -10 60 20" width="90" height="30">
            <path d="M-28 0 C-18 -8 -8 8 0 0 C8 -8 18 8 28 0" fill="none" stroke="#8a6421" strokeWidth={1.2} />
            <circle r={2.6} fill="#d4a94a" stroke="#4d360f" strokeWidth={0.6} />
          </svg>
        </span>
        <h2 className={styles.title}>Escolha um bando para acompanhar</h2>
        <p className={styles.hint}>
          Toque num acampamento no mapa. A névoa de gesso se abre por onde a linhagem dele passar.
        </p>

        {pick ? (
          <div className={styles.confirm} key={pick.polityId}>
            <span className={styles.confirmText}>
              Acompanhar <strong>{pick.name}</strong>?
            </span>
            <button type="button" className={styles.primary} onClick={() => follow(pick.polityId)}>
              Acompanhar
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
          </div>
        )}
      </div>
    </div>
  );
}
