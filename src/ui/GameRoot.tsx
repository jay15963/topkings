"use client";

/**
 * Orchestrates the M0 game: loads the world, owns the single frame loop, and wires
 * time ↔ renderer ↔ audio ↔ HUD through the Bus. Modules never import each other directly
 * except through the contracts in src/game/core.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Bus } from "@/game/core/bus";
import { AudioEngine } from "@/game/audio/AudioEngine";
import { startClockFromQuery, TimeController } from "@/game/time/TimeController";
import type { Speed } from "@/game/core/types";
import { WorldRenderer } from "@/game/render/WorldRenderer";
import { loadWorld, type WorldData } from "@/game/world/WorldData";
import { OmenScheduler } from "@/game/demo/omens";
import { arrivalSfx, noticeForEvent, sfxForEvent, SfxGate, type FollowContext } from "@/game/demo/simEvents";
import { SimClient } from "@/game/sim/SimClient";
import { BIRTH_EVENT_TYPES, SILENCE_DAY, SIM_CELLS, SIM_H, SIM_W, type SimSnapshot } from "@/game/sim/types";
import { NOTICE_CATEGORIES } from "@/game/time/TimeController";
import { BASE_PATH } from "@/game/core/paths";
import { registerServiceWorker } from "@/game/pwa/registerSW";
import TitleScreen from "./TitleScreen";
import Astrolabe from "./hud/Astrolabe";
import TopBar from "./hud/TopBar";
import NoticeStack from "./hud/NoticeStack";
import Chronicle from "./hud/Chronicle";
import CivCard from "./hud/CivCard";
import MapModeToggle from "./hud/MapModeToggle";
import FollowOnboarding from "./hud/FollowOnboarding";
import Year0Screen from "./hud/Year0Screen";
import CrownHud from "./hud/crown/CrownHud";
import { exposeDebugHandle } from "./hud/hudStore";
import { attachSimHud } from "./hud/simHud";
import { capitalizePeopleNames, rememberArrivalPeople } from "./hud/peopleNames";
import styles from "./GameRoot.module.css";

type Phase = "loading" | "title" | "leaving" | "playing";

interface Core {
  bus: Bus;
  time: TimeController;
  audio: AudioEngine;
  sim: SimClient;
  /** ?sim=0 disables the worker (render-only screenshots). */
  simEnabled: boolean;
}

/** Real seconds of the Silêncio sweep (GDD §8: "uma linha de luz branca varre o globo em ~30 s"). */
const SILENCE_SWEEP_SECONDS = 30;
/** Real ms the clock waits for the worker's first snapshot before running free (a broken worker must not freeze the game). */
const SIM_READY_HOLD_MS = 10 * 60 * 1000;

/** Real seconds between two "reveal" sounds (the cloud sea opening, GDD §9 "com som de vento e papel"). */
const REVEAL_GAP_S = 2;
/** Newly explored area (in equator-cell equivalents) below which an opening stays silent… */
const REVEAL_MIN_CELLS = 4;
/** …and at which the sound reaches its fullest gust (~a whole region opening at once). */
const REVEAL_FULL_CELLS = 3000;

/**
 * Watches SimSnapshot.fog (explored mask, sent only when it changed) and measures how much of the
 * cloud sea just opened: Σ max(0, new − old)/255 weighted by cos(lat) (cells shrink toward the poles).
 * Only openings count — a follow change or leaving "Revelar o mundo" shrinks the mask silently.
 */
class RevealMeter {
  private prev: Uint8Array | null = null;
  private pending = 0;
  private lastAt = -Infinity;
  private readonly rowW = new Float32Array(SIM_H);

  constructor() {
    for (let y = 0; y < SIM_H; y++) this.rowW[y] = Math.cos((((y + 0.5) / SIM_H) * 2 - 1) * (Math.PI / 2));
  }

