/**
 * "Povos que chegam" (GDD §4, decision 2026-11-29): arriving bands read on the map as a MOVING CAMP
 * (the stage-0 miniature of the cities layer, with its carried banner and fire smoke, at fixed km
 * size; a fixed-screen-size tent standard far out) travelling along a dotted painted trail from where
 * it came. When it settles, a gold ring and a burst of dust pop where it stopped.
 *
 * This module owns the data adapter (the sim's arrivals list, or a local fake behind ?w2fake=1) and
 * the trail / settle-pop batch (1 instanced draw call). The camp itself is injected by the cities
 * layer as a mobile stage-0 town with an id above ARRIVAL_ID_BASE.
 */
import * as THREE from "three";
import { project, RENDER_ORDER, W } from "../core/contract";
import { LUME_GLSL } from "../lume/glsl";
import type { FakeMode } from "./fake";
import type { SimSnapshot } from "../../sim/types";

/** Town ids at or above this are arriving bands (sim settlement ids stay far below). */
export const ARRIVAL_ID_BASE = 0x40000000;

export interface ArrivalView {
  /** Stable key of the trek (the wandering band's polity id). */
  id: number;
  /** Its camp in the SettlementBlock (0 = none: the cities layer injects a camp of its own). */
  settlementId: number;
  lon: number;
  lat: number;
  originLon: number;
  originLat: number;
  toLon: number;
  toLat: number;
  color: [number, number, number];
}

/** The sim's peoples on the move (SimSnapshot.arrivals), or null when the snapshot has none. */
export function readArrivals(snap: SimSnapshot): ArrivalView[] | null {
  const list = snap.arrivals;
  if (!list) return null;
  return list.map((a) => ({
    id: a.polityId,
    settlementId: a.settlementId,
    lon: a.lon,
    lat: a.lat,
    originLon: a.fromLon,
    originLat: a.fromLat,
    toLon: a.toLon,
    toLat: a.toLat,
    color: [a.color[0], a.color[1], a.color[2]],
  }));
}

/** Fake arrivals (dev only, ?w2fake): three bands walk toward the fake cradles and settle, in a loop. */
const FAKE_ROUTES: { o: [number, number]; d: [number, number]; color: [number, number, number] }[] = [
  { o: [38.2, 35.6], d: [43.2, 33.9], color: [222, 168, 52] },
  { o: [14.6, 52.6], d: [11.0, 50.55], color: [168, 64, 120] },
  { o: [34.6, 26.4], d: [31.95, 29.05], color: [60, 150, 170] },
];
const FAKE_PERIOD = 46;
const FAKE_WALK = 36;

