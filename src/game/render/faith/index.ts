/**
 * render-faith (M3 "Profundidade"): the "Fé" map mode. See ./glsl.ts for the look.
 *
 * Data (read-only, from the snapshot; switches automatically to the richest source present):
 *  1. sim-faith's SimSnapshot.faith (FaithSnapshot: coarse RGBA8 grid R = pantheon slot, G = intensity,
 *     B = haunt of a Nume Apagado, + 256×1 palette), kept until a newer one arrives; upsampled
 *     bilinearly per sim cell and sharpened by the owner field;
 *  2. otherwise derived from the M1/M2 data: cell owner (field R,G) → PolityInfo.numeId, hold = field B
 *     (control). Cisma = Chronicle events of type "numeSplit" (or "cisma").
 * Holy Nascentes = Nascentes of living Numes (NumeInfo.nascenteId) that are not dark; Numes Apagados
 * (state "apagado") leave an ash mark on their Nascente.
 * Dev: `?fefake=1` fires a Cisma every few seconds near the view; `window.__topkingsFaith.cisma(lon, lat)`.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { project, RENDER_ORDER, unproject } from "../core/contract";
import { SIM_H, SIM_W, type NumeInfo, type SimSnapshot } from "../../sim/types";
import type { FaithSnapshot } from "../../sim/faith/types";
import { IdeaFronts } from "./ideas";
import { CRACK_SECONDS, FAITH_FRAG, FAITH_VERT, MAX_ASH, MAX_CRACKS, MAX_HOLY } from "./glsl";

/** Luminous pigment set (sRGB): gold, azure, rose, jade, violet, coral, teal, amber, lilac, sea-green… */
const PIGMENTS: [number, number, number][] = [
  [255, 196, 84],
  [96, 170, 255],
  [255, 120, 160],
  [80, 214, 150],
  [176, 128, 255],
  [255, 140, 90],
  [64, 206, 214],
  [236, 170, 60],
  [214, 160, 240],
  [120, 230, 190],
  [250, 104, 110],
  [150, 200, 255],
];
const ASH: [number, number, number] = [120, 118, 116];