  /** Fold a new mask in (copied: the buffer goes back to the worker's pool). */
  feed(fog: Uint8Array): void {
    if (fog.length !== SIM_CELLS) return;
    const prev = this.prev;
    if (!prev) {
      // First mask seen: everything already explored counts as opening (the follow just began).
      this.prev = fog.slice();
      let sum = 0;
      for (let y = 0; y < SIM_H; y++) {
        let row = 0;
        for (let i = y * SIM_W, e = i + SIM_W; i < e; i++) row += fog[i];
        sum += row * this.rowW[y];
      }
      this.pending += sum / 255;
      return;
    }
    let sum = 0;
    for (let y = 0; y < SIM_H; y++) {
      let row = 0;
      for (let i = y * SIM_W, e = i + SIM_W; i < e; i++) {
        const d = fog[i] - prev[i];
        if (d > 0) row += d;
      }
      sum += row * this.rowW[y];
    }
    prev.set(fog);
    this.pending += sum / 255;
  }

  /** Returns the sound's amount 0..1 when one is due now, else null. */
  take(nowS: number): number | null {
    if (nowS - this.lastAt < REVEAL_GAP_S || this.pending < REVEAL_MIN_CELLS) return null;
    const a = Math.log(this.pending / REVEAL_MIN_CELLS) / Math.log(REVEAL_FULL_CELLS / REVEAL_MIN_CELLS);
    this.pending = 0;
    this.lastAt = nowS;
    return Math.max(0, Math.min(1, a));
  }
}

/**
 * M2a "A Coroa" view state derived from a snapshot (docs/M2-SPEC.md §8): the player's realm, whether
 * one of its armies is fighting (GDD §2 "vel. máx. 1 durante a batalha") and how hard the war is
 * (music: "guerra adensa percussão").
 */
function crownView(s: SimSnapshot): { player: number; fighting: boolean; war: number } {
  const d = s.dynasty;
  const player = d && d.status === "ruling" ? d.polityId : 0;
  if (!player) return { player: 0, fighting: false, war: 0 };
  let fighting = false;
  for (const b of s.battles ?? [])
    if (b.state === "fighting" && (b.attacker.polityIds.includes(player) || b.defender.polityIds.includes(player))) fighting = true;
  let war = 0;
  for (const w of s.wars ?? []) {
    const weary = w.attackers.includes(player) ? w.weariness[0] : w.defenders.includes(player) ? w.weariness[1] : -1;
    if (weary >= 0) war = Math.max(war, 0.5 + 0.5 * weary);
  }
  return { player, fighting, war };
}

/** World seed: ?seed=A7F3, else a fresh 4-hex seed (main-thread randomness is fine: the sim only sees the text). */
function readSeed(q: URLSearchParams | null): string {
  const s = q?.get("seed");
  if (s && /^[0-9A-Za-z]{1,12}$/.test(s)) return s.toUpperCase();
  const a = new Uint16Array(1);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(a);
  else a[0] = 0xa7f3;
  return a[0].toString(16).toUpperCase().padStart(4, "0");
}

/**
 * Start-up URL params (harmless in production; used by screenshots and tests):
 * - `?skip=1` jumps straight into the map;
 * - `?run=1` starts the clock running at speed 1 (the game otherwise opens paused);
 * - `?speed=N` (1..5) sets the starting speed (with or without run);
 * - `?day=N` starts the calendar on game day N (the HUD date and the renderer's sun/seasons follow).
 */
interface StartParams {
  skip: boolean;
  run: boolean;
  speed: Speed | null;
  day: number | null;
}

function readStartParams(): StartParams {
  if (typeof window === "undefined") return { skip: false, run: false, speed: null, day: null };
  const q = new URLSearchParams(window.location.search);
  const dayRaw = q.get("day");
  const day = dayRaw !== null && dayRaw !== "" && Number.isFinite(Number(dayRaw)) ? Math.max(0, Number(dayRaw)) : null;
  const { run, speed } = startClockFromQuery(q);
  return { skip: q.has("skip"), run, speed, day };
}

