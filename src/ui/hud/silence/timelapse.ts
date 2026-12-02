/**
 * ui-silence (M3, GDD §0 "Livro do Silêncio com timelapse exportável"): compact per-century frames of
 * political ownership, recorded by the worker at each century turn (pure: no window, no three.js, no
 * Math.random). Observation only: it never feeds the sim, so it is NOT folded into the checksum
 * (spectator checksums stay bit-identical); it IS saved (checkpoint module "timelapse").
 * TODO(integrator): this file is worker-safe and could move to src/game/sim/.
 */
import type { StateCodec, StateReader, StateWriter } from "../../../game/sim/crownTypes";

export const TL_W = 256;
export const TL_H = 128;
/** Every 100 years (a.S. years divisible by 100), plus Year 0. */
export const TL_EVERY_YEARS = 100;

export interface TimelapseFrame {
  /** Year a.S. (4000 … 0). */
  yearAS: number;
  /** Owner polity per cell, TL_W×TL_H, row 0 = north. */
  owner: Uint16Array;
  /** Pairs [polityId, rgb24] of the owners present in this frame. */
  palette: Int32Array;
}

export class TimelapseRecorder {
  frames: TimelapseFrame[] = [];
  readonly codec: StateCodec;

  constructor() {
    this.codec = {
      version: 1,
      save: (w: StateWriter) => {
        w.u16(this.frames.length);
        for (const f of this.frames) {
          w.i32(f.yearAS);
          w.i32(f.palette.length);
          w.array(f.owner);
          w.array(f.palette);
        }
      },
      load: (r: StateReader) => {
        const n = r.u16();
        this.frames = [];
        for (let i = 0; i < n; i++) {
          const yearAS = r.i32();
          const pl = r.i32();
          const owner = new Uint16Array(TL_W * TL_H);
          const palette = new Int32Array(pl);
          r.arrayInto(owner);
          r.arrayInto(palette);
          this.frames.push({ yearAS, owner, palette });
        }
      },
    };
  }

  /** Called at each year start; records when the year is a century turn (idempotent per year). */
  maybeRecord(
    yearAS: number,
    owner: Uint16Array,
    simW: number,
    simH: number,
    colorOf: (id: number) => readonly [number, number, number] | null,
  ): void {
    const y = Math.round(yearAS);
    if (y % TL_EVERY_YEARS !== 0) return;
    if (this.frames.length && this.frames[this.frames.length - 1].yearAS === y) return;
    const sx = simW / TL_W;
    const sy = simH / TL_H;
    const out = new Uint16Array(TL_W * TL_H);
    const ids = new Set<number>();
    for (let y2 = 0; y2 < TL_H; y2++) {
      const row = Math.min(simH - 1, Math.floor((y2 + 0.5) * sy)) * simW;
      for (let x = 0; x < TL_W; x++) {
        const id = owner[row + Math.min(simW - 1, Math.floor((x + 0.5) * sx))];
        out[y2 * TL_W + x] = id;
        if (id) ids.add(id);
      }
    }
    const sorted = [...ids].sort((a, b) => a - b);
    const palette = new Int32Array(sorted.length * 2);
    sorted.forEach((id, i) => {
      const c = colorOf(id) ?? [150, 130, 100];
      palette[i * 2] = id;
      palette[i * 2 + 1] = ((c[0] & 255) << 16) | ((c[1] & 255) << 8) | (c[2] & 255);
    });
    this.frames.push({ yearAS: y, owner: out, palette });
  }
}
