/**
 * Unit clearings (render-armies side of the vegetation hook): trees never grow through a host's base
 * or inside a battle bubble. The armies layer collects up to UNIT_CLEAR_MAX discs each frame (the
 * ones nearest the view centre, only while the miniatures are big enough to matter) into a vec4
 * uniform array: (scene x, scene z, radius km, strength 0..1). The vegetation vertex shader reads it
 * with GLSL `unitClearAt(xz)` (wrap-aware, a handful of ALU per instance) and multiplies its presence
 * by (1 - unitClearAt(iA.xy)), exactly like settlementClearAt.
 *
 * Wiring (lead): add `uUnitClear: U<Vector4[]>` and `uUnitClearCount: U<number>` to WorldUniforms
 * (defaults: UNIT_CLEAR_MAX zero vectors, count 0), point them at `ArmiesLayer.clearing.discs` /
 * `.count` (or let ArmiesLayer write them), and prepend UNIT_CLEAR_GLSL to the vegetation vertex
 * shaders. No per-frame allocation: the Vector4s are reused.
 */
import * as THREE from "three";
import { W } from "../core/contract";

/** Max discs in the uniform array (24 vec4 = 24 of the ≥ 256 vertex uniform vectors). */
export const UNIT_CLEAR_MAX = 24;

/**
 * Vertex-safe GLSL. Strength fades the trees out smoothly inside the last 30 % of the radius, so a
 * marching host parts the forest instead of punching a hard hole. Needs W (world period, km) as
 * `TK_W` or falls back to the literal.
 */
export const UNIT_CLEAR_GLSL = /* glsl */ `
uniform vec4 uUnitClear[${UNIT_CLEAR_MAX}];
uniform float uUnitClearCount;
float unitClearAt(vec2 xz) {
  float c = 0.0;
  for (int i = 0; i < ${UNIT_CLEAR_MAX}; i++) {
    if (float(i) >= uUnitClearCount) break;
    vec4 d = uUnitClear[i];
    vec2 dv = xz - d.xy;
    dv.x -= ${W.toFixed(3)} * floor(dv.x / ${W.toFixed(3)} + 0.5);
    float k = 1.0 - smoothstep(d.z * 0.7, d.z, length(dv));
    c = max(c, k * d.w);
  }
  return c;
}
`;

/** Base clearing radius as a fraction of the unit footprint (base disc ≈ 0.5, figures spill a bit). */
export const UNIT_CLEAR_FOOT = 0.78;
/** Battle melee-field clearing radius as a fraction of the bubble radius (≥ 2.5 unit footprints). */
export const BATTLE_CLEAR_FRAC = 0.25;

export class UnitClearing {
  /** Uniform array storage (stable identity: hand it to a THREE uniform once). */
  readonly discs: THREE.Vector4[] = Array.from({ length: UNIT_CLEAR_MAX }, () => new THREE.Vector4());
  count = 0;
  private cand = new Float32Array(UNIT_CLEAR_MAX * 4 * 8);
  private dist = new Float32Array(UNIT_CLEAR_MAX * 8);
  private n = 0;
  private cx = 0;
  private cz = 0;

  begin(centerX: number, centerZ: number): void {
    this.n = 0;
    this.cx = centerX;
    this.cz = centerZ;
  }

  /** Offer a disc (scene x may be unwrapped). Keeps the nearest UNIT_CLEAR_MAX × 8 candidates. */
  add(x: number, z: number, radiusKm: number, strength: number): void {
    if (strength <= 0.01 || radiusKm <= 0) return;
    let dx = x - this.cx;
    dx -= W * Math.round(dx / W);
    const d = Math.hypot(dx, z - this.cz) - radiusKm;
    const cap = this.dist.length;
    let i = this.n;
    if (i >= cap) {
      // replace the farthest candidate if this one is nearer
      let far = 0;
      for (let k = 1; k < cap; k++) if (this.dist[k] > this.dist[far]) far = k;
      if (this.dist[far] <= d) return;
      i = far;
    } else this.n++;
    this.dist[i] = d;
    const o = i * 4;
    const xw = x - W * Math.floor(x / W + 0.5);
    this.cand[o] = xw;
    this.cand[o + 1] = z;
    this.cand[o + 2] = radiusKm;
    this.cand[o + 3] = Math.min(1, strength);
  }

  /** Pick the UNIT_CLEAR_MAX nearest candidates into the uniform array (partial selection, no alloc). */
  commit(): void {
    const n = this.n;
    const m = Math.min(UNIT_CLEAR_MAX, n);
    for (let s = 0; s < m; s++) {
      let best = s;
      for (let k = s + 1; k < n; k++) if (this.dist[k] < this.dist[best]) best = k;
      if (best !== s) this.swap(s, best);
      const o = s * 4;
      this.discs[s].set(this.cand[o], this.cand[o + 1], this.cand[o + 2], this.cand[o + 3]);
    }
    for (let s = m; s < this.count; s++) this.discs[s].set(0, 0, 0, 0);
    this.count = m;
  }

  private swap(a: number, b: number): void {
    const t = this.dist[a];
    this.dist[a] = this.dist[b];
    this.dist[b] = t;
    for (let k = 0; k < 4; k++) {
      const v = this.cand[a * 4 + k];
      this.cand[a * 4 + k] = this.cand[b * 4 + k];
      this.cand[b * 4 + k] = v;
    }
  }
}