function hash32(n: number): number {
  let h = (n | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

interface FaithEventLike {
  kind?: string;
  type?: string;
  lon?: number;
  lat?: number;
  id?: number;
  place?: { lon: number; lat: number };
}

/** Colour of a Nume (sRGB 0..255): pigment by id hash, a schismatic daughter shifts from its parent. */
function numeColor(id: number, parent: number): [number, number, number] {
  const base = PIGMENTS[hash32(parent > 0 ? parent : id) % PIGMENTS.length];
  if (parent <= 0) return base;
  const alt = PIGMENTS[(hash32(parent) + 1 + (hash32(id) % (PIGMENTS.length - 1))) % PIGMENTS.length];
  return [Math.round(base[0] * 0.35 + alt[0] * 0.65), Math.round(base[1] * 0.35 + alt[1] * 0.65), Math.round(base[2] * 0.35 + alt[2] * 0.65)];
}

class FaithLayer implements RenderLayer {
  readonly name = "faith";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private data = new Uint8Array(SIM_W * SIM_H * 4);
  private tex: THREE.DataTexture;
  private mat: THREE.ShaderMaterial;
  private mesh: THREE.Mesh;
  /** Softened copy of the wash drawn just above the cloud sea (unexplored land): same uniforms, uSea = 1. */
  private seaMat: THREE.ShaderMaterial;
  private seaMesh: THREE.Mesh;
  private ideas: IdeaFronts;
  private vp = new THREE.Matrix4();
  private numes = new Map<number, NumeInfo>();
  private lastVersion = -1;
  private dirty = true;
  private sinceBuild = 1e9;
  private lastEventSeq = -1;
  private nextCrack = 0;
  private fake = false;
  private fakeT = 0;
  private source: "faith" | "derived" | "none" = "none";
  private holyN = 0;
  private ashN = 0;
  private cracks = 0;
  /** Latest sim-faith payload (sent only when it changed). */
  private faith: FaithSnapshot | null = null;
  private builtFaith: FaithSnapshot | null = null;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "faith";
    this.tex = new THREE.DataTexture(this.data, SIM_W, SIM_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.wrapS = THREE.RepeatWrapping;
    this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.tex.generateMipmaps = false;
    this.tex.needsUpdate = true;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        ...(ctx.uniforms as unknown as Record<string, THREE.IUniform>),
        uInvViewProj: { value: new THREE.Matrix4() },
        tFaithCol: { value: this.tex },
        uFe: { value: 0 },
        uSea: { value: 0 },
        uHoly: { value: Array.from({ length: MAX_HOLY }, () => new THREE.Vector4()) },
        uHolyCount: { value: 0 },
        uAsh: { value: Array.from({ length: MAX_ASH }, () => new THREE.Vector4()) },
        uAshCount: { value: 0 },
        uCrackA: { value: Array.from({ length: MAX_CRACKS }, () => new THREE.Vector4()) },
        uCrackB: { value: Array.from({ length: MAX_CRACKS }, () => new THREE.Vector4(-1, 0, 0, 0)) },
      },
      vertexShader: FAITH_VERT,
      fragmentShader: FAITH_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.political + 1;
    this.mesh.visible = false;
    this.mesh.onBeforeRender = (_r, _s, cam) => {
      this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      (this.mat.uniforms.uInvViewProj.value as THREE.Matrix4).copy(this.vp).invert();
    };
    this.object.add(this.mesh);
    this.seaMat = new THREE.ShaderMaterial({
      uniforms: { ...this.mat.uniforms, uSea: { value: 1 } },
      vertexShader: FAITH_VERT,
      fragmentShader: FAITH_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.seaMesh = new THREE.Mesh(g, this.seaMat);
    this.seaMesh.frustumCulled = false;
    // just above the cloud sea (fog/index.ts CLOUD_SEA_ORDER = politicalFx + 2), below army pins and labels
    this.seaMesh.renderOrder = RENDER_ORDER.politicalFx + 3;
    this.seaMesh.visible = false;
    this.seaMesh.onBeforeRender = this.mesh.onBeforeRender;
    this.object.add(this.seaMesh);
    this.ideas = new IdeaFronts(ctx);
    this.object.add(this.ideas.object);
    try {
      this.fake = new URLSearchParams(window.location.search).get("fefake") === "1";
    } catch {
      this.fake = false;
    }
    (window as unknown as { __topkingsFaith?: unknown }).__topkingsFaith = {
      cisma: (lon = 20, lat = 30) => this.addCrack(lon, lat, (lon * 1000 + lat) | 0),
      state: () => ({ source: this.source, holy: this.holyN, ash: this.ashN, cracks: this.cracks, fe: this.mat.uniforms.uFe.value }),
    };
  }

  update(f: FrameInfo): void {
    const sim = this.ctx.sim;
    const snap = sim.snapshot;
    const want = (sim.mapMode as string) === "fe" ? 1 : 0;
    const uFe = this.mat.uniforms.uFe;
    uFe.value += (want - uFe.value) * (1 - Math.exp(-f.dt * 3.2));
    if (Math.abs(uFe.value - want) < 0.003) uFe.value = want;
    this.mesh.visible = uFe.value > 0;
    this.seaMesh.visible = uFe.value > 0 && this.ctx.uniforms.uGesso.value > 0;
    this.ideas.update(f);

    if (snap && sim.version !== this.lastVersion) {
      this.lastVersion = sim.version;
      if (snap.numes) for (const n of snap.numes) this.numes.set(n.id, n);
      if (snap.faith) this.faith = snap.faith;
      this.dirty = true;
      this.readEvents(snap);
    }
    if (this.fake && want) {
      this.fakeT -= f.dt;
      if (this.fakeT <= 0) {
        this.fakeT = 5.5;
        const c = f.uniforms.uViewCenter.value;
        const ll = unproject(c.x, c.y, { lon: 0, lat: 0 });
        this.addCrack(ll.lon + Math.sin(this.cracks * 1.7) * 6, ll.lat + Math.cos(this.cracks * 2.3) * 5, this.cracks * 7919 + 13);
      }
    }
    // rebuild only while the mode is (becoming) visible
    this.sinceBuild += f.dt;
    // the field drifts slowly: rebuild at most every 2.5 s (at once on a new Fé payload or on entering)
    const fresh = this.faith !== this.builtFaith || this.sinceBuild > 1e8;
    if (snap && this.dirty && uFe.value > 0 && (fresh || this.sinceBuild >= 2.5)) {
      this.builtFaith = this.faith;
      this.dirty = false;
      this.sinceBuild = 0;
      this.build(snap);
      this.marks(snap);
    }
  }

  private readEvents(snap: SimSnapshot): void {
    if (snap.seq === this.lastEventSeq) return;
    this.lastEventSeq = snap.seq;
    const fs = (snap as unknown as { faith?: { events?: FaithEventLike[] } | null }).faith ?? null;
    const extra = (snap as unknown as { faithEvents?: FaithEventLike[] | null }).faithEvents ?? null;
    const list: FaithEventLike[] = [...(fs?.events ?? []), ...(extra ?? [])];
    for (const e of snap.events ?? []) {
      const t = e.type as string;
      if (t === "numeSplit" || t === "cisma") list.push({ kind: "cisma", lon: e.place.lon, lat: e.place.lat, id: e.id });
    }
    for (const e of list) {
      const k = e.kind ?? e.type;
      if (k !== "cisma" && k !== "schism" && k !== "numeSplit") continue;
      const lon = e.lon ?? e.place?.lon;
      const lat = e.lat ?? e.place?.lat;
      if (lon === undefined || lat === undefined) continue;
      this.addCrack(lon, lat, e.id ?? Math.round(lon * 97 + lat * 31));
    }
  }

  private addCrack(lon: number, lat: number, seed: number): void {
    const t = this.ctx.uniforms.uAnimTime.value;
    const i = this.nextCrack++ % MAX_CRACKS;
    const h = hash32(seed);
    const ang = (h / 0xffffffff) * Math.PI;
    const half = 380 + (h % 280);
    const p = project(lon, lat);
    const A = (this.mat.uniforms.uCrackA.value as THREE.Vector4[])[i];
    const B = (this.mat.uniforms.uCrackB.value as THREE.Vector4[])[i];
    A.set(p.x - Math.cos(ang) * half, p.z - Math.sin(ang) * half, p.x + Math.cos(ang) * half, p.z + Math.sin(ang) * half);
    B.set(t, (h >>> 8) % 4096, 0, 0);
    this.cracks++;
    void CRACK_SECONDS;
  }

  /** Faith colour + hold per sim cell into the colour texture. */
  private build(snap: SimSnapshot): void {
    const fs = this.faith;
    const n = SIM_W * SIM_H;
    const d = this.data;
    const field = snap.field;
    if (fs && fs.texture.length >= fs.w * fs.h * 4) {
      // sim-faith's coarse grid (fs.w×fs.h): bilinear blend of the 4 nearest faith cells, premultiplied by
      // intensity (soft, bleeding borders), sharpened back to the coast/realm detail by the owner field
      this.source = "faith";
      const T = fs.texture;
      const P = fs.palette;
      const sx = fs.w / SIM_W;
      const sy = fs.h / SIM_H;
      for (let y = 0; y < SIM_H; y++) {
        const fy = Math.min(fs.h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
        const y0 = Math.floor(fy);
        const y1 = Math.min(fs.h - 1, y0 + 1);
        const ty = fy - y0;
        for (let x = 0; x < SIM_W; x++) {
          const fx = (x + 0.5) * sx - 0.5;
          const xf = Math.floor(fx);
          const tx = fx - xf;
          const x0 = (xf + fs.w) % fs.w;
          const x1 = (xf + 1) % fs.w;
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 0;
          const acc = (cx: number, cy: number, w: number) => {
            const o = (cy * fs.w + cx) * 4;
            const slot = T[o];
            if (!slot || !w) return;
            const k = (T[o + 1] / 255) * w;
            r += P[slot * 4] * k;
            g += P[slot * 4 + 1] * k;
            b += P[slot * 4 + 2] * k;
            a += k;
          };
          acc(x0, y0, (1 - tx) * (1 - ty));
          acc(x1, y0, tx * (1 - ty));
          acc(x0, y1, (1 - tx) * ty);
          acc(x1, y1, tx * ty);
          const i = y * SIM_W + x;
          const o = i * 4;
          if (a <= 0.004) {
            d[o + 3] = 0;
            continue;
          }
          const owned = field[o] + field[o + 1] > 0 ? 1 : 0.55;
          d[o] = r / a;
          d[o + 1] = g / a;
          d[o + 2] = b / a;
          d[o + 3] = Math.min(255, Math.round(a * 255 * owned * 1.15));
        }
      }
    } else {
      this.source = "derived";
      const colors = new Map<number, [number, number, number]>();
      const numeOf = new Map<number, number>();
      for (const p of snap.polities) if (p.numeId) numeOf.set(p.id, p.numeId);
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        const owner = field[o] + 256 * field[o + 1];
        const id = owner ? (numeOf.get(owner) ?? 0) : 0;
        if (!id) {
          d[o + 3] = 0;
          continue;
        }
        let c = colors.get(id);
        if (!c) {
          const nu = this.numes.get(id);
          c = nu && nu.state === "apagado" ? ASH : numeColor(id, nu?.parentId ?? 0);
          colors.set(id, c);
        }
        d[o] = c[0];
        d[o + 1] = c[1];
        d[o + 2] = c[2];
        // faith holds firmest in the core, thins on the frontier
        d[o + 3] = Math.min(255, 90 + field[o + 2] * 2);
      }
    }
    this.tex.needsUpdate = true;
  }

  private marks(snap: SimSnapshot): void {
    const nasc = this.ctx.assets.nascentes ?? [];
    const holy = this.mat.uniforms.uHoly.value as THREE.Vector4[];
    const ash = this.mat.uniforms.uAsh.value as THREE.Vector4[];
    let h = 0;
    let a = 0;
    // holy Nascentes: held, not dark, standing in faith land (or held at all when there is no Fé field)
    const fs = this.faith;
    for (const l of snap.nascentes) {
      if (h >= MAX_HOLY) break;
      if (!l.holder || l.state === "apagada") continue;
      const ns = nasc[l.id];
      if (!ns) continue;
      const c = this.data[(Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - ns.lat) / 180) * SIM_H))) * SIM_W + Math.min(SIM_W - 1, Math.max(0, Math.floor(((ns.lon + 180) / 360) * SIM_W)))) * 4 + 3];
      if (fs && c < 40) continue;
      const p = project(ns.lon, ns.lat);
      holy[h++].set(p.x, p.z, 90 + 60 * ns.power, Math.max(0.35, Math.min(1, l.live)));
    }
    // Numes Apagados: sim-faith's haunt centres (B = 255), else the society's faded Numes on their Nascente
    if (fs && fs.texture.length >= fs.w * fs.h * 4) {
      const ll = { lon: 0, lat: 0 };
      for (let i = 0; i < fs.w * fs.h && a < MAX_ASH; i++) {
        if (fs.texture[i * 4 + 2] < 255) continue;
        ll.lon = (((i % fs.w) + 0.5) / fs.w) * 360 - 180;
        ll.lat = 90 - ((Math.floor(i / fs.w) + 0.5) / fs.h) * 180;
        const p = project(ll.lon, ll.lat);
        ash[a++].set(p.x, p.z, 75, 0.8);
      }
    } else {
      const seen = new Set<number>();
      for (const nu of this.numes.values()) {
        if (a >= MAX_ASH || nu.state !== "apagado" || seen.has(nu.nascenteId)) continue;
        const ns = nasc[nu.nascenteId];
        if (!ns) continue;
        seen.add(nu.nascenteId);
        const p = project(ns.lon, ns.lat);
        ash[a++].set(p.x, p.z, 70, Math.min(1, Math.max(0, (snap.day - nu.bornDay) / 36500)));
      }
    }
    this.mat.uniforms.uHolyCount.value = h;
    this.mat.uniforms.uAshCount.value = a;
    this.holyN = h;
    this.ashN = a;
  }

  dispose(): void {
    this.tex.dispose();
    this.mat.dispose();
    this.seaMat.dispose();
    this.mesh.geometry.dispose();
    this.ideas.dispose();
    const w = window as unknown as { __topkingsFaith?: unknown };
    delete w.__topkingsFaith;
  }
}

export function createFaithLayer(ctx: LayerContext): RenderLayer | null {
  return new FaithLayer(ctx);
}
