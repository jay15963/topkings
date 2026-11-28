// STUB — replaced by the time/HUD module. M0 demo events so the auto-pause and notices can be felt.
import type { Bus } from "../core/bus";
import type { Nascente } from "../core/types";
import type { TimeController } from "../time/TimeController";

export class OmenScheduler {
  constructor(private bus: Bus, private time: TimeController, private nascentes: Nascente[], private seed = 1) {}
  dispose(): void {}
}
