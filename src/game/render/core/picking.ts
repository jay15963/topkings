/**
 * Unit pick registry (M2a, docs/M2-SPEC.md §7.3). Owned by render-core (lead).
 *
 * The armies layer registers every drawn unit each update (world km of its base centre, scene x of
 * the copy nearest the view centre); WorldRenderer answers "which unit is under this finger?" for
 * taps with a screen-space radius (≥ 44 pt targets, GDD §9) — the miniatures stay small, the hit
 * target does not shrink with them. No allocation per frame.
 */
import { Vector3, type PerspectiveCamera } from "three";
import { W } from "./projection";

/** Hit radius in CSS px around a unit's base: a target of diameter ≥ 44 CSS px (GDD §9). */
export const UNIT_PICK_RADIUS_PX = 22;

export class UnitPickRegistry {
  private ids = new Int32Array(64);
  private xyz = new Float32Array(64 * 3);
  private n = 0;
  private readonly v = new Vector3();
  /** Scratch for pick(): candidate ids and their squared screen distances (grown like ids). */
  private candId = new Int32Array(64);
  private candD2 = new Float32Array(64);
  private lastM = 0;

  /** Every unit under the finger in the last pick(), own first then nearest (fresh array). */
  lastCandidates(): number[] {
    return Array.from(this.candId.subarray(0, this.lastM));
  }

  /** Start a new list (the armies layer calls it once per update before add()). */
  begin(): void {
    this.n = 0;
  }

  /** Register a pickable unit at scene (x, y, z) km. */
  add(id: number, x: number, y: number, z: number): void {
    if (this.n === this.ids.length) {
      const ids = new Int32Array(this.n * 2);
      ids.set(this.ids);
      this.ids = ids;
      const xyz = new Float32Array(this.n * 6);
      xyz.set(this.xyz);
      this.xyz = xyz;
    }
    const i = this.n++;
    this.ids[i] = id;
    this.xyz[i * 3] = x;
    this.xyz[i * 3 + 1] = y;
    this.xyz[i * 3 + 2] = z;
  }

  get count(): number {
    return this.n;
  }

  /**
   * The unit under the finger within `radiusPx` (CSS px), trying every wrap offset; 0 = none.
   * `rect` = the canvas' bounding client rect.
   * Stacks (docs/M2-SPEC.md §9.3): candidates are ordered own-first (`isOwn`), then by screen distance;
   * if `after` (the unit picked by the previous tap) is a candidate, the NEXT one is returned, so a
   * repeated tap on the same spot cycles through the stack.
   */
  pick(
    camera: PerspectiveCamera,
    rect: DOMRect,
    clientX: number,
    clientY: number,
    wrapOffsets: readonly number[],
    radiusPx = UNIT_PICK_RADIUS_PX,
    isOwn?: (id: number) => boolean,
    after = 0,
  ): number {
    const r2 = radiusPx * radiusPx;
    this.lastM = 0;
    const v = this.v;
    if (this.candId.length < this.ids.length) {
      this.candId = new Int32Array(this.ids.length);
      this.candD2 = new Float32Array(this.ids.length);
    }
    let m = 0;
    for (let i = 0; i < this.n; i++) {
      let best = Infinity;
      for (const off of wrapOffsets) {
        v.set(this.xyz[i * 3] + off, this.xyz[i * 3 + 1], this.xyz[i * 3 + 2]).project(camera);
        if (v.z < -1 || v.z > 1) continue;
        const sx = rect.left + ((v.x + 1) / 2) * rect.width;
        const sy = rect.top + ((1 - v.y) / 2) * rect.height;
        const d2 = (sx - clientX) * (sx - clientX) + (sy - clientY) * (sy - clientY);
        if (d2 < best) best = d2;
      }
      if (best >= r2) continue;
      // own units sort before any foreign one (offset larger than any in-radius distance)
      const key = isOwn && isOwn(this.ids[i]) ? best : best + r2;
      // insertion sort (stacks are tiny)
      let j = m++;
      while (j > 0 && this.candD2[j - 1] > key) {
        this.candD2[j] = this.candD2[j - 1];
        this.candId[j] = this.candId[j - 1];
        j--;
      }
      this.candD2[j] = key;
      this.candId[j] = this.ids[i];
    }
    this.lastM = m;
    if (m === 0) return 0;
    if (after) {
      for (let k = 0; k < m; k++) if (this.candId[k] === after) return this.candId[(k + 1) % m];
    }
    return this.candId[0];
  }
}

/** World period, re-exported for layers that register wrapped copies themselves. */
export const PICK_WORLD_W = W;
