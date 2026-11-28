import type { CameraState, Notice, PauseReason, SfxName, Speed, TimeState, ZoomBand } from "./types";

/** All cross-module events. Add new ones here; never emit untyped strings. */
export interface GameEvents {
  /** Fired every frame after the clock advanced. */
  time: TimeState;
  /** A new game day began (fires once per whole day; at speed 5 that is ~365/s). */
  dayTick: { day: number; yearAS: number; dayOfYear: number };
  /** A new year began. */
  yearTick: { yearAS: number };
  speedChange: { speed: Speed; previous: Speed };
  pauseChange: { paused: boolean; reason: PauseReason };
  notice: Notice;
  noticeDismissed: { id: number };
  /** Ask the renderer to fly the camera. */
  flyTo: { lon: number; lat: number; widthKm?: number };
  camera: CameraState;
  bandChange: { band: ZoomBand; previous: ZoomBand };
  /** Ask the audio engine to play a one-shot. */
  sfx: { name: SfxName; speed?: number };
}

type Handler<T> = (payload: T) => void;

export class Bus {
  private handlers = new Map<keyof GameEvents, Set<Handler<never>>>();

  on<K extends keyof GameEvents>(event: K, handler: Handler<GameEvents[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as Handler<never>);
    return () => set!.delete(handler as Handler<never>);
  }

  emit<K extends keyof GameEvents>(event: K, payload: GameEvents[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const h of set) (h as Handler<GameEvents[K]>)(payload);
  }

  clear(): void {
    this.handlers.clear();
  }
}