export function fakeArrivals(t: number, mode: FakeMode): ArrivalView[] {
  if (!mode) return [];
  const out: ArrivalView[] = [];
  FAKE_ROUTES.forEach((r, i) => {
    const lt = (t + i * 9) % FAKE_PERIOD;
    if (lt > FAKE_WALK) return; // settled: gone until the next loop
    const cycle = Math.floor((t + i * 9) / FAKE_PERIOD);
    const k = lt / FAKE_WALK;
    // a wandering road: a gentle sideways bend that peaks mid-way
    const bend = Math.sin(k * Math.PI) * 0.35 * (i % 2 ? 1 : -1);
    const dx = r.d[0] - r.o[0];
    const dy = r.d[1] - r.o[1];
    const len = Math.hypot(dx, dy) || 1;
    out.push({
      id: i + 1 + cycle * 8,
      settlementId: 0,
      lon: r.o[0] + dx * k - (dy / len) * bend,
      lat: r.o[1] + dy * k + (dx / len) * bend,
      originLon: r.o[0],
      originLat: r.o[1],
      toLon: r.d[0],
      toLat: r.d[1],
      color: r.color,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Trail + settle pop batch
// ---------------------------------------------------------------------------------------------

const VERT = LUME_GLSL + /* glsl */ `
attribute vec4 iA;   // x, z, dir (rad), kind (0 trail dab, 1 settle ring, 2 settle dust)
attribute vec4 iB;   // r, g, b (0..1), fade (0..1)
attribute vec4 iC;   // size km, min size CSS px, bornAt (uAnimTime s), seed
varying vec2 vQ;
flat varying float vKind;
flat varying vec3 vCol;
varying float vA;
varying float vLife;
void main() {
  vec2 c = lumeNearest(iA.xy);
  vec2 ll = xzToLonLat(c);
  float kind = iA.w;
  float gy = max(groundY(c), 0.0);
  float kmpp = kmPerPixelAt(vec3(c.x, gy, c.y));
  float size = max(iC.x, iC.y * kmpp);
  float a = iB.w * (1.0 - gessoAt(ll));
  float life = 0.0;
  vec2 q = position.xy;
  vec2 off = vec2(0.0);
  if (kind > 0.5) {
    life = clamp((uAnimTime - iC.z) / (kind < 1.5 ? 1.8 : 2.4), 0.0, 1.0);
    if (uAnimTime < iC.z || life >= 1.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
    if (kind < 1.5) {
      size *= 0.35 + 1.25 * (1.0 - pow(1.0 - life, 3.0));
      a *= 1.0 - life;
    } else {
      // dust dabs fly outward and settle
      float ang = iC.w * 6.2831853;
      off = vec2(cos(ang), sin(ang)) * size * 2.2 * (1.0 - pow(1.0 - life, 2.0));
      size *= 0.55 + 0.6 * life;
      a *= smoothstep(0.0, 0.08, life) * (1.0 - life) * 0.8;
    }
  }
  if (a < 0.004) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  // dabs lie along the trail; rings and dust are round
  float cs = cos(iA.z), sn = sin(iA.z);
  vec2 local = kind < 0.5 ? vec2(q.x * 1.7, q.y) : q;
  vec2 rot = vec2(local.x * cs - local.y * sn, local.x * sn + local.y * cs) * size;
  vec2 xz = c + off + rot;
  vec3 world = vec3(xz.x, max(groundY(xz), 0.0) + 0.004 * uExaggeration + 0.0006 * kmpp, xz.y);
  vQ = q;
  vKind = kind;
  vCol = iB.rgb;
  vA = a;
  vLife = life;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

const FRAG = LUME_GLSL + /* glsl */ `
varying vec2 vQ;
flat varying float vKind;
flat varying vec3 vCol;
varying float vA;
varying float vLife;
void main() {
  float r = length(vQ);
  vec3 ink = vec3(0.075, 0.05, 0.035);
  vec3 cream = vec3(1.0, 0.93, 0.76);
  vec3 col;
  float a;
  if (vKind < 0.5) {
    // a painted dab: band colour core, cream edge, thin ink rim (reads on every ground)
    float aa = fwidth(r) * 1.2;
    // + a soft ink halo outside it so the dotted road reads on sand, snow and realm wash alike
    float body = 1.0 - smoothstep(0.84 - aa, 0.84 + aa, r);
    float core = 1.0 - smoothstep(0.42 - aa, 0.42 + aa, r);
    float rim = smoothstep(0.62 - aa, 0.7 + aa, r);
    float halo = (1.0 - smoothstep(0.84, 1.0, r)) * 0.4;
    col = mix(mix(cream, srgb2lin(vCol) * 1.15, core), ink, rim * 0.9);
    a = max(body, halo) * vA;
    col = mix(ink, col, body);
  } else if (vKind < 1.5) {
    // settle ring: a gold band with a soft inner glow
    float ring = smoothstep(0.62, 0.8, r) * (1.0 - smoothstep(0.86, 0.98, r));
    float glow = (1.0 - smoothstep(0.0, 0.8, r)) * 0.35 * (1.0 - vLife);
    col = mix(LUME_GOLD_HOT, srgb2lin(vCol), 0.25) * (1.0 + glow * 2.0);
    a = clamp(ring + glow, 0.0, 1.0) * vA;
  } else {
    // dust: warm ochre puff
    float d = 1.0 - smoothstep(0.2, 1.0, r);
    col = vec3(0.62, 0.48, 0.3);
    a = d * d * vA;
  }
  if (a < 0.003) discard;
  gl_FragColor = vec4(col * a, a);
}
`;

interface Pop {
  x: number;
  z: number;
  col: [number, number, number];
  at: number;
}

const CAP0 = 1024;

export class ArrivalTrails {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.InstancedBufferGeometry();
  private cap = 0;
  private a = new Float32Array(0);
  private b = new Float32Array(0);
  private c = new Float32Array(0);
  private n = 0;
  private pops: Pop[] = [];
  private origins = new Map<number, { x: number; z: number; tx: number; tz: number }>();
  private xz = { x: 0, z: 0 };
  readonly material: THREE.ShaderMaterial;

  constructor(uniforms: Record<string, THREE.IUniform>) {
    const quad = new THREE.PlaneGeometry(2, 2);
    for (const k of Object.keys(quad.attributes)) this.geo.setAttribute(k, quad.getAttribute(k));
    this.geo.setIndex(quad.getIndex());
    this.material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      // a map symbol: drawn over the ground, the trees and the realm wash (under the cloud sea)
      depthTest: false,
      depthWrite: false,
      // the quad is laid into the ground plane (x,y -> x,z), which flips its winding: draw both faces
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.politicalFx - 2;
    this.mesh.name = "cities.arrivalTrails";
    this.ensure(CAP0);
    this.geo.instanceCount = 0;
  }

  private ensure(n: number): void {
    if (n <= this.cap) return;
    let cap = Math.max(CAP0, this.cap);
    while (cap < n) cap *= 2;
    const grow = (old: Float32Array) => {
      const arr = new Float32Array(cap * 4);
      arr.set(old);
      return arr;
    };
    this.a = grow(this.a);
    this.b = grow(this.b);
    this.c = grow(this.c);
    if (this.cap > 0) this.geo.dispose();
    for (const [k, d] of [["iA", this.a], ["iB", this.b], ["iC", this.c]] as const) {
      const attr = new THREE.InstancedBufferAttribute(d, 4);
      attr.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(k, attr);
    }
    this.cap = cap;
  }

  private push(x: number, z: number, dir: number, kind: number, col: [number, number, number], fade: number, km: number, px: number, born: number, seed: number): void {
    this.ensure(this.n + 1);
    const o = this.n * 4;
    this.a.set([x, z, dir, kind], o);
    this.b.set([col[0] / 255, col[1] / 255, col[2] / 255, fade], o);
    this.c.set([km, px, born, seed], o);
    this.n++;
  }

  /** Remembers where a band came from and where it heads (projected once per trek). */
  origin(id: number, lon: number, lat: number, toLon: number, toLat: number): void {
    if (this.origins.has(id)) return;
    project(lon, lat, this.xz);
    const x = this.xz.x;
    const z = this.xz.z;
    project(toLon, toLat, this.xz);
    this.origins.set(id, { x, z, tx: this.xz.x, tz: this.xz.z });
  }

  forget(id: number): void {
    this.origins.delete(id);
  }

  /** The band settled where its camp stood: gold ring + dust. */
  settle(x: number, z: number, col: [number, number, number], now: number): void {
    this.pops.push({ x, z, col: [col[0], col[1], col[2]], at: now });
  }

  /**
   * Rebuilds the trail dabs every frame (a few bands × ≤90 dabs): spacing is a map-symbol rhythm
   * (~15 CSS px, at least 3 km; dabs at least ~5 CSS px), the older end fades toward the origin.
   */
  update(heads: { id: number; x: number; z: number; col: [number, number, number] }[], kmpp: number, now: number): void {
    this.n = 0;
    const step = Math.max(3, kmpp * 16);
    for (const h of heads) {
      const o = this.origins.get(h.id);
      if (!o) continue;
      let ox = o.x;
      ox += W * Math.round((h.x - ox) / W);
      const dx = h.x - ox;
      const dz = h.z - o.z;
      const len = Math.hypot(dx, dz);
      // the road still ahead: sparse faint dabs toward where they head
      let tx = o.tx;
      tx += W * Math.round((h.x - tx) / W);
      const ax = tx - h.x;
      const az = o.tz - h.z;
      const alen = Math.hypot(ax, az);
      const headGap0 = Math.max(2.4, kmpp * 10);
      if (alen > step * 2) {
        const ang = Math.atan2(az, ax);
        const n = Math.min(40, Math.floor((alen - headGap0) / (step * 1.6)));
        for (let i = 1; i <= n; i++) {
          const d = headGap0 + i * step * 1.6;
          const k = d / alen;
          this.push(h.x + ax * k, h.z + az * k, ang, 0, h.col, 0.62 * (1 - 0.5 * k), 0.4, 2.4, 0, 100 + i);
        }
      }
      if (len < step * 1.5) continue;
      // a painted road bends a little (deterministic per band)
      const bend = ((h.id * 2654435761) >>> 0) / 4294967296 - 0.5;
      const nx = -dz / len;
      const nz = dx / len;
      const count = Math.min(90, Math.floor(len / step));
      // keep the dabs off the camp itself (its footprint is ~3 km)
      const headGap = Math.max(2.4, kmpp * 10);
      for (let i = 0; i < count; i++) {
        const s = (len - headGap - i * step) / len;
        if (s <= 0) break;
        const sw = Math.sin(s * Math.PI) * bend * len * 0.12;
        const x = ox + dx * s + nx * sw;
        const z = o.z + dz * s + nz * sw;
        const dsw = Math.cos(s * Math.PI) * Math.PI * bend * 0.12;
        const tang = Math.atan2(dz / len + nz * dsw, dx / len + nx * dsw);
        const fade = 0.5 + 0.5 * Math.pow(Math.max(0, s), 0.8);
        this.push(x, z, tang, 0, h.col, fade * (i < 2 ? 0.6 + 0.2 * i : 1), 0.55, 3.2, 0, i);
      }
    }
    this.pops = this.pops.filter((p) => now - p.at < 2.6);
    for (const p of this.pops) {
      this.push(p.x, p.z, 0, 1, p.col, 1, 3.2, 26, p.at, 0);
      for (let k = 0; k < 8; k++) this.push(p.x, p.z, 0, 2, p.col, 1, 0.9, 5, p.at + k * 0.03, (k + 0.37 * (k % 3)) / 8);
    }
    for (const k of ["iA", "iB", "iC"]) (this.geo.getAttribute(k) as THREE.InstancedBufferAttribute).needsUpdate = true;
    this.geo.instanceCount = this.n;
  }

  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
  }
}
