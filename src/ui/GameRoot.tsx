"use client";

/**
 * Orchestrates the M0 game: loads the world, owns the single frame loop, and wires
 * time ↔ renderer ↔ audio ↔ HUD through the Bus. Modules never import each other directly
 * except through the contracts in src/game/core.
 */
import { ReachChip } from "./hud/economy/ReachChip";
import FoundPreview from "./hud/crown/FoundPreview";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bus } from "@/game/core/bus";
import { AudioEngine } from "@/game/audio/AudioEngine";
import { m3SfxForEvent } from "@/game/audio/m3Events";
import { startClockFromQuery, TimeController } from "@/game/time/TimeController";
import { SPEED_DAYS_PER_SECOND, type Speed } from "@/game/core/types";
import { WorldRenderer } from "@/game/render/WorldRenderer";
import { loadWorld, type WorldData } from "@/game/world/WorldData";
import { OmenScheduler } from "@/game/demo/omens";
import { arrivalSfx, isFollowedEvent, noticeForEvent, sfxForEvent, SfxGate, type FollowContext } from "@/game/demo/simEvents";
import { SimClient, type SimClientOptions } from "@/game/sim/SimClient";
import { ARMY_FLAG, BIRTH_EVENT_TYPES, SILENCE_DAY, SIM_CELLS, SIM_H, SIM_W, simCellOf, type ChronicleEvent, type SimSnapshot } from "@/game/sim/types";
import { MAX_LEAD_DAYS, MAX_LEAD_DAYS_CONTACT, MAX_LEAD_DAYS_FOCUS } from "@/game/sim/protocol";
import { formatYear } from "@/game/time/calendar";
import { installModalPause } from "./hud/modalPause";
import TapChooser, { routeTap } from "./hud/TapChooser";
import { attachCrown } from "@/ui/hud/crown/crownStore";
import { attachRevolt } from "@/ui/hud/revoltStore";
import { Autosaver, keepAsPrevious, readSave, SAVE_CHRONICLE_MAX, type SaveRecord, type SaveSlot, type SaveSummary, type SaveView } from "@/game/save/autosave";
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
import { CodexLayer } from "./hud/codex/CodexLayer";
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
  /**
   * The options object SimClient was built with. SimClient reads it in start(), so a "Continuar" can
   * still set `restore` (and the saved seed) here before the worker starts (docs/M2-SPEC.md §2.15).
   */
  simOpts: SimClientOptions;
  /** ?sim=0 disables the worker (render-only screenshots). */
  simEnabled: boolean;
}

/** Real seconds of the Silêncio sweep (GDD §8: "uma linha de luz branca varre o globo em ~30 s"). */
const SILENCE_SWEEP_SECONDS = 30;
/** Real ms the clock waits for the worker's first snapshot before running free (a broken worker must not freeze the game). */
/** Seconds without a first snapshot before the "world is slow" notice. */
const SIM_STALL_MS = 45_000;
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
/** Explored-mask value from which a place counts as seen (0 cloud … 255 clear; the rim fades). */
const SEEN_MIN = 64;

/** World-wide events (sky, era, Lume): announced wherever they are placed. */
const GLOBAL_EVENT_TYPES: ReadonlySet<string> = new Set(["lacuna", "minguante", "silence", "elipse", "seculoCalado", "eraOmen", "oracleSilenced", "saara"]);

class RevealMeter {
  private prev: Uint8Array | null = null;
  private pending = 0;
  private lastAt = -Infinity;
  private readonly rowW = new Float32Array(SIM_H);

  constructor() {
    for (let y = 0; y < SIM_H; y++) this.rowW[y] = Math.cos((((y + 0.5) / SIM_H) * 2 - 1) * (Math.PI / 2));
  }

  /**
   * True when the followed lineage can see lon/lat (explored, not under the cloud sea). Before any
   * mask arrives (no follow, spectator) everything counts as seen.
   */
  seenAt(lon: number, lat: number): boolean {
    return !this.prev || this.prev[simCellOf(lon, lat)] >= SEEN_MIN;
  }

