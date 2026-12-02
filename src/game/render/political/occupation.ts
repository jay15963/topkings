/**
 * M2a-2 occupation plane for the political wash (docs/M2-SPEC.md §7.3). Uploads SimSnapshot.occupation
 * (occupier id per sim cell, 0 = free) into the shared `tSimOccupation` uniform. The texture is RGBA8
 * (a superset of the contract's RG8: simOccupierAt only reads R + 256·G):
 *   R + 256·G = occupier polity id,
 *   B         = animation-clock stamp (uAnimTime·8 mod 256) of the moment the cell became occupied,
 *   A         = bit 0 "fresh" (shader draws a wet-edge shimmer while the stamp is < ~3 s old),
 *               bit 1 "ravaged" — DEV ONLY (`?warfake=1`), the real game uses FIELD_FLAG.ravaged.
 * Fresh bits are cleared a few seconds later (list of recently stamped cells, no full scan), so the
 * wrapped 32 s stamp never flashes twice.
 */
import * as THREE from "three";
import { SIM_H, SIM_W } from "../../sim/types";

const N = SIM_W * SIM_H;
const FRESH_SECONDS = 4;

export class OccupationPlane {
  readonly texture: THREE.DataTexture;
  private data: Uint8Array;
  /** Last occupier per cell (to detect newly occupied cells). */
  private last = new Uint16Array(N);
  private fresh: number[] = [];
  private freshAt = -1;
  private any = false;

  constructor() {
    this.data = new Uint8Array(N * 4);
    const t = new THREE.DataTexture(this.data, SIM_W, SIM_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.wrapS = THREE.RepeatWrapping;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    this.texture = t;
  }

  /** True once any cell has ever been occupied (or faked): uOccupation = 1. */
  get active(): boolean {
    return this.any;
  }

  /**
   * New occupation buffer (sim or fake). `ravaged` (dev fake only) marks bit 1 of A. Returns true when
   * the texture changed. `now` = uAnimTime (s).
   */
  set(occ: Uint16Array, now: number, ravaged?: Uint8Array | null): boolean {
    if (occ.length !== N) return false;
    const d = this.data;
    const last = this.last;
    const stamp = Math.floor(now * 8) & 255;
    let changed = false;
    for (let c = 0; c < N; c++) {
      const o = occ[c];
      const rv = ravaged ? (ravaged[c] ? 2 : 0) : d[c * 4 + 3] & 2;
      const prev = last[c];
      if (o === prev && (d[c * 4 + 3] & 2) === rv) continue;
      changed = true;
      const i = c * 4;
      d[i] = o & 255;
      d[i + 1] = o >> 8;
      let a = rv;
      if (o && o !== prev) {
        d[i + 2] = stamp;
        a |= 1;
        this.fresh.push(c);
      } else a |= d[i + 3] & 1 && o ? 1 : 0;
      d[i + 3] = a;
      last[c] = o;
      if (o || rv) this.any = true;
    }
    if (changed) {
      this.texture.needsUpdate = true;
      if (this.fresh.length && this.freshAt < 0) this.freshAt = now;
    }
    return changed;
  }

  /** Clear expired fresh bits (cheap: only cells stamped since the last sweep). */
  update(now: number): void {
    if (this.freshAt < 0 || now - this.freshAt < FRESH_SECONDS) return;
    const d = this.data;
    for (const c of this.fresh) d[c * 4 + 3] &= ~1;
    this.fresh.length = 0;
    this.freshAt = -1;
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/**
 * DEV ONLY (`?warfake=1`): fake occupation and ravaged land from the current owner field and the fake
 * pairs at war. For each pair (attacker, defender), the defender's cells up to 5 cells deep behind half
 * of their shared border are occupied by the attacker; a further band (6..9 cells) is ravaged.
 */
export function fakeOccupation(field: Uint8Array, pairs: [number, number][]): { occ: Uint16Array; rav: Uint8Array } {
  const occ = new Uint16Array(N);
  const rav = new Uint8Array(N);
  const own = (c: number) => field[c * 4] + 256 * field[c * 4 + 1];
  const nb = (c: number, k: number): number => {
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    if (k === 0) return y * SIM_W + ((x + 1) % SIM_W);
    if (k === 1) return y * SIM_W + ((x + SIM_W - 1) % SIM_W);
    if (k === 2) return y + 1 < SIM_H ? c + SIM_W : -1;
    return y > 0 ? c - SIM_W : -1;
  };
  for (const [att, def] of pairs) {
    // defender cells touching the attacker
    const seeds: number[] = [];
    for (let c = 0; c < N; c++) {
      if (own(c) !== def) continue;
      for (let k = 0; k < 4; k++) {
        const q = nb(c, k);
        if (q >= 0 && own(q) === att) {
          seeds.push(c);
          break;
        }
      }
    }
    if (!seeds.length) continue;
    // keep the half of the border nearest its first cell (a contiguous-ish stretch: an advance, not a ring)
    const s0 = seeds[0];
    const sx = s0 % SIM_W;
    const sy = (s0 - sx) / SIM_W;
    const dist = (c: number) => {
      const x = c % SIM_W;
      const y = (c - x) / SIM_W;
      const dx = Math.min(Math.abs(x - sx), SIM_W - Math.abs(x - sx));
      return dx * dx + (y - sy) * (y - sy);
    };
    seeds.sort((a, b) => dist(a) - dist(b) || a - b);
    let frontier = seeds.slice(0, Math.max(1, Math.ceil(seeds.length * 0.5)));
    const seen = new Set<number>(frontier);
    for (let depth = 0; depth < 10 && frontier.length; depth++) {
      const next: number[] = [];
      for (const c of frontier) {
        if (depth < 6) occ[c] = att;
        else rav[c] = 1;
        for (let k = 0; k < 4; k++) {
          const q = nb(c, k);
          if (q < 0 || seen.has(q) || own(q) !== def) continue;
          seen.add(q);
          next.push(q);
        }
      }
      frontier = next;
    }
  }
  return { occ, rav };
}
