/**
 * The game clock (GDD §2): pause + 5 speeds, Leis do Tempo (auto-pause / slow / notify / silence)
 * with anti-spam, day/year ticks and a Crônica of every notice.
 *
 * GameRoot owns the single frame loop and calls `update(dt)` once per frame; everything else
 * reacts to bus events. No DOM access outside guarded localStorage reads/writes.
 */
import type { Bus } from "../core/bus";
import {
  DAYS_PER_YEAR,
  SPEED_DAYS_PER_SECOND,
  START_YEAR_AS,
  type Notice,
  type NoticeCategory,
  type NoticeInput,
  type PauseReason,
  type Speed,
  type TimeLawAction,
  type TimeLaws,
  type TimeState,
} from "../core/types";

export const DEFAULT_TIME_LAWS: TimeLaws = {
  decision: "pause",
  war: "pause",
  battle: "pause",
  siege: "pause",
  revolt: "pause",
  succession: "pause",
  omen: "pause",
  civBirth: "slow",
  armyArrived: "slow",
  idea: "notify",
  distant: "notify",
};

/** Categories whose law the player cannot change (GDD §2: "Decisão da dinastia — Pausar (fixo)"). */
export const FIXED_TIME_LAWS: Partial<TimeLaws> = { decision: "pause" };

export const TIME_LAW_ACTIONS: readonly TimeLawAction[] = ["pause", "slow", "notify", "silence"];
export const NOTICE_CATEGORIES = Object.keys(DEFAULT_TIME_LAWS) as NoticeCategory[];

/** Same category + source does not pause/slow again within this many game days. */
export const REPAUSE_COOLDOWN_DAYS = 90;
/** Real seconds after a resume during which auto pause/slow is held back (then applied in one batch). */
export const RESUME_GRACE_SECONDS = 1.5;
/** Speed the 'slow' law drops to. */
export const SLOW_SPEED: Speed = 2;
/** Real-time step clamp: a long frame never jumps the world forward by more than this. */
export const MAX_FRAME_SECONDS = 0.25;
/** Hard cap on game days advanced by a single update (≈ 0.25 s at speed 5). */
export const MAX_DAYS_PER_UPDATE = 100;
export const CHRONICLE_LIMIT = 1000;

const LAWS_STORAGE_KEY = "topkings.timeLaws.v1";

/**
 * Speed fallback hook: given the game days the clock wants to advance this frame, return how
 * many the simulation can actually absorb. The clock then advances less (never skips days)
 * and `effectiveDaysPerSecond` shows the real rhythm on the Astrolábio.
 */
export type TimeThrottle = (requestedDays: number) => number;

/** A Crônica entry: every notice, including the silenced ones (shown = false). */
export interface ChronicleEntry extends Notice {
  shown: boolean;
}

interface HeldReport {
  input: NoticeInput;
  day: number;
}

function loadStoredLaws(): Partial<TimeLaws> {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const raw = window.localStorage.getItem(LAWS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<TimeLaws> = {};
    for (const cat of NOTICE_CATEGORIES) {
      const v = parsed[cat];
      if (typeof v === "string" && (TIME_LAW_ACTIONS as readonly string[]).includes(v)) out[cat] = v as TimeLawAction;
    }
    return out;
  } catch {
    return {};
  }
}

function storeLaws(laws: TimeLaws): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(LAWS_STORAGE_KEY, JSON.stringify(laws));
  } catch {
    /* private mode / quota: laws just don't persist */
  }
}

/**
 * Debug start-up clock from URL params (screenshots/tests): `speed=N` (1..5) picks the speed,
 * `run=1` starts running — at speed 1 unless `speed` says otherwise (the day clock then matches
 * real play at 1x). Returns null when neither param is present (keep the default speed).
 */
export function startClockFromQuery(q: URLSearchParams): { speed: Speed | null; run: boolean } {
  const raw = q.get("speed");
  const n = raw !== null && raw !== "" ? Math.round(Number(raw)) : NaN;
  const runRaw = q.get("run");
  const run = runRaw !== null && runRaw !== "0" && runRaw !== "false";
  const speed = Number.isFinite(n) ? (Math.max(1, Math.min(5, n)) as Speed) : run ? 1 : null;
  return { speed, run };
}