  /** True once a mask has arrived (a ruling player's events wait for it). */
  get hasMask(): boolean {
    return this.prev !== null;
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
function crownView(s: SimSnapshot): { player: number; fighting: boolean; war: number; contact: boolean } {
  const d = s.dynasty;
  const player = d && d.status === "ruling" ? d.polityId : 0;
  if (!player) return { player: 0, fighting: false, war: 0, contact: false };
  // §3.5: a player army near a hostile one keeps the clock ≤ MAX_LEAD_DAYS_CONTACT ahead of the worker.
  let contact = false;
  for (const a of s.armies ?? [])
    if (a.polityId === player && a.flags & (ARMY_FLAG.nearHostile | ARMY_FLAG.inBattle | ARMY_FLAG.inEnemyZoc)) {
      contact = true;
      break;
    }
  let fighting = false;
  for (const b of s.battles ?? [])
    if (b.state === "fighting" && (b.attacker.polityIds.includes(player) || b.defender.polityIds.includes(player))) fighting = true;
  let war = 0;
  for (const w of s.wars ?? []) {
    const weary = w.attackers.includes(player) ? w.weariness[0] : w.defenders.includes(player) ? w.weariness[1] : -1;
    if (weary >= 0) war = Math.max(war, 0.5 + 0.5 * weary);
  }
  return { player, fighting, war, contact };
}

/**
 * `?perf=1` (docs/M2-SPEC.md §2.12 "main thread ≤ 1.5 ms/frame for snapshot receipt + uploads"): a
 * small corner readout of the main-thread cost of each snapshot (handler: merges, name cache, HUD
 * routing), the renderer's frame time, fps, lead cap / lag and the last autosave. DOM only, 2 Hz.
 */
class PerfMeter {
  private readonly el: HTMLDivElement;
  private snaps: number[] = [];
  private frames: number[] = [];
  private frameN = 0;
  private acc = 0;
  private lastSave = "—";
  constructor() {
    this.el = document.createElement("div");
    this.el.style.cssText =
      "position:fixed;right:8px;top:8px;z-index:9999;pointer-events:none;font:11px/1.35 ui-monospace,monospace;" +
      "color:#f6e7c1;background:rgba(27,20,16,.78);padding:4px 7px;border-radius:4px;white-space:pre";
    document.body.appendChild(this.el);
  }
  snap(ms: number): void {
    this.snaps.push(ms);
  }
  frame(ms: number): void {
    this.frames.push(ms);
    this.frameN++;
  }
  saved(ms: number, trigger: string, kb: number): void {
    this.lastSave = `${ms.toFixed(0)} ms ${trigger} ${kb.toFixed(0)} KB`;
  }
  tick(dt: number, extra: string): void {
    this.acc += dt;
    if (this.acc < 0.5) return;
    const stat = (a: number[]) => {
      if (!a.length) return "—";
      const s = a.slice().sort((x, y) => x - y);
      const mean = s.reduce((x, y) => x + y, 0) / s.length;
      return `${mean.toFixed(2)} p95 ${s[Math.min(s.length - 1, Math.floor(s.length * 0.95))].toFixed(2)} max ${s[s.length - 1].toFixed(2)}`;
    };
    this.el.textContent =
      `snapshot ${stat(this.snaps)} ms (${this.snaps.length})\n` +
      `frame    ${stat(this.frames)} ms · ${(this.frameN / this.acc).toFixed(0)} fps\n` +
      `${extra}\nsave     ${this.lastSave}`;
    this.snaps = [];
    this.frames = [];
    this.frameN = 0;
    this.acc = 0;
  }
  dispose(): void {
    this.el.remove();
  }
}

/**
 * World seed: ?seed=A7F3 (any 1-12 letters/digits), else a fresh 32-bit seed as 8 hex digits for
 * every new world (main-thread randomness is fine: the sim only sees the text).
 */
function readSeed(q: URLSearchParams | null): string {
  const s = q?.get("seed");
  if (s && /^[0-9A-Za-z]{1,12}$/.test(s)) return s.toUpperCase();
  const a = new Uint32Array(1);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(a);
  else a[0] = (Date.now() ^ (performance.now() * 1000)) >>> 0;
  return (a[0] >>> 0).toString(16).toUpperCase().padStart(8, "0");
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
    const simOpts: SimClientOptions = { seed: readSeed(q), basePath: BASE_PATH, startDay: day ?? 0 };
    const sim = new SimClient(simOpts);
    const simEnabled = q?.get("sim") !== "0";
    // Subscribe the HUD store now, so Chronicle events that arrive behind the title screen are kept.
    attachSimHud(bus);
    // History ends at the Silêncio (Year 0): the clock stops there and the ending takes over.
    if (simEnabled) time.setEndDay(SILENCE_DAY);
    return { bus, time, audio: new AudioEngine(), sim, simOpts, simEnabled };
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
  const { bus, time, audio, sim, simOpts, simEnabled } = useCore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WorldRenderer | null>(null);
  /** The ending's auto pause is announced by the Silêncio choir, not the wax seal. */
  const quietPauseRef = useRef(false);
  /** A follow choice made before the worker was ready (0 = "Escolher por mim"); applied on ready. */
  const pendingFollow = useRef<number | null>(null);
  const pendingSpectate = useRef(false);
  const [phase, setPhase] = useState<Phase>("loading");
  const phaseRef = useRef<Phase>("loading");
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  /** M2a §1.1: the first "Escolha seu povo" choice was made (only it may found the dynasty). */
  const choiceMade = useRef(false);
  /** M2a save/resume: the autosave found at start-up, shown as "Continuar" on the title screen. */
  const [savedGame, setSavedGame] = useState<SaveRecord | null>(null);
  /** A save exists and the title was tapped: "Começar um mundo novo?" asks before anything starts. */
  const [confirmNew, setConfirmNew] = useState(false);
  /** Bumped when the confirmation is dismissed: remounts the title so it accepts taps again. */
  const [titleKey, setTitleKey] = useState(0);
  /** Starts the worker once: fresh, or from `restore` (set by "Continuar" before calling it). */
  const startSimRef = useRef<() => void>(() => {});
  /** performance.now() when the worker was started (0 = not yet): drives the "world did not load" watchdog. */
  const simStartedAt = useRef(0);
  /** The world failed (worker crash) or is taking far too long: shown over the map with "Tentar de novo". */
  const [simTrouble, setSimTrouble] = useState<{ kind: "fatal" | "slow"; detail: string } | null>(null);
  const autosaverRef = useRef<Autosaver | null>(null);
  const resumeRef = useRef<(rec: SaveRecord) => void>(() => {});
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
    // GDD §6f: attached before the first snapshot so no settlement-name delta is missed.
    const revoltStore = attachRevolt(bus);
    const revealMeter = new RevealMeter();
    // Polities the player's realm has met (SimSnapshot.known, sent when present; null = no filter).
    let knownPolities: Set<number> | null = null;
    let silenceT = -1;
    // M2a: player realm (0 = M1 spectator mode), war intensity for the music, battle in progress.
    let crown = { player: 0, fighting: false, war: 0, contact: false };
    // M2a lead caps (§3.5): a unit selected / a route preview open, read every frame.
    let selectedArmy = 0;
    let previewOpen = false;
    let camera: SaveView | null = null;
    let simStarted = false;
    let refollowSent = 0;
    /** A resumed spectator game: the band it followed (the follow is not in the checkpoint). */
    let resumeFollow = 0;
    /** The record "Continuar" resumed (kept aside if the worker cannot restore it). */
    let resumedRec: SaveRecord | null = null;
    /** The recent Chronicle (oldest first), saved with every autosave. */
    const recentEvents: ChronicleEvent[] = [];
    /** A resumed game's saved Chronicle, re-fed to the HUD once it is mounted and the sim answered. */
    let restoreEvents: ChronicleEvent[] | null = null;
    const query = new URLSearchParams(window.location.search);
    const perf = query.get("perf") === "1" ? new PerfMeter() : null;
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
        onTap: (lon, lat, clientX, clientY, unitId, unitIds) => routeTap(bus, lon, lat, clientX, clientY, unitId, unitIds ?? []),
        // §9.3 drag-from-unit: the same as "tap the unit, then tap the destination" (the HUD's tap
        // flow selects it and draws the route preview; OK / a second tap confirms).
        onUnitDrag: (unitId, lon, lat, clientX, clientY, phase) => {
          if (phase !== "end" || !Number.isFinite(lon)) return;
          bus.emit("mapTap", { lon, lat, clientX, clientY, unitId });
          bus.emit("mapTap", { lon, lat, clientX, clientY, unitId: 0 });
        },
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
            const polityId = pendingFollow.current;
            pendingFollow.current = null;
            // Same path as a live choice (founds the dynasty on the first one).
            bus.emit("followBand", { polityId, spectate: pendingSpectate.current });
          }
        }),
        sim.onSnapshot((s) => {
          const t0 = perf ? performance.now() : 0;
          // Read the one-shot lists first: pushSimSnapshot may merge an unseen predecessor's events
          // into s, and those were already routed when that snapshot arrived.
          const events = s.events;
          const transfers = s.transfers;
          if (s.fog) revealMeter.feed(s.fog);
          if (Array.isArray(s.known)) knownPolities = new Set(s.known);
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
            // Nothing the player cannot see is announced (user request 2026-12-04): news from under
            // the cloud sea that does not touch the followed lineage stays out of notices and sounds.
            // Sky and era phenomena are seen by everyone; a realm the player has not met is not named.
            const hidden =
              !followCtx.lineage || GLOBAL_EVENT_TYPES.has(e.type) || isFollowedEvent(e, followCtx)
                ? false
                : !revealMeter.hasMask || !revealMeter.seenAt(e.place.lon, e.place.lat) || (knownPolities !== null && e.actors.some((a) => a > 0 && !knownPolities!.has(a)));
            bus.emit("chronicleEvent", e);
            if (recentEvents.push(e) > 2 * SAVE_CHRONICLE_MAX) recentEvents.splice(0, SAVE_CHRONICLE_MAX);
            if (BIRTH_EVENT_TYPES.includes(e.type)) bus.emit("civBorn", e);
            const m3x = m3SfxForEvent(e, followCtx.lineage);
            const sfx = m3x ? null : sfxForEvent(e, followCtx);
            if (hidden) {
              // Under the clouds: Crônica only, silent.
            } else if (m3x) {
              if (sfxGate.allow(nowS, e, followCtx)) audio.playExtra(m3x);
            } else if (sfx && sfxGate.allow(nowS, e, followCtx)) audio.play(sfx);
            else if (!sfx) {
              const extra = arrivalSfx(e, followCtx);
              if (extra) audio.playExtra(extra);
            }
            const n = hidden ? null : noticeForEvent(e, followCtx);
            // The "Nasce um povo" ceremony already holds the clock (silent pause): its Chronicle
            // notice must not pause a second time when the player presses "Começar".
            if (n && e.type === "dynastyFounded") n.category = "distant";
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
          // GDD §6f: a town of the player's realm entered the yellow / red revolt tier.
          for (const rn of revoltStore.crossings(cv.player)) time.report(rn);
          if (s.dynasty) choiceMade.current = true;
          // A resumed game (the follow is view state, not saved): follow the dynasty's realm again so
          // the onboarding stays closed and the fog / civ card / notices route to the player's lineage.
          const dy = s.dynasty;
          const refollow = dy && dy.status === "ruling" ? dy.polityId : !dy ? resumeFollow : 0;
          if (refollow && s.follow.polityId === 0 && refollowSent !== refollow) {
            refollowSent = refollow;
            sim.setFollow(refollow);
          }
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
            // Battle and siege cards open only on the player's click (the host, the notice), never by
            // themselves (user request 2026-12-04).
          }
          // The cloud sea opening: wind and paper, at most every REVEAL_GAP_S, sized by the opening.
          const reveal = revealMeter.take(nowS);
          if (reveal !== null && silenceT === -1) audio.play("reveal", { amount: reveal });
          perf?.snap(performance.now() - t0);
        }),
        // M2a breakpoints: the worker stopped exactly on the day of a pausing event. If that pause
        // happened, bring the clock (which may have run ≤ MAX_LEAD_DAYS ahead) back to that day.
        sim.onHalted(({ day }) => {
          // The worker simulates days up to floor(clock): clock = day keeps it on the halt day (day + 1 overshot).
          if (time.state.paused) time.rewindTo(day);
          sim.haltAck(day);
        }),
        sim.onOrderResult((r) => bus.emit("orderResult", r)),
        time.onLawsChange(() => {
          if (crown.player) sim.setBreakpoints(NOTICE_CATEGORIES.filter((c) => time.lawFor(c) === "pause"));
        }),
        sim.onLag(({ lagDays }) =>
          bus.emit("simLag", { lagDays, effectiveDaysPerSecond: time.state.effectiveDaysPerSecond }),
        ),
        // "Continuar" could not be resumed (another build / seed): the worker began a fresh world.
        sim.onRestoreFailed((why) => {
          console.warn("[save] resume failed, new world:", why);
          choiceMade.current = false;
          restoreEvents = null;
          // The fresh world has no dynasty: never keep following the saved one (the charter
          // "Escolha seu povo" must open), and set the save aside before an autosave replaces it.
          resumeFollow = 0;
          sim.setFollow(0);
          if (resumedRec) void keepAsPrevious(resumedRec);
          resumedRec = null;
          time.pause("auto");
          attachCrown(bus).say("O jogo salvo não pôde ser aberto nesta versão: começa um mundo novo (o antigo fica guardado)", "gold", 6000);
          time.setDay(0);
        }),
        bus.on("armySelect", ({ armyId }) => {
          selectedArmy = armyId;
        }),
        bus.on("routePreview", ({ plan }) => {
          previewOpen = !!plan;
        }),
        bus.on("camera", (c) => {
          camera = { lon: c.lon, lat: c.lat, widthKm: c.widthKm };
        }),
        sim.onEnded(() => {
          quietPauseRef.current = true;
          time.pause("auto");
          quietPauseRef.current = false;
          silenceT = 0;
          bus.emit("silence", { phase: "begin", t: 0 });
          audio.play("silence");
        }),
      );
      // ---- M2a save/resume (§2.15): the autosave slot ----
      const autosaver = new Autosaver({
        checkpoint: () => sim.checkpoint(),
        canSave: () =>
          simEnabled &&
          simStarted &&
          phaseRef.current === "playing" &&
          sim.ready &&
          !sim.ended &&
          !sim.fatal &&
          silenceT === -1 &&
          (choiceMade.current || !!sim.latest?.dynasty || followPolity !== 0),
        houseName: () => sim.latest?.dynasty?.houseName ?? "",
        view: () => (camera ? { ...camera, followPolity } : null),
        chronicle: () => {
          if (recentEvents.length > SAVE_CHRONICLE_MAX) recentEvents.splice(0, recentEvents.length - SAVE_CHRONICLE_MAX);
          return recentEvents.slice();
        },
        onSaved: (rec, trigger, ms) => {
          perf?.saved(ms, trigger, rec.checkpoint.state.byteLength / 1024);
          if (process.env.NODE_ENV !== "production") console.info(`[save] ${trigger}: day ${rec.summary.day} (${ms.toFixed(0)} ms)`);
        },
      });
      autosaverRef.current = autosaver;

      let holdUntil = 0;
      const startSim = () => {
        if (simStarted || !simEnabled) return;
        simStarted = true;
        // Until the worker's first snapshot the clock waits (with ?day= the worker fast-forwards
        // history first; a resume decodes the checkpoint); afterwards SimClient keeps it ≤ lead cap ahead.
        holdUntil = performance.now() + SIM_READY_HOLD_MS;
        simStartedAt.current = performance.now();
        sim.start();
      };
      startSimRef.current = startSim;
      /** "Continuar": the worker will start from this checkpoint (set before startSim). */
      const applyResume = (rec: SaveRecord) => {
        resumedRec = rec;
        simOpts.restore = rec.checkpoint;
        simOpts.seed = rec.checkpoint.seed;
        choiceMade.current = true;
        resumeFollow = rec.view?.followPolity ?? 0;
        restoreEvents = rec.chronicle?.length ? rec.chronicle : null;
        time.setDay(rec.checkpoint.day + 1);
        if (rec.view) renderer?.setView(rec.view.lon, rec.view.lat, rec.view.widthKm);
      };
      resumeRef.current = applyResume;
      if (simEnabled) time.setThrottle((days) => (!sim.ready && !sim.fatal && performance.now() < holdUntil ? 0 : sim.throttle(days)));

      if (!simEnabled) {
        setPhase(skipTitle ? "playing" : "title");
      } else {
        // A saved game? `?skip=1&resume=1` resumes it at once (tests); the title screen offers
        // "Continuar" and waits for the choice before starting the worker; otherwise start now.
        // `?resume=previous` resumes the dynasty a confirmed "Novo mundo" set aside (dev / support).
        const resumeParam = query.get("resume");
        const wantResume = resumeParam === "1" || resumeParam === "previous";
        const slot: SaveSlot = resumeParam === "previous" ? "previous" : "autosave";
        void readSave(slot)
          .catch(() => null)
          .then((rec) => {
            if (cancelled) return;
            if (rec && skipTitle && wantResume) {
              applyResume(rec);
              startSim();
            } else if (rec && !skipTitle) {
              setSavedGame(rec);
            } else startSim();
            setPhase(skipTitle ? "playing" : "title");
            if (start.run) time.resume("user");
          });
      }

      const frame = (now: number) => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        // §3.5 lead caps: an order lands ≤ 2 days from where the player sees the unit; near contact
        // the exact-pause rewind stays ≤ 4 days.
        // Never tighter than ~1.5 frames of clock travel: the worker answers once per frame, so a 2-day
        // cap would hold speed 5 (6 days/frame) to ~120 d/s while a unit is selected. At that speed
        // the player cannot see a finer position than one frame anyway (spec §3.5).
        const frameDays = Math.ceil(SPEED_DAYS_PER_SECOND[time.state.speed] * Math.max(dt, 1 / 60) * 1.5);
        const cap = selectedArmy || previewOpen ? MAX_LEAD_DAYS_FOCUS : crown.contact ? MAX_LEAD_DAYS_CONTACT : MAX_LEAD_DAYS;
        sim.setLeadCap(Math.max(cap, frameDays));
        time.update(dt);
        sim.advanceTo(time.state.day);
        autosaver.tick(dt, time.state.paused);
        // Resumed game: the HUD is up and the worker sent its first snapshot — give the Crônica its
        // past back (bus only: no notices, no sounds; the sim already holds their consequences).
        if (restoreEvents && phaseRef.current === "playing" && sim.latest) {
          for (const e of restoreEvents) bus.emit("chronicleEvent", e);
          recentEvents.unshift(...restoreEvents);
          restoreEvents = null;
        }
        if (silenceT >= 0) {
          silenceT = Math.min(silenceHold, silenceT + dt / SILENCE_SWEEP_SECONDS);
          renderer!.setSimView({ silence: silenceT });
          bus.emit("silence", { phase: silenceT < 1 ? "sweep" : "end", t: silenceT });
          if (silenceT >= 1) silenceT = -2;
        }
        const tr = perf ? performance.now() : 0;
        renderer!.update(dt, time.state);
        if (perf) {
          perf.frame(performance.now() - tr);
          perf.tick(dt, `lead     ${sim.leadCapDays} d · lag ${sim.lagDays} d · ${time.state.effectiveDaysPerSecond.toFixed(0)} d/s`);
        }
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
      autosaverRef.current?.dispose();
      autosaverRef.current = null;
      perf?.dispose();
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
      bus.on("followBand", ({ polityId, spectate }) => {
        if (!sim.ready) {
          pendingFollow.current = polityId;
          pendingSpectate.current = !!spectate;
          return;
        }
        const id = polityId || sim.static?.followCandidates[0]?.polityId || 0;
        if (!id) return;
        // A ruling dynasty is never replaced by a re-follow (§1.1).
        const d = sim.latest?.dynasty;
        if (d && d.status !== "extinct") return;
        sim.setFollow(id);
        // M2a §1.1: the FIRST choice founds the player's dynasty (GDD §0 "Na M2 o bando acompanhado
        // vira a dinastia"), unless "Só assistir" (`spectate`, or `?watch=1` for M1-style screenshots).
        const first = !choiceMade.current && !d;
        choiceMade.current = true;
        const watch = spectate || new URLSearchParams(window.location.search).get("watch") === "1";
        if (first && !watch) void sim.order({ kind: "foundDynasty", polityId: id });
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

  // Autosave shortly after any pause (Decision 22 "ao pausar"); the saver skips when nothing changed.
  useEffect(
    () =>
      bus.on("pauseChange", ({ paused }) => {
        if (paused) autosaverRef.current?.trigger("pause");
      }),
    [bus],
  );

  // Pause when hidden; resize; portrait guard.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        time.pause("visibility");
        autosaverRef.current?.trigger("hidden");
        audio.suspend();
      } else {
        audio.resume();
      }
    };
    const onResize = () => {
      rendererRef.current?.resize();
      const isPortrait = window.innerHeight > window.innerWidth && window.innerWidth < 900;
      setPortrait(isPortrait);
      if (isPortrait) {
        time.pause("orientation");
        autosaverRef.current?.trigger("portrait");
      }
    };
    onResize();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, [time, audio]);

  // Cards and modals pause the clock and hold it (user request 2026-12-02).
  useEffect(() => installModalPause(time, (text) => attachCrown(bus).say(text, "gold", 2600)), [bus, time]);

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
    startSimRef.current();
    setPhase("leaving");
    await audio.unlock();
    audio.play("awaken");
    void enterFullscreenLandscape();
    window.setTimeout(() => {
      setPhase("playing");
      time.setSpeed(3);
    }, 1600);
  }, [audio, time]);

  /**
   * Title tap ("despertar um mundo novo"). With a save present a stray tap must never start a new
   * world (its first autosave would replace the dynasty): ask first.
   */
  const onStartRequest = useCallback(() => {
    if (!savedGame) {
      void onStart();
      return;
    }
    void audio.unlock().then(() => audio.play("open"));
    setConfirmNew(true);
  }, [savedGame, onStart, audio]);
  const onConfirmNew = useCallback(() => {
    // The replaced dynasty is kept in the `previous` slot (`?resume=previous`) — never destroyed.
    if (savedGame) void keepAsPrevious(savedGame);
    setConfirmNew(false);
    void onStart();
  }, [savedGame, onStart]);
  const onCancelNew = useCallback(() => {
    audio.play("close");
    setConfirmNew(false);
    setTitleKey((k) => k + 1);
  }, [audio]);

  /** Title "Continuar": resume the autosave (the worker starts from it), then enter like a new game. */
  const onContinue = useCallback(() => {
    if (!savedGame) return;
    setConfirmNew(false);
    resumeRef.current(savedGame);
    void onStart();
  }, [savedGame, onStart]);
  const continueSummary: SaveSummary | null = savedGame?.summary ?? null;

  // Skipped title: unlock audio on the first interaction anyway.
  useEffect(() => {
    if (!skipTitle) return;
    const unlock = () => void audio.unlock();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, [skipTitle, audio]);

  // Watchdog: a crashed or stalled worker used to leave an empty world (no peoples, no "Escolha seu
  // povo"). Say so plainly and offer a reload; the autosave on disk is never touched by this.
  useEffect(() => {
    if (!simEnabled) return;
    const id = window.setInterval(() => {
      if (sim.ready && !sim.fatal) {
        setSimTrouble((t) => (t ? null : t));
        return;
      }
      if (sim.fatal) setSimTrouble((t) => (t?.kind === "fatal" ? t : { kind: "fatal", detail: sim.fatal ?? "" }));
      else if (simStartedAt.current && performance.now() - simStartedAt.current > SIM_STALL_MS)
        setSimTrouble((t) => t ?? { kind: "slow", detail: "" });
    }, 1000);
    return () => window.clearInterval(id);
  }, [sim, simEnabled]);

  return (
    <div className={styles.root}>
      <canvas ref={canvasRef} className={styles.canvas} />
      {phase === "playing" && (
        <div className={styles.hud}>
          <TopBar bus={bus} time={time} audio={audio} />
          <NoticeStack bus={bus} time={time} />
          <Astrolabe bus={bus} time={time} />
          <MapModeToggle bus={bus} />
          <ReachChip bus={bus} />
          <FoundPreview bus={bus} />
          <Chronicle bus={bus} time={time} sim={sim} />
          <CivCard bus={bus} sim={sim} />
          <TapChooser bus={bus} />
          <FollowOnboarding bus={bus} sim={sim} />
          <Year0Screen bus={bus} sim={sim} />
          <div className={styles.crown}>
            <CrownHud bus={bus} sim={sim} time={time} />
          </div>
          <CodexLayer bus={bus} />
        </div>
      )}
      {simTrouble && phase === "playing" && (
        <div className={styles.trouble} role="alertdialog" aria-label="O mundo não carregou">
          <div className={styles.troubleCard}>
            <h2>{simTrouble.kind === "fatal" ? "O mundo não carregou" : "O mundo está demorando a nascer"}</h2>
            <p>
              {simTrouble.kind === "fatal"
                ? "A simulação parou antes de criar os povos. Nada do que aparece no mapa agora é real."
                : "A simulação ainda não respondeu. Pode ser um aparelho lento ou uma falha; se nada mudar, tente de novo."}
            </p>
            <p className={styles.troubleNote}>Seu jogo salvo continua guardado: tentar de novo não apaga nada.</p>
            {simTrouble.detail && <code className={styles.troubleDetail}>{simTrouble.detail}</code>}
            <div className={styles.troubleActions}>
              <button type="button" onClick={() => window.location.reload()}>Tentar de novo</button>
              {simTrouble.kind === "slow" && (
                <button type="button" data-ghost onClick={() => { simStartedAt.current = performance.now(); setSimTrouble(null); }}>
                  Esperar mais
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {phase !== "playing" && (
        <TitleScreen
          key={titleKey}
          progress={progress}
          ready={phase === "title"}
          leaving={phase === "leaving"}
          onStart={onStartRequest}
          saved={continueSummary}
          onContinue={onContinue}
          sfx={(n) => void audio.unlock().then(() => audio.play(n))}
        />
      )}
      {confirmNew && savedGame && phase === "title" && (
        <NewWorldConfirm save={savedGame.summary} onContinue={onContinue} onNew={onConfirmNew} onCancel={onCancelNew} />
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

/** "Começar um mundo novo?" — shown when the title is tapped while a saved game exists. */
function NewWorldConfirm({
  save,
  onContinue,
  onNew,
  onCancel,
}: {
  save: SaveSummary;
  onContinue: () => void;
  onNew: () => void;
  onCancel: () => void;
}) {
  const year = formatYear(save.yearAS);
  const who = save.houseName ? `A ${save.houseName}` : "A crônica salva";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className={styles.confirmVeil} onClick={onCancel} role="presentation">
      <div
        className={styles.confirmCard}
        role="alertdialog"
        aria-modal
        aria-labelledby="tk-newworld-title"
        onClick={(e) => e.stopPropagation()}
      >
        <svg className={styles.confirmSeal} viewBox="-20 -20 40 40" aria-hidden>
          <circle r="17" />
          <circle r="12.5" className={styles.confirmSealRing} />
          <path d="M-6 3 L-6 -4 L-3 -1 L0 -6 L3 -1 L6 -4 L6 3 Z" />
        </svg>
        <h2 id="tk-newworld-title" className={styles.confirmTitle}>
          Começar um mundo novo?
        </h2>
        <p className={styles.confirmText}>
          {who} ({year}) está salva. O mundo novo passa a ser o seu jogo; a partida antiga fica guardada à parte.
        </p>
        <div className={styles.confirmActions}>
          <button type="button" className={`${styles.confirmBtn} ${styles.confirmPrimary}`} onClick={onContinue}>
            Continuar {save.houseName || "a partida"}
          </button>
          <button type="button" className={styles.confirmBtn} onClick={onNew}>
            Mundo novo
          </button>
        </div>
      </div>
    </div>
  );
}