function useCore(): Core {
  // Lazy state initialiser: created once per mount, stable across renders.
  const [core] = useState<Core>(() => {
    const bus = new Bus();
    const time = new TimeController(bus);
    const { day, speed } = readStartParams();
    if (day !== null) time.setDay(day);
    if (speed !== null) time.setSpeed(speed, false);
    const q = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const sim = new SimClient({ seed: readSeed(q), basePath: BASE_PATH, startDay: day ?? 0 });
    const simEnabled = q?.get("sim") !== "0";
    // Subscribe the HUD store now, so Chronicle events that arrive behind the title screen are kept.
    attachSimHud(bus);
    // History ends at the Silêncio (Year 0): the clock stops there and the ending takes over.
    if (simEnabled) time.setEndDay(SILENCE_DAY);
    return { bus, time, audio: new AudioEngine(), sim, simEnabled };
  });
  return core;
}

async function enterFullscreenLandscape(): Promise<void> {
  try {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
  } catch {
    /* iOS Safari and some embeds refuse; the PWA install covers it. */
  }
  try {
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await orientation.lock?.("landscape");
  } catch {
    /* Not supported (iOS) or not fullscreen. */
  }
}

export default function GameRoot() {
  const { bus, time, audio, sim, simEnabled } = useCore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WorldRenderer | null>(null);
  /** The ending's auto pause is announced by the Silêncio choir, not the wax seal. */
  const quietPauseRef = useRef(false);
  /** A follow choice made before the worker was ready (0 = "Escolher por mim"); applied on ready. */
  const pendingFollow = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [progress, setProgress] = useState(0);
  const [portrait, setPortrait] = useState(false);

  // Debug: ?skip=1 jumps straight into the map, ?run=1 starts unpaused (see readStartParams).
  const [start] = useState(readStartParams);
  const skipTitle = start.skip;

  // Load the world and create the renderer behind the title screen.
  useEffect(() => {
    let cancelled = false;
    let renderer: WorldRenderer | null = null;
    let omens: OmenScheduler | null = null;
    let raf = 0;
    let last = performance.now();
    let sceneTimer = 0;
    let followLineage = 0;
    let followPolity = 0;
    const follow = { lineage: 0, capitals: [] as { lon: number; lat: number }[] };
    const followCtx: FollowContext = follow;
    const sfxGate = new SfxGate();
    const revealMeter = new RevealMeter();
    let silenceT = -1;
    // M2a: player realm (0 = M1 spectator mode), war intensity for the music, battle in progress.
    let crown = { player: 0, fighting: false, war: 0 };
    // Dev/screenshots: ?silencehold=0.45 freezes the Silêncio sweep at that point (never reaches the end).
    const holdRaw = Number(new URLSearchParams(window.location.search).get("silencehold") ?? "");
    const silenceHold = process.env.NODE_ENV !== "production" && holdRaw > 0 && holdRaw < 1 ? holdRaw : 1;
    const offSim: (() => void)[] = [];

    loadWorld((p) => !cancelled && setProgress(p)).then((world: WorldData) => {
      if (cancelled || !canvasRef.current) return;
      renderer = new WorldRenderer(canvasRef.current, world, {
        onTwoFingerTap: () => time.togglePause("user"),
        onBandChange: (band, previous) => bus.emit("bandChange", { band, previous }),
        onCamera: (camera) => bus.emit("camera", camera),
        onTap: (lon, lat, clientX, clientY, unitId) => bus.emit("mapTap", { lon, lat, clientX, clientY, unitId }),
        onSnapshotRelease: (s) => sim.release(s),
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
      rendererRef.current = renderer;
      // M0 demo omens only when the sim is off: with the worker running every notice is a real event.
      if (!simEnabled) omens = new OmenScheduler(bus, time, world.nascentes);

      // ---- M1: the simulation worker (docs/M1-SPEC.md §3, §5) ----
      offSim.push(
        sim.onReady((m) => {
          renderer?.setSimStatic(m.static);
          bus.emit("simReady", m.static);
          if (pendingFollow.current !== null) {
            const id = pendingFollow.current || m.static.followCandidates[0]?.polityId || 0;
            pendingFollow.current = null;
            if (id) sim.setFollow(id);
          }
        }),
        sim.onSnapshot((s) => {
          // Read the one-shot lists first: pushSimSnapshot may merge an unseen predecessor's events
          // into s, and those were already routed when that snapshot arrived.
          const events = s.events;
          const transfers = s.transfers;
          if (s.fog) revealMeter.feed(s.fog);
          renderer?.pushSimSnapshot(s);
          if (s.follow.polityId !== followPolity || s.follow.lineageId !== followLineage) {
            followPolity = s.follow.polityId;
            followLineage = s.follow.lineageId;
            renderer?.setSimView({ followPolity, followLineage });
            const p = s.polities.find((x) => x.id === followPolity);
            bus.emit("followChanged", { polityId: followPolity, lineageId: followLineage, name: p?.name ?? "" });
          }
          follow.lineage = followLineage;
          if (events.length) {
            // Only needed to route events: refresh the lineage's capitals when some arrived.
            follow.capitals.length = 0;
            if (followLineage)
              for (const p of s.polities)
                if (p.lineageId === followLineage) follow.capitals.push({ lon: p.capitalLon, lat: p.capitalLat });
          }
          bus.emit("simSnapshot", s);
          const nowS = performance.now() / 1000;
          rememberArrivalPeople(s.arrivals);
          for (const e of events) {
            capitalizePeopleNames(e);
            bus.emit("chronicleEvent", e);
            if (BIRTH_EVENT_TYPES.includes(e.type)) bus.emit("civBorn", e);
            const sfx = sfxForEvent(e, followCtx);
            if (sfx && sfxGate.allow(nowS, e, followCtx)) audio.play(sfx);
            else if (!sfx) {
              const extra = arrivalSfx(e, followCtx);
              if (extra) audio.playExtra(extra);
            }
            const n = noticeForEvent(e, followCtx);
            if (n) time.report(n);
          }
          for (const t of transfers) bus.emit("transfer", t);
          // ---- M2a: the crown (docs/M2-SPEC.md §8) ----
          const cv = crownView(s);
          if (cv.player !== crown.player) {
            renderer?.setSimView({ playerPolity: cv.player });
            // Exact auto-pause only once the player governs (M1 spectator mode keeps its behaviour).
            sim.setBreakpoints(cv.player ? NOTICE_CATEGORIES.filter((c) => time.lawFor(c) === "pause") : []);
          }
          if (cv.fighting !== crown.fighting) time.setSpeedCap(cv.fighting ? 1 : null);
          crown = cv;
          for (const a of s.alerts ?? []) {
            bus.emit("warAlert", a);
            time.report({
              category: a.category,
              title: a.title,
              body: a.body,
              lon: a.lon,
              lat: a.lat,
              sourceKey: `war:${a.kind}:${a.armyId || a.siegeId || a.battleId}`,
              kind: a.kind,
            });
            if (a.kind === "battleStarted" && a.battleId) bus.emit("battleOpen", { battleId: a.battleId });
            if ((a.kind === "siegeStarted" || a.kind === "besieged") && a.siegeId) bus.emit("siegeOpen", { siegeId: a.siegeId });
          }
          // The cloud sea opening: wind and paper, at most every REVEAL_GAP_S, sized by the opening.
          const reveal = revealMeter.take(nowS);
          if (reveal !== null && silenceT === -1) audio.play("reveal", { amount: reveal });
        }),
        // M2a breakpoints: the worker stopped exactly on the day of a pausing event. If that pause
        // happened, bring the clock (which may have run ≤ MAX_LEAD_DAYS ahead) back to that day.
        sim.onHalted(({ day }) => {
          if (time.state.paused) time.rewindTo(day + 1);
          sim.haltAck(day);
        }),
        sim.onOrderResult((r) => bus.emit("orderResult", r)),
        time.onLawsChange(() => {
          if (crown.player) sim.setBreakpoints(NOTICE_CATEGORIES.filter((c) => time.lawFor(c) === "pause"));
        }),
        sim.onLag(({ lagDays }) =>
          bus.emit("simLag", { lagDays, effectiveDaysPerSecond: time.state.effectiveDaysPerSecond }),
        ),
        sim.onEnded(() => {
          quietPauseRef.current = true;
          time.pause("auto");
          quietPauseRef.current = false;
          silenceT = 0;
          bus.emit("silence", { phase: "begin", t: 0 });
          audio.play("silence");
        }),
      );
      if (simEnabled) {
        // Until the worker's first snapshot the clock waits (with ?day= the worker fast-forwards
        // history first); afterwards SimClient keeps it at most MAX_LEAD_DAYS ahead.
        const holdUntil = performance.now() + SIM_READY_HOLD_MS;
        time.setThrottle((days) => (!sim.ready && !sim.fatal && performance.now() < holdUntil ? 0 : sim.throttle(days)));
        sim.start();
      }
      setPhase(skipTitle ? "playing" : "title");
      if (start.run) time.resume("user");

      const frame = (now: number) => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        time.update(dt);
        sim.advanceTo(time.state.day);
        if (silenceT >= 0) {
          silenceT = Math.min(silenceHold, silenceT + dt / SILENCE_SWEEP_SECONDS);
          renderer!.setSimView({ silence: silenceT });
          bus.emit("silence", { phase: silenceT < 1 ? "sweep" : "end", t: silenceT });
          if (silenceT >= 1) silenceT = -2;
        }
        renderer!.update(dt, time.state);
        sceneTimer += dt;
        if (sceneTimer > 0.1) {
          sceneTimer = 0;
          const s = renderer!.getSceneStats();
          const t = time.state;
          audio.setScene({
            paused: t.paused,
            speed: t.speed,
            band: s.camera.band,
            widthKm: s.camera.widthKm,
            seaFraction: s.seaFraction,
            nightFraction: s.nightFraction,
            mountainFraction: s.mountainFraction,
            lacuna: sim.latest?.clock.lacuna ?? 0,
            silence: silenceT >= 0 ? silenceT : silenceT === -2 ? 1 : undefined,
            war: crown.war,
            battle: crown.fighting ? 1 : 0,
          });
        }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      offSim.forEach((off) => off());
      time.setThrottle(null);
      sim.dispose();
      omens?.dispose();
      renderer?.dispose();
      rendererRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sound routing: the only place that maps game events to one-shot sounds.
  useEffect(() => {
    const offs = [
      bus.on("pauseChange", ({ paused, reason }) => {
        // Menu pauses are announced by the menu's own open/close sounds.
        if (reason === "visibility" || reason === "orientation" || reason === "menu") return;
        if (paused && quietPauseRef.current) return;
        audio.play(paused ? (reason === "auto" ? "seal" : "pause") : "resume");
      }),
      bus.on("speedChange", ({ speed }) => audio.play("speed", { speed })),
      bus.on("notice", (n) => {
        if (!n.paused) audio.play("notice");
      }),
      bus.on("bandChange", () => audio.play("rustle")),
      bus.on("sfx", ({ name, speed }) => audio.play(name, { speed })),
      bus.on("flyTo", ({ lon, lat, widthKm }) => {
        rendererRef.current?.flyTo(lon, lat, widthKm);
        audio.play("flyTo");
      }),
      bus.on("followChanged", ({ polityId }) => {
        if (polityId) audio.play("follow");
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, audio]);

  // M1 view requests → worker + renderer feed.
  useEffect(() => {
    const offs = [
      bus.on("followBand", ({ polityId }) => {
        if (!sim.ready) {
          pendingFollow.current = polityId;
          return;
        }
        const id = polityId || sim.static?.followCandidates[0]?.polityId || 0;
        if (id) {
          sim.setFollow(id);
          // M2a: the followed band becomes the player's dynasty (GDD §0 "M1 sem dinastia": "Na M2 o
          // bando acompanhado vira a dinastia"). Rejected harmlessly by the stub crown.
          void sim.order({ kind: "foundDynasty", polityId: id });
        }
      }),
      // ---- M2a ----
      bus.on("order", ({ order }) => void sim.order(order)),
      bus.on("armySelect", ({ armyId }) => rendererRef.current?.setSimView({ selectedArmy: armyId })),
      bus.on("routePreview", ({ plan }) => rendererRef.current?.setSimView({ routePreview: plan })),
      bus.on("revealWorld", ({ reveal }) => {
        sim.setReveal(reveal);
        rendererRef.current?.setSimView({ reveal });
      }),
      bus.on("mapMode", ({ mode }) => {
        sim.setView({ wantCulture: mode === "culturas" });
        rendererRef.current?.setSimView({ mapMode: mode });
      }),
      bus.on("civSelect", ({ polityId }) => rendererRef.current?.setSimView({ selectedPolity: polityId })),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, sim]);

  // Pause when hidden; resize; portrait guard.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        time.pause("visibility");
        audio.suspend();
      } else {
        audio.resume();
      }
    };
    const onResize = () => {
      rendererRef.current?.resize();
      const isPortrait = window.innerHeight > window.innerWidth && window.innerWidth < 900;
      setPortrait(isPortrait);
      if (isPortrait) time.pause("orientation");
    };
    onResize();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, [time, audio]);

  // Dev handle: window.__topkings.{time,bus,resume,pause} (stripped in production).
  useEffect(
    () =>
      exposeDebugHandle({
        bus,
        time,
        resume: () => time.resume("user"),
        pause: () => time.pause("user"),
        setDay: (day: number) => time.setDay(day),
        sim,
      }),
    [bus, time, sim],
  );

  // Persist storage for the installed PWA (iOS evicts non-persisted sites after 7 days idle).
  useEffect(() => {
    navigator.storage?.persist?.().catch(() => {});
    registerServiceWorker();
  }, []);

  const onStart = useCallback(async () => {
    setPhase("leaving");
    await audio.unlock();
    audio.play("awaken");
    void enterFullscreenLandscape();
    window.setTimeout(() => {
      setPhase("playing");
      time.setSpeed(3);
    }, 1600);
  }, [audio, time]);

  // Skipped title: unlock audio on the first interaction anyway.
  useEffect(() => {
    if (!skipTitle) return;
    const unlock = () => void audio.unlock();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, [skipTitle, audio]);

  return (
    <div className={styles.root}>
      <canvas ref={canvasRef} className={styles.canvas} />
      {phase === "playing" && (
        <div className={styles.hud}>
          <TopBar bus={bus} time={time} audio={audio} />
          <NoticeStack bus={bus} time={time} />
          <Astrolabe bus={bus} time={time} />
          <MapModeToggle bus={bus} />
          <Chronicle bus={bus} time={time} sim={sim} />
          <CivCard bus={bus} sim={sim} />
          <FollowOnboarding bus={bus} sim={sim} />
          <Year0Screen bus={bus} sim={sim} />
          <CrownHud bus={bus} sim={sim} time={time} />
        </div>
      )}
      {phase !== "playing" && (
        <TitleScreen progress={progress} ready={phase === "title"} leaving={phase === "leaving"} onStart={onStart} />
      )}
      {portrait && (
        <div className={styles.rotate}>
          <div className={styles.rotateIcon} aria-hidden />
          <p>Gire o aparelho</p>
        </div>
      )}
    </div>
  );
}