export class TimeController {
  private day = 0;
  private speed: Speed = 3;
  private paused = true;
  private reason: PauseReason | null = "user";
  private nextId = 1;
  laws: TimeLaws;

  /** Monotonic real seconds fed through update(). */
  private realTime = 0;
  private frame = 0;
  private graceUntil = -1;
  private held: HeldReport[] = [];
  /** Frame in which the last auto pause happened (batching several events into one pause). */
  private autoPauseFrame = -1;
  /** category|source → game day it last paused/slowed. */
  private lastAction = new Map<string, number>();
  private rate = 0;
  private throttle: TimeThrottle | null = null;
  /** The clock never runs past this day (M1: the Silêncio, Year 0). */
  private endDay = Infinity;
  /** M2a: GDD §2 "vel. máx. 1 durante a batalha" (null = no cap) and the speed to restore after it. */
  private speedCap: Speed | null = null;
  private speedBeforeCap: Speed | null = null;

  private readonly chronicleEntries: ChronicleEntry[] = [];
  private chronicleRev = 0;
  private chronicleListeners = new Set<(entries: readonly ChronicleEntry[]) => void>();
  private lawListeners = new Set<(laws: TimeLaws) => void>();

  constructor(
    private bus: Bus,
    laws: TimeLaws = DEFAULT_TIME_LAWS,
  ) {
    this.laws = { ...DEFAULT_TIME_LAWS, ...laws, ...loadStoredLaws(), ...FIXED_TIME_LAWS };
  }

  // ---------------------------------------------------------------- state

  get state(): TimeState {
    const whole = Math.floor(this.day);
    const dayOfYear = whole % DAYS_PER_YEAR;
    return {
      day: this.day,
      speed: this.speed,
      paused: this.paused,
      yearAS: START_YEAR_AS - Math.floor(whole / DAYS_PER_YEAR),
      dayOfYear,
      yearFrac: (this.day % DAYS_PER_YEAR) / DAYS_PER_YEAR,
      effectiveDaysPerSecond: this.paused ? 0 : this.effectiveRate(),
    };
  }

  /** Why the clock is paused (null while running). */
  get pauseReason(): PauseReason | null {
    return this.paused ? this.reason : null;
  }

  /** True during the 1.5 s after a resume in which auto pause/slow is held back. */
  get inResumeGrace(): boolean {
    return !this.paused && this.realTime < this.graceUntil;
  }

  private effectiveRate(): number {
    const nominal = SPEED_DAYS_PER_SECOND[this.speed];
    // Within 4% of nominal → report nominal (no jitter on the ring).
    return Math.abs(this.rate - nominal) / nominal < 0.04 ? nominal : this.rate;
  }

  // ---------------------------------------------------------------- controls

  /** Set the speed; by default also resumes (tap a moon = choose speed and go). */
  setSpeed(speed: Speed, resume = true): void {
    let s = Math.max(1, Math.min(5, Math.round(speed))) as Speed;
    if (this.speedCap !== null && s > this.speedCap) s = this.speedCap;
    const previous = this.speed;
    if (s !== previous) {
      this.speed = s;
      this.rate = SPEED_DAYS_PER_SECOND[s];
      this.bus.emit("speedChange", { speed: s, previous });
    }
    if (resume && this.paused) this.resume();
  }

  /** +1 / −1 speed (keyboard +/−). Does not resume. */
  stepSpeed(delta: number): void {
    const next = Math.max(1, Math.min(5, this.speed + Math.sign(delta))) as Speed;
    if (next !== this.speed) this.setSpeed(next, false);
  }

  pause(reason: PauseReason = "user"): void {
    if (this.paused) return;
    this.paused = true;
    this.reason = reason;
    this.rate = 0;
    this.bus.emit("pauseChange", { paused: true, reason });
  }

  /** UI guard: returns true to keep a resume from going through (an open card holds the clock). */
  resumeGuard: ((reason: PauseReason) => boolean) | null = null;

  resume(reason: PauseReason = "user"): void {
    if (!this.paused) return;
    if (this.resumeGuard?.(reason)) return;
    this.paused = false;
    this.reason = null;
    this.rate = SPEED_DAYS_PER_SECOND[this.speed];
    this.graceUntil = this.realTime + RESUME_GRACE_SECONDS;
    this.bus.emit("pauseChange", { paused: false, reason });
  }

