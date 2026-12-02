"use client";

/**
 * "Nasce um povo" (docs/M2-SPEC.md §9.1, GDD §0/§5): the first great moment of a dynasty. When the
 * chosen band becomes the player's house (DynastyInfo.status "choosing"), the world dims and an
 * illuminated sheet unfolds: the people's name in large capitals with a gold initial, its standard
 * painting itself stroke by stroke, a line of its tongue, and three house names as wax seals. Tapping
 * a seal presses it (horn fanfare + wax stamp, sound `dynasty`) and sends `nameHouse`; the chosen name
 * is stamped in gold, the first ruler is named, and the sheet rolls away. The clock stays paused
 * while the sheet is open (silent "menu" pause; resumed after if it was running).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { TimeController } from "@/game/time/TimeController";
import type { LanguageInfo, PolityInfo } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic, prefersReducedMotion } from "../hudStore";
import { attachSimHud, useSimState, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData } from "./crownStore";
import { ageYears, rulerTitle } from "./format";
import { createdHouse } from "../create/civStore";
import styles from "./Ceremony.module.css";

export interface CeremonyProps {
  bus: Bus;
  store: CrownStore;
  sim: SimClient;
  time: TimeController;
}

/** How long the stamped finale stays before the sheet rolls away (ms). */
const FINALE_MS = 3200;
const LEAVE_MS = 650;

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** The seal's emblem: the house's initial embossed in the wax, inside a ring of dots. */
function Seal({ letter, index }: { letter: string; index: number }) {
  const dots = Array.from({ length: 14 }, (_, i) => {
    const a = (i / 14) * Math.PI * 2;
    return <circle key={i} cx={Math.cos(a) * 15.5} cy={Math.sin(a) * 15.5} r={0.9} fill="#5a120a" opacity={0.55} />;
  });
  // Each seal's rim is a little different (hand-poured wax).
  const wob = [0.6, -0.9, 0.4][index % 3];
  return (
    <svg viewBox="-24 -24 48 48" className={styles.sealSvg} aria-hidden>
      <defs>
        <radialGradient id={`wax${index}`} cx="0.38" cy="0.32" r="0.8">
          <stop offset="0" stopColor="#e2543a" />
          <stop offset="0.55" stopColor="#a8241a" />
          <stop offset="1" stopColor="#5e0d08" />
        </radialGradient>
      </defs>
      <path
        d={`M0 -22 C9 -${22 + wob} 15 -17 19 -11 C23 -4 ${22 + wob} 5 18 12 C14 19 6 ${22 - wob} -2 22 C-10 22 -17 18 -20 11 C-23 4 -${22 - wob} -6 -18 -13 C-14 -19 -8 -22 0 -22 Z`}
        fill={`url(#wax${index})`}
      />
      <circle r={17.5} fill="none" stroke="#5a120a" strokeWidth={1.2} opacity={0.6} />
      {dots}
      <text y={6.5} textAnchor="middle" className={styles.sealLetter}>
        {letter}
      </text>
      <ellipse cx={-7} cy={-9} rx={6} ry={3} fill="#ffd2b8" opacity={0.28} transform="rotate(-30 -7 -9)" />
    </svg>
  );
}

