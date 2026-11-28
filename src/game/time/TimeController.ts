// STUB — replaced by the time/HUD module. Keep the public API.
import type { Bus } from "../core/bus";
import {
  DAYS_PER_YEAR,
  SPEED_DAYS_PER_SECOND,
  START_YEAR_AS,
  type NoticeInput,
  type PauseReason,
  type Speed,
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

export class TimeController {
  private day = 0;
  private speed: Speed = 3;
  private paused = true;
  private nextId = 1;
  laws: TimeLaws;

  constructor(private bus: Bus, laws: TimeLaws = DEFAULT_TIME_LAWS) {
    this.laws = { ...laws };
  }

  get state(): TimeState {
    const whole = Math.floor(this.day);
    const dayOfYear = whole % DAYS_PER_YEAR;
    return {
      day: this.day,
      speed: this.speed,
      paused: this.paused,
      yearAS: START_YEAR_AS - Math.floor(whole / DAYS_PER_YEAR),
      dayOfYear,
      yearFrac: dayOfYear / DAYS_PER_YEAR,
      effectiveDaysPerSecond: this.paused ? 0 : SPEED_DAYS_PER_SECOND[this.speed],
    };
  }

  setSpeed(speed: Speed): void {
    const previous = this.speed;
    this.speed = speed;
    this.bus.emit("speedChange", { speed, previous });
    if (this.paused) this.resume();
  }

  pause(reason: PauseReason = "user"): void {
    if (this.paused) return;
    this.paused = true;
    this.bus.emit("pauseChange", { paused: true, reason });
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.bus.emit("pauseChange", { paused: false, reason: "user" });
  }

  togglePause(reason: PauseReason = "user"): void {
    if (this.paused) this.resume();
    else this.pause(reason);
  }

  report(input: NoticeInput): void {
    const action = this.laws[input.category];
    if (action === "silence") return;
    const paused = action === "pause" && !this.paused;
    if (paused) this.pause("auto");
    this.bus.emit("notice", { ...input, id: this.nextId++, day: Math.floor(this.day), action, paused });
  }

  update(dt: number): void {
    if (!this.paused) this.day += SPEED_DAYS_PER_SECOND[this.speed] * Math.min(dt, 0.25);
    this.bus.emit("time", this.state);
  }

  dispose(): void {}
}