  togglePause(reason: PauseReason = "user"): void {
    if (this.paused) this.resume(reason);
    else this.pause(reason);
  }

  /**
   * Jump the clock to an absolute game day (start-up / dev: `?day=`). Emits no day ticks for the
   * skipped span; the next `time` event carries the new state.
   */
  setDay(day: number): void {
    if (!Number.isFinite(day)) return;
    this.day = Math.max(0, Math.min(day, this.endDay));
    this.lastAction.clear();
    this.bus.emit("time", this.state);
  }

  /**
   * M2a: cap the speed (GDD §2 "Batalha do seu exército: vel. máx. 1 durante a batalha"). The speed
   * in force is lowered to the cap and restored when the cap is lifted (unless the player changed it).
   */
  setSpeedCap(cap: Speed | null): void {
    if (cap === this.speedCap) return;
    if (cap !== null) {
      if (this.speedCap === null) this.speedBeforeCap = this.speed;
      this.speedCap = cap;
      if (this.speed > cap) this.setSpeed(cap, false);
      return;
    }
    this.speedCap = null;
    const back = this.speedBeforeCap;
    this.speedBeforeCap = null;
    if (back !== null && back > this.speed) this.setSpeed(back, false);
  }

  get maxSpeed(): Speed {
    return this.speedCap ?? 5;
  }

  /**
   * M2a breakpoints: move the clock back to `day` (the worker halted there; the clock had run ahead of
   * it by ≤ MAX_LEAD_DAYS). Unlike setDay it keeps the anti-spam memory. Never moves forward.
   */
  rewindTo(day: number): void {
    if (!Number.isFinite(day) || day >= this.day) return;
    this.day = Math.max(0, day);
    this.bus.emit("time", this.state);
  }

  /** Install (or clear) the speed fallback hook for a lagging simulation. */
  setThrottle(fn: TimeThrottle | null): void {
    this.throttle = fn;
  }

  /** Last day of history (M1: SILENCE_DAY): the clock stops there and waits for the ending. */
  setEndDay(day: number): void {
    this.endDay = Number.isFinite(day) ? Math.max(0, day) : Infinity;
  }

  /** True once the clock has reached the end day. */
  get atEnd(): boolean {
    return this.day >= this.endDay;
  }

  // ---------------------------------------------------------------- Leis do Tempo

  lawFor(category: NoticeCategory): TimeLawAction {
    return FIXED_TIME_LAWS[category] ?? this.laws[category];
  }

  isLawFixed(category: NoticeCategory): boolean {
    return FIXED_TIME_LAWS[category] !== undefined;
  }

  setLaw(category: NoticeCategory, action: TimeLawAction): void {
    if (this.isLawFixed(category) || this.laws[category] === action) return;
    this.laws = { ...this.laws, [category]: action };
    storeLaws(this.laws);
    for (const fn of this.lawListeners) fn(this.laws);
  }

  setLaws(laws: Partial<TimeLaws>): void {
    this.laws = { ...this.laws, ...laws, ...FIXED_TIME_LAWS };
    storeLaws(this.laws);
    for (const fn of this.lawListeners) fn(this.laws);
  }

  resetLaws(): void {
    this.setLaws(DEFAULT_TIME_LAWS);
  }

  onLawsChange(fn: (laws: TimeLaws) => void): () => void {
    this.lawListeners.add(fn);
    return () => this.lawListeners.delete(fn);
  }

  // ---------------------------------------------------------------- Crônica

  /** Every notice so far, oldest first (silenced ones have shown = false). */
  get chronicle(): readonly ChronicleEntry[] {
    return this.chronicleEntries;
  }

  onChronicle(fn: (entries: readonly ChronicleEntry[]) => void): () => void {
    this.chronicleListeners.add(fn);
    return () => this.chronicleListeners.delete(fn);
  }

  /** Increments on every new Crônica entry (cheap snapshot for useSyncExternalStore). */
  get chronicleVersion(): number {
    return this.chronicleRev;
  }

  private record(entry: ChronicleEntry): void {
    this.chronicleRev++;
    this.chronicleEntries.push(entry);
    if (this.chronicleEntries.length > CHRONICLE_LIMIT) this.chronicleEntries.shift();
    for (const fn of this.chronicleListeners) fn(this.chronicleEntries);
  }