export default function Ceremony({ bus, store, sim, time }: CeremonyProps) {
  useCrownData(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimState(hud);
  useSimWorld(hud);
  const d = store.data.dynasty;
  const choosing = !!d && d.status === "choosing" && !store.ceremonyDone;
  const [chosen, setChosen] = useState<number | null>(null);
  const [phase, setPhase] = useState<"closed" | "open" | "finale" | "leaving">("closed");
  const [lang, setLang] = useState<LanguageInfo | null>(null);
  // `?follow=auto` (screenshots, demos, without the fake feed): name the house at once, no sheet.
  const [autoName] = useState(() => {
    if (typeof window === "undefined") return false;
    const q = new URLSearchParams(window.location.search);
    return q.get("follow") === "auto" && !q.get("warfake");
  });
  const resumeRef = useRef(false);
  /** The realm and the three names as they were when the sheet opened (they vanish once named). */
  const [held, setHeld] = useState<{ polity: PolityInfo | null; candidates: string[] }>({ polity: null, candidates: [] });

  const live = d ? (hud.polity(d.polityId) ?? null) : null;
  const watching = choosing || phase !== "closed";
  if (watching && live && live !== held.polity) setHeld({ polity: live, candidates: held.candidates });
  if (watching && d && d.houseCandidates.length && d.houseCandidates.join("|") !== held.candidates.join("|")) setHeld({ polity: held.polity, candidates: d.houseCandidates });
  const p = live ?? held.polity;

  // Open when the dynasty is choosing its name (derived state: set during render, React re-renders at once).
  if (choosing && phase === "closed" && !autoName) {
    setPhase("open");
    setChosen(null);
  }
  // The dynasty left "choosing" without a seal from us (another client, a resumed save): just leave.
  if (phase === "open" && !choosing && chosen === null) setPhase("leaving");

  const autoSent = useRef(false);
  useEffect(() => {
    if (!autoName || !choosing || !d || autoSent.current) return;
    autoSent.current = true;
    void store.submit({ kind: "nameHouse", polityId: d.polityId, index: 0 }, null).then(() => {
      store.ceremonyDone = true;
      store.bumpView();
    });
  }, [autoName, choosing, d, store]);

  // Opening: a silent pause (resumed after if it was running) and the parchment sound.
  useEffect(() => {
    if (phase !== "open" || autoName) return;
    resumeRef.current = !time.state.paused;
    if (resumeRef.current) time.pause("menu");
    bus.emit("sfx", { name: "open" });
  }, [phase, time, bus, autoName]);

  // The tongue's sample words for the language line.
  useEffect(() => {
    if (phase !== "open" || !d?.polityId) return;
    let alive = true;
    void sim
      .query({ kind: "polity", id: d.polityId })
      .then((r) => {
        if (alive && r.kind === "polity") setLang(r.detail?.language ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [phase, d?.polityId, sim]);

  // After the stamp: the finale, then the sheet leaves and the clock resumes.
  useEffect(() => {
    if (phase !== "finale") return;
    const reduced = prefersReducedMotion();
    const t1 = window.setTimeout(() => setPhase("leaving"), reduced ? 1200 : FINALE_MS);
    return () => window.clearTimeout(t1);
  }, [phase]);
  useEffect(() => {
    if (phase !== "leaving") return;
    const t = window.setTimeout(() => {
      setPhase("closed");
      store.ceremonyDone = true;
      store.bumpView();
      if (resumeRef.current && time.pauseReason === "menu") time.resume("menu");
      resumeRef.current = false;
    }, LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [phase, store, time]);

  if (phase === "closed" || !d || !p) return null;

  const candidates = held.candidates;
  const root = cap(p.root || p.shortName);
  const initial = root.slice(0, 1);
  const rest = root.slice(1);
  const sample = lang?.sample?.filter(Boolean) ?? [];
  const tongue = sample.length ? `«${cap(sample[0])}${sample[1] ? ` ${sample[1]}` : ""}, terra de ${root}»` : `«${root}, terra de ${root}»`;
  const house = chosen !== null ? d.houseName || candidates[chosen] || "" : "";
  const ruler = d.ruler;

  const choose = (i: number) => {
    if (chosen !== null) return;
    setChosen(i);
    haptic([14, 50, 26]);
    bus.emit("sfx", { name: "dynasty" });
    void store.submit({ kind: "nameHouse", polityId: d.polityId, index: i }, null).then((r) => {
      if (!r.ok) {
        setChosen(null);
        return;
      }
      window.setTimeout(() => setPhase("finale"), prefersReducedMotion() ? 0 : 900);
    });
  };

  return (
    <div className={styles.root} data-phase={phase} role="dialog" aria-label={`Nasce um povo: ${p.name}`}>
      <div className={styles.veil} aria-hidden />
      <div className={styles.rays} aria-hidden />
      <section className={styles.sheet} style={{ pointerEvents: "auto" }}>
        <span className={styles.paper} aria-hidden />
        <span className={styles.border} aria-hidden />
        <div className={styles.standardCol}>
          {!p.flag.totemic && <div className={styles.pole} aria-hidden />}
          <div className={styles.standard}>
            <Flag spec={p.flag} size={p.flag.totemic ? 132 : 84} animated title={`Estandarte: ${p.name}`} />
            <span className={styles.brush} aria-hidden />
          </div>
          <span className={styles.stageNote}>{p.name}</span>
        </div>
        <div className={styles.main}>
          <p className={styles.kicker}>Nasce um povo</p>
          <h2 className={styles.name}>
            <span className={styles.initial}>{initial}</span>
            <span className={styles.rest}>{rest}</span>
          </h2>
          <p className={styles.tongue}>
            {tongue}
            {lang?.name && <small> — em {lang.name}</small>}
          </p>
          {phase === "open" ? (
            <>
              <p className={styles.ask}>Escolha o nome da sua casa</p>
              <div className={styles.seals} data-chosen={chosen !== null || undefined}>
                {candidates.map((name, i) => (
                  <button
                    key={name + i}
                    type="button"
                    className={styles.seal}
                    data-picked={chosen === i || undefined}
                    data-other={chosen !== null && chosen !== i ? true : undefined}
                    style={{ animationDelay: `${1.5 + i * 0.16}s` }}
                    onClick={() => choose(i)}
                    onPointerEnter={(e) => e.pointerType === "mouse" && bus.emit("sfx", { name: "tick" })}
                  >
                    <Seal letter={name.replace(/^Casa\s+/, "").slice(0, 1)} index={i} />
                    <span className={styles.sealName}>{name}</span>
                    {name === createdHouse() && <span className={styles.sealMine}>a sua criação</span>}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className={styles.finale}>
              <p className={styles.houseStamp}>{house}</p>
              {ruler && (
                <p className={styles.rulerLine}>
                  Governa <strong>{rulerTitle(ruler.name, ruler.ordinal)}</strong>, {ageYears(ruler.bornDay, store.data.day)} anos
                </p>
              )}
              <button type="button" className={styles.go} onClick={() => setPhase("leaving")}>
                Começar
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
