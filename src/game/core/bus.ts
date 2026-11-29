import type { CameraState, Notice, PauseReason, SfxName, Speed, TimeState, ZoomBand } from "./types";
import type {
  ChronicleEvent,
  LineageId,
  MapMode,
  PolityId,
  SimSnapshot,
  SimStatic,
  TransferFx,
} from "../sim/types";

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

  // ---- M1 (Atlas Vivo) — docs/M1-SPEC.md §5. Emitted by GameRoot from SimClient unless noted. ----
  /** The worker loaded the world and placed the bands. */
  simReady: SimStatic;
  /** Every snapshot (≤ ~10 Hz). Hot path: handlers must be cheap and must not keep the buffers. */
  simSnapshot: SimSnapshot;
  /** Each new Chronicle event, in order (also those far from the followed lineage). */
  chronicleEvent: ChronicleEvent;
  /** Subset of chronicleEvent: a civ was born (exodus, tribalUnion, secession, collapse, colony). */
  civBorn: ChronicleEvent;
  /** A stamp/crack transfer happened (render-political animates; audio plays stamp/crack). */
  transfer: TransferFx;
  /** UI → GameRoot: follow this band (onboarding tap, or "Escolher por mim" with polityId = 0 → most fertile). */
  followBand: { polityId: PolityId; auto?: boolean };
  /** GameRoot → all: the followed band/lineage is now this (polityId 0 = none). */
  followChanged: { polityId: PolityId; lineageId: LineageId; name: string };
  /** UI → GameRoot: "Revelar o mundo" (spectator view: fog off). */
  revealWorld: { reveal: boolean };
  /** UI (toggle / key M) → all: political map mode. */
  mapMode: { mode: MapMode };
  /** Renderer → all: a single tap/click on the map (no drag). UI decides (civ card, follow pick). */
  mapTap: { lon: number; lat: number; clientX: number; clientY: number };
  /** Open (polityId > 0) or close (0) the civ card. */
  civSelect: { polityId: PolityId };
  /** UI → HUD: open/close the Chronicle panel (key C, TopBar button, notice long-press). */
  chronicleToggle: { open?: boolean; eventId?: number };
  /**
   * The Silêncio (Year 0) director (GameRoot): phase "begin" when the worker ends, "sweep" every frame
   * with t 0→1 over ~30 s (render sky/post + audio follow it), "end" when the Crônica + Legado screen opens.
   */
  silence: { phase: "begin" | "sweep" | "end"; t: number };
  /** The worker cannot keep up: the clock is throttled (effective days/s shown by the Astrolábio). */
  simLag: { lagDays: number; effectiveDaysPerSecond: number };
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