  // ---------------------------------------------------------------- notices

  /**
   * Report an event. The Leis do Tempo decide what happens:
   * pause (auto, wax seal), slow (drop to speed 2), notify (card + chime) or silence (Crônica only).
   * Anti-spam: several events in one frame → one pause; same category+source does not pause or
   * slow again within 90 game days; in the 1.5 s after a resume, pause/slow events are held and
   * applied together when the grace ends.
   * Returns the emitted notice, or null if silenced or held.
   */
  report(input: NoticeInput): Notice | null {
    const action = this.lawFor(input.category);
    const day = Math.floor(this.day);
    if (action === "silence") {
      this.record({ ...input, id: this.nextId++, day, action, paused: false, shown: false });
      return null;
    }
    if ((action === "pause" || action === "slow") && this.inResumeGrace) {
      this.held.push({ input, day });
      return null;
    }
    return this.apply(input, day);
  }

  private apply(input: NoticeInput, day: number): Notice | null {
    let action = this.lawFor(input.category);
    if (action === "silence") {
      this.record({ ...input, id: this.nextId++, day, action, paused: false, shown: false });
      return null;
    }
    let paused = false;
    const key = `${input.category}|${input.sourceKey ?? input.title}`;
    if (action === "pause" || action === "slow") {
      const last = this.lastAction.get(key);
      const cooling = last !== undefined && day - last < REPAUSE_COOLDOWN_DAYS && !this.isLawFixed(input.category);
      if (cooling) {
        action = "notify";
      } else {
        this.lastAction.set(key, day);
        if (action === "pause") {
          if (!this.paused) {
            this.pause("auto");
            this.autoPauseFrame = this.frame;
            paused = true;
          } else if (this.reason === "auto" && this.autoPauseFrame === this.frame) {
            // Same tick as the pause that just happened: it is one of the reasons for it.
            paused = true;
          }
        } else if (!this.paused && this.speed > SLOW_SPEED) {
          this.setSpeed(SLOW_SPEED, false);
        }
      }
    }
    const notice: Notice = { ...input, id: this.nextId++, day, action, paused };
    this.record({ ...notice, shown: true });
    this.bus.emit("notice", notice);
    return notice;
  }

  private flushHeld(): void {
    const batch = this.held;
    this.held = [];
    for (const h of batch) this.apply(h.input, h.day);
  }

  // ---------------------------------------------------------------- frame

  update(dt: number): void {
    this.frame++;
    const realDt = Math.max(0, Math.min(Number.isFinite(dt) ? dt : 0, MAX_FRAME_SECONDS));
    this.realTime += realDt;

    if (this.held.length && (this.paused || this.realTime >= this.graceUntil)) this.flushHeld();

    if (!this.paused && realDt > 0) {
      let want = Math.min(SPEED_DAYS_PER_SECOND[this.speed] * realDt, MAX_DAYS_PER_UPDATE);
      if (this.throttle) {
        const allowed = this.throttle(want);
        want = Math.max(0, Math.min(want, Number.isFinite(allowed) ? allowed : want));
      }
      const start = this.day;
      const target = Math.min(start + want, Math.max(start, this.endDay));
      // Walk whole-day boundaries so listeners see every day, and an auto pause stops the clock
      // exactly on the day it happened.
      while (!this.paused) {
        const boundary = Math.floor(this.day) + 1;
        if (boundary > target) {
          this.day = target;
          break;
        }
        this.day = boundary;
        this.emitDay();
      }
      const inst = (this.day - start) / realDt;
      const k = 1 - Math.exp(-realDt / 0.6);
      this.rate += (inst - this.rate) * k;
    }

    this.bus.emit("time", this.state);
  }

  private emitDay(): void {
    const whole = Math.floor(this.day);
    const dayOfYear = whole % DAYS_PER_YEAR;
    const yearAS = START_YEAR_AS - Math.floor(whole / DAYS_PER_YEAR);
    if (dayOfYear === 0) this.bus.emit("yearTick", { yearAS });
    this.bus.emit("dayTick", { day: whole, yearAS, dayOfYear });
  }

  dispose(): void {
    this.chronicleListeners.clear();
    this.lawListeners.clear();
    this.held = [];
    this.throttle = null;
  }
}
