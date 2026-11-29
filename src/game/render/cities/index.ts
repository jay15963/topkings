/**
 * render-world2 / cities (docs/M1-SPEC.md §6, GDD §9 "Cidades"): city miniatures in 5 stages
 * (acampamento → aldeia → vila → cidade → grande cidade/capital) built in code per SettlementStyle
 * and tinted by the civ palette, at FIXED km size (camp ~3, aldeia ~5, vila ~8, cidade ~12, grande
 * ~18 km footprint). Growth: new buildings rise one by one inside timber scaffolds with dust; walls
 * replace the palisade; fields patchwork moves outward and follows the seasons. Chimney smoke,
 * camp fires, candle-lit windows at night (bloom), a warm night glow. Band camps glide along their
 * migrations (anchors are eased in a float texture, no rebuild).
 *
 * 4 draw calls (box kit, round kit, fields, puffs), all instanced; instance buffers are rebuilt only
 * when the visible set or a town's stage changes.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer } from "../core/contract";
import { RENDER_ORDER, project, unproject, W } from "../core/contract";
import type { PolityInfo, SettlementBlock } from "../../sim/types";
import { SETTLEMENT_FLAG, SETTLEMENT_STYLES } from "../../sim/types";
import { buildBoxKit, buildFieldKit, buildPuffKit, buildRoundKit } from "./geometry";
import { buildTownPlan, GEO_BOX, STAGE_FOOTPRINT_KM, type TownPlan } from "./layout";
import { BUILD_FRAG, BUILD_VERT, FIELD_FRAG, FIELD_VERT, PUFF_FRAG, PUFF_VERT } from "./shaders";
import { FAKE_COLORS, fakeMode, fakeSettlements } from "./fake";
import { RiverClearance } from "./rivers";
import { MARK_FRAG, MARK_VERT } from "./marks";

/** Map standards draw above the miniatures and the political fills, below stamps, the cloud sea and labels. */
const MARK_ORDER = RENDER_ORDER.politicalFx - 1;

const SLOTS_PER_ROW = 256;
const NEVER = 1e9;
const LONG_AGO = -1e6;

interface Town {
  id: number;
  slot: number;
  stage: number;
  /** Stage shown before the latest change (−1 = founded now, −2 = already there when first seen). */
  prevStage: number;
  growAt: number;
  style: number;
  flags: number;
  polity: number;
  lon: number;
  lat: number;
  /** Displayed anchor (eased toward lon/lat for mobile camps). */
  x: number;
  z: number;
  tx: number;
  tz: number;
  col: [number, number, number];
  tcol: [number, number, number];
  plan: TownPlan | null;
  seen: number;
  visible: boolean;
  /** Its estandarte is drawn (zoomed out: the miniature is too small to read). */
  marked: boolean;
}

/** A growable instanced batch (one InstancedBufferGeometry + named vec4 attributes). */
class Batch {
  readonly geo = new THREE.InstancedBufferGeometry();
  readonly mesh: THREE.Mesh;
  private cap = 0;
  data: Record<string, Float32Array> = {};
  count = 0;

  constructor(
    private kit: THREE.BufferGeometry,
    private names: string[],
    mat: THREE.ShaderMaterial,
    order: number,
    name: string,
  ) {
    for (const k of Object.keys(kit.attributes)) this.geo.setAttribute(k, kit.getAttribute(k));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.name = name;
    this.ensure(256);
    this.geo.instanceCount = 0;
  }

  ensure(n: number): void {
    if (n <= this.cap) return;
    let cap = Math.max(256, this.cap);
    while (cap < n) cap *= 2;
    for (const k of this.names) {
      const old = this.data[k];
      const arr = new Float32Array(cap * 4);
      if (old) arr.set(old);
      this.data[k] = arr;
    }
    if (this.cap > 0) this.geo.dispose(); // frees the old GPU buffers (re-uploaded below)
    for (const k of this.names) {
      const a = new THREE.InstancedBufferAttribute(this.data[k], 4);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(k, a);
    }
    this.cap = cap;
  }

  push(...vals: number[][]): void {
    this.ensure(this.count + 1);
    const o = this.count * 4;
    for (let i = 0; i < this.names.length; i++) this.data[this.names[i]].set(vals[i], o);
    this.count++;
  }

  commit(): void {
    for (const k of this.names) {
      const a = this.geo.getAttribute(k) as THREE.InstancedBufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(1, this.count) * 4);
      a.needsUpdate = true;
    }
    this.geo.instanceCount = this.count;
  }

  dispose(): void {
    this.geo.dispose();
    this.kit.dispose();
  }
}

class CitiesLayer implements RenderLayer {
  readonly name = "cities";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private towns = new Map<number, Town>();
  private freeSlots: number[] = [];
  private nextSlot = 0;
  private slotData: Float32Array;
  private slotTex: THREE.DataTexture;
  private slotRows = 8;
  private tSlots: { value: THREE.DataTexture };
  private mats: THREE.ShaderMaterial[] = [];
  private box: Batch;
  private round: Batch;
  private fields: Batch;
  private puffs: Batch;
  private marks: Batch;
  private marksDirty = true;
  private lastVersion = -1;
  private primed = false;
  private syncNo = 0;
  private dirty = true;
  private rebuildAt = NEVER;
  private fake = fakeMode();
  private fakeT = 0;
  private fakeTick = 0;
  private maxInstances: number;
  private xz = { x: 0, z: 0 };
  private ll = { lon: 0, lat: 0 };
  private riverClear: RiverClearance;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.object.name = "cities";
    this.riverClear = new RiverClearance(ctx.assets.rivers);
    this.maxInstances = ctx.quality === "low" ? 9000 : ctx.quality === "mid" ? 18000 : 30000;
    this.slotData = new Float32Array(SLOTS_PER_ROW * 2 * 4 * this.slotRows);
    this.slotTex = this.makeSlotTex();
    this.tSlots = { value: this.slotTex };
    const base = { ...ctx.uniforms, tSlots: this.tSlots } as unknown as Record<string, THREE.IUniform>;
    const mk = (vert: string, frag: string, extra: Record<string, THREE.IUniform>, opts: Partial<THREE.ShaderMaterialParameters> = {}) => {
      const m = new THREE.ShaderMaterial({ uniforms: { ...base, ...extra }, vertexShader: vert, fragmentShader: frag, ...opts });
      this.mats.push(m);
      return m;
    };
    const boxMat = mk(BUILD_VERT, BUILD_FRAG, { uKit: { value: 0 } }, { side: THREE.DoubleSide });
    const roundMat = mk(BUILD_VERT, BUILD_FRAG, { uKit: { value: 1 } }, { side: THREE.DoubleSide });
    const fieldMat = mk(FIELD_VERT, FIELD_FRAG, {}, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const puffMat = mk(PUFF_VERT, PUFF_FRAG, {}, {
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const B = ["iA", "iB", "iC", "iD"];
    this.box = new Batch(buildBoxKit(), B, boxMat, RENDER_ORDER.cities, "cities.box");
    this.round = new Batch(buildRoundKit(), B, roundMat, RENDER_ORDER.cities, "cities.round");
    this.fields = new Batch(buildFieldKit(), ["iA", "iB", "iD"], fieldMat, RENDER_ORDER.cities - 1, "cities.fields");
    this.puffs = new Batch(buildPuffKit(), ["iA", "iB", "iD"], puffMat, RENDER_ORDER.cities + 1, "cities.puffs");
    const markMat = mk(MARK_VERT, MARK_FRAG, {}, {
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.marks = new Batch(buildPuffKit(), ["iA", "iB"], markMat, MARK_ORDER, "cities.marks");
    for (const b of [this.fields, this.box, this.round, this.puffs, this.marks]) this.object.add(b.mesh);
  }

  private makeSlotTex(): THREE.DataTexture {
    const t = new THREE.DataTexture(this.slotData, SLOTS_PER_ROW * 2, this.slotRows, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  private allocSlot(): number {
    const s = this.freeSlots.pop() ?? this.nextSlot++;
    if (s >= this.slotRows * SLOTS_PER_ROW) {
      const rows = this.slotRows * 2;
      const data = new Float32Array(SLOTS_PER_ROW * 2 * 4 * rows);
      data.set(this.slotData);
      this.slotData = data;
      this.slotRows = rows;
      this.slotTex.dispose();
      this.slotTex = this.makeSlotTex();
      this.tSlots.value = this.slotTex;
    }
    return s;
  }

  private writeSlot(t: Town, alive: boolean): void {
    const o = t.slot * 8;
    const d = this.slotData;
    d[o] = t.x;
    d[o + 1] = t.z;
    d[o + 2] = alive ? 1 : 0;
    d[o + 3] = 0;
    d[o + 4] = t.col[0] / 255;
    d[o + 5] = t.col[1] / 255;
    d[o + 6] = t.col[2] / 255;
    d[o + 7] = 1;
  }

  // ---------------------------------------------------------------- data in

  private source(f: FrameInfo): { block: SettlementBlock; colors: (id: number) => [number, number, number] } | null {
    const snap = this.ctx.sim.snapshot;
    if (snap && snap.settlements.count > 0) {
      if (snap.seq === this.lastVersion) return null;
      this.lastVersion = snap.seq;
      const map = new Map<number, PolityInfo>();
      for (const p of snap.polities) map.set(p.id, p);
      return {
        block: snap.settlements,
        colors: (id) => {
          const p = map.get(id);
          return p ? [p.color[0], p.color[1], p.color[2]] : [150, 140, 130];
        },
      };
    }
    if (!this.fake) return null;
    this.fakeT += f.dt;
    this.fakeTick += f.dt;
    if (this.fakeTick < 0.25 && this.primed) return null;
    this.fakeTick = 0;
    return { block: fakeSettlements(this.fakeT, this.fake), colors: (id) => FAKE_COLORS[id] ?? [150, 140, 130] };
  }

  private sync(block: SettlementBlock, colors: (id: number) => [number, number, number], now: number): void {
    const stamp = ++this.syncNo;
    for (let i = 0; i < block.count; i++) {
      const id = block.id[i];
      let t = this.towns.get(id);
      const stage = block.stage[i];
      const lon = block.lon[i];
      const lat = block.lat[i];
      project(lon, lat, this.xz);
      if (!t) {
        const col = colors(block.polityId[i]);
        t = {
          id,
          slot: this.allocSlot(),
          stage,
          prevStage: this.primed ? -1 : -2,
          growAt: now,
          style: block.style[i],
          flags: block.flags[i],
          polity: block.polityId[i],
          lon,
          lat,
          x: this.xz.x,
          z: this.xz.z,
          tx: this.xz.x,
          tz: this.xz.z,
          col: [col[0], col[1], col[2]],
          tcol: col,
          plan: null,
          seen: stamp,
          visible: false,
          marked: false,
        };
        // a town that arrives having just grown plays its last stage-up
        if (!this.primed && block.flags[i] & SETTLEMENT_FLAG.grew && stage > 0) t.prevStage = stage - 1;
        this.towns.set(id, t);
        this.dirty = true;
      } else {
        if (stage !== t.stage) {
          t.prevStage = t.stage;
          t.stage = stage;
          t.growAt = now;
          this.dirty = true;
        }
        if (block.style[i] !== t.style) {
          t.style = block.style[i];
          t.plan = null;
          this.dirty = true;
        }
        t.flags = block.flags[i];
        t.polity = block.polityId[i];
        t.tcol = colors(t.polity);
        t.seen = stamp;
        // wrap-safe target (camps crossing ±180)
        let tx = this.xz.x;
        tx += W * Math.round((t.x - tx) / W);
        t.tx = tx;
        t.tz = this.xz.z;
        t.lon = lon;
        t.lat = lat;
        // a settlement that jumps far (founding elsewhere, id reuse): snap
        if (Math.hypot(t.tx - t.x, t.tz - t.z) > 400) {
          t.x = t.tx;
          t.z = t.tz;
        }
      }
    }
    for (const [id, t] of this.towns) {
      if (t.seen !== stamp) {
        this.writeSlot(t, false);
        this.freeSlots.push(t.slot);
        this.towns.delete(id);
        this.dirty = true;
      }
    }
    this.primed = true;
  }

  private planOf(t: Town): TownPlan {
    if (t.plan) return t.plan;
    const style = SETTLEMENT_STYLES[t.style] ?? "timber";
    const ax = t.tx;
    const az = t.tz;
    const segs = this.riverClear.near(t.lon, t.lat);
    const land = (dx: number, dz: number) => {
      if (!RiverClearance.clear(segs, ax + dx, az + dz, 0.25)) return false;
      unproject(ax + dx, az + dz, this.ll);
      return this.ctx.assets.isLand(this.ll.lon, this.ll.lat);
    };
    // a town whose anchor sits in a river / the sea moves its heart to the nearest dry bank
    let ox = 0;
    let oz = 0;
    if (style !== "stilts" && !land(0, 0)) {
      search: for (let r = 1.5; r <= 9; r += 1.5) {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          if (land(Math.cos(a) * r, Math.sin(a) * r) && land(Math.cos(a) * (r + 1.2), Math.sin(a) * (r + 1.2))) {
            ox = Math.cos(a) * (r + 0.6);
            oz = Math.sin(a) * (r + 0.6);
            break search;
          }
        }
      }
    }
    const plan = buildTownPlan(t.id, style, (dx, dz) => land(dx + ox, dz + oz));
    if (ox !== 0 || oz !== 0) {
      for (const p of [...plan.parts, ...plan.fields, ...plan.emitters]) {
        p.dx += ox;
        p.dz += oz;
      }
    }
    t.plan = plan;
    return plan;
  }

  // ---------------------------------------------------------------- instances

  private rebuild(now: number): void {
    this.box.count = 0;
    this.round.count = 0;
    this.fields.count = 0;
    this.puffs.count = 0;
    let budget = this.maxInstances;
    let nextEnd = NEVER;
    for (const t of this.towns.values()) {
      if (!t.visible) continue;
      const plan = this.planOf(t);
      const s = t.stage;
      const ps = t.prevStage;
      const animating = ps >= -1 && now - t.growAt < 14;
      const was = (min: number, max: number) => ps >= 0 && min <= ps && ps <= max;
      const is = (min: number, max: number) => min <= s && s <= max;
      // stagger: new parts rise one by one; at most ~7 s for a whole stage
      let newCount = 0;
      if (animating) for (const p of plan.parts) if (is(p.minStage, p.maxStage) && !was(p.minStage, p.maxStage)) newCount++;
      const step = newCount > 0 ? Math.min(0.16, 7 / newCount) : 0;
      let k = 0;
      let dust = 0;
      const style = t.style;
      for (const p of plan.parts) {
        const alive = is(p.minStage, p.maxStage);
        const wasAlive = was(p.minStage, p.maxStage);
        let born = LONG_AGO;
        let dies = NEVER;
        if (alive) {
          if (animating && !wasAlive) born = t.growAt + 0.3 + step * k++;
        } else if (animating && wasAlive) {
          dies = t.growAt + 0.2;
        } else continue;
        if (budget-- <= 0) break;
        const b = p.geo === GEO_BOX ? this.box : this.round;
        const seed = ((t.id * 131 + k * 17 + p.order * 7) % 997) / 997;
        b.push([p.dx, p.dz, p.rot, t.slot], [p.w, p.d, p.h, p.roofH], [p.mat, p.shape, p.stilt, seed], [born, dies, style, 0]);
        if (born > LONG_AGO && dust < 24 && (k & 1) === 0) {
          dust++;
          this.puffs.push([p.dx, p.dz, t.slot, 2], [0.0, Math.max(p.w, p.d) * 0.7, 0, seed], [born, NEVER, 0, 0]);
        }
      }
      for (const fl of plan.fields) {
        const alive = is(fl.minStage, fl.maxStage);
        const wasAlive = was(fl.minStage, fl.maxStage);
        let born = LONG_AGO;
        let dies = NEVER;
        if (alive) {
          if (animating && !wasAlive) born = t.growAt + 0.5 + ((fl.dx * 13.1 + fl.dz * 7.3) % 1 + 1) % 1 * 3;
        } else if (animating && wasAlive) dies = t.growAt;
        else continue;
        if (budget-- <= 0) break;
        this.fields.push([fl.dx, fl.dz, fl.rot, t.slot], [fl.w, fl.d, fl.crop, ((fl.dx * 3.7 + fl.dz) % 1 + 1) % 1], [born, dies, style, 0]);
      }
      let e = 0;
      for (const em of plan.emitters) {
        if (!is(em.minStage, em.maxStage)) continue;
        const born = animating && !was(em.minStage, em.maxStage) ? t.growAt + 2 + 0.3 * e : LONG_AGO;
        const n = em.kind === 1 ? 3 : 4;
        for (let i = 0; i < n; i++) {
          const size = em.kind === 1 ? 0.12 : 0.16;
          this.puffs.push([em.dx, em.dz, t.slot, em.kind], [em.h, size, i / n, (e * 0.37 + i * 0.11) % 1], [born, NEVER, 0, 0]);
        }
        if (em.kind === 1) this.puffs.push([em.dx, em.dz, t.slot, 0], [em.h + 0.01, 0.2, 0.5, 0.3], [born, NEVER, 0, 0]);
        e++;
      }
      if (s >= 1) this.puffs.push([0, 0, t.slot, 3], [0, STAGE_FOOTPRINT_KM[s] * 0.55, 0, 0], [animating ? t.growAt : LONG_AGO, NEVER, 0, 0]);
      if (animating) nextEnd = Math.min(nextEnd, t.growAt + 14.5);
      if (budget <= 0) break;
    }
    for (const b of [this.box, this.round, this.fields, this.puffs]) b.commit();
    this.rebuildAt = nextEnd;
  }

  private rebuildMarks(): void {
    const m = this.marks;
    m.count = 0;
    for (const t of this.towns.values()) {
      if (!t.marked) continue;
      const cap = t.flags & SETTLEMENT_FLAG.capital ? 1 : 0;
      // pop only for a real stage-up seen live (not on load or for a new founding)
      const grewAt = t.prevStage >= 0 && t.stage > t.prevStage ? t.growAt : LONG_AGO;
      m.push([t.slot, t.stage, cap, grewAt], [(t.id % 997) / 997, 0, 0, 0]);
    }
    m.commit();
  }

  update(f: FrameInfo): void {
    const now = f.uniforms.uAnimTime.value;
    const src = this.source(f);
    if (src) this.sync(src.block, src.colors, now);
    if (this.towns.size === 0) {
      if (this.box.count + this.round.count + this.fields.count + this.puffs.count + this.marks.count > 0) {
        this.towns.clear();
        this.rebuild(now);
        this.rebuildMarks();
      }
      return;
    }
    // ease anchors (migrating camps) and colours (a town changing hands)
    const kPos = 1 - Math.exp(-f.dt * 1.2);
    const kCol = 1 - Math.exp(-f.dt * 2.0);
    const v = f.view;
    const b = v.visibleBoundsXZ;
    const mx = (b.maxX - b.minX) * 0.15 + 20;
    const mz = (b.maxZ - b.minZ) * 0.15 + 20;
    const kmpp = Math.max(1e-6, v.kmPerPixel);
    // standards: fewer and only the bigger towns when zoomed far out (capitals always)
    const minMarkStage = kmpp > 14 ? 3 : kmpp > 5 ? 2 : kmpp > 2 ? 1 : 0;
    let slotsChanged = false;
    for (const t of this.towns.values()) {
      let changed = src !== null;
      if (t.x !== t.tx || t.z !== t.tz) {
        t.x += (t.tx - t.x) * kPos;
        t.z += (t.tz - t.z) * kPos;
        if (Math.abs(t.tx - t.x) + Math.abs(t.tz - t.z) < 0.01) {
          t.x = t.tx;
          t.z = t.tz;
        }
        changed = true;
      }
      for (let c = 0; c < 3; c++) {
        const d = t.tcol[c] - t.col[c];
        if (d !== 0) {
          t.col[c] = Math.abs(d) < 0.5 ? t.tcol[c] : t.col[c] + d * kCol;
          changed = true;
        }
      }
      // visibility: in view (any wrap copy); miniature at least ~1.5 px wide, standard while < ~44 px
      const footPx = (STAGE_FOOTPRINT_KM[t.stage] ?? 3) / kmpp;
      const x = t.x + W * Math.round((v.centerX - t.x) / W);
      const inView = x > b.minX - mx && x < b.maxX + mx && t.z > b.minZ - mz && t.z < b.maxZ + mz;
      const vis = inView && footPx > 1.5;
      if (vis !== t.visible) {
        t.visible = vis;
        this.dirty = true;
      }
      const marked = inView && footPx < 44 && (t.stage >= minMarkStage || (t.flags & SETTLEMENT_FLAG.capital) !== 0);
      if (marked !== t.marked) {
        t.marked = marked;
        this.marksDirty = true;
      }
      if (changed) {
        this.writeSlot(t, true);
        slotsChanged = true;
      }
    }
    if (slotsChanged) this.slotTex.needsUpdate = true;
    if (this.dirty || now >= this.rebuildAt) {
      this.marksDirty = this.marksDirty || this.dirty;
      this.dirty = false;
      this.rebuild(now);
      this.slotTex.needsUpdate = true;
    }
    if (this.marksDirty) {
      this.marksDirty = false;
      this.rebuildMarks();
    }
  }

  dispose(): void {
    for (const b of [this.box, this.round, this.fields, this.puffs, this.marks]) b.dispose();
    for (const m of this.mats) m.dispose();
    this.slotTex.dispose();
  }
}

export function createCitiesLayer(ctx: LayerContext): RenderLayer | null {
  return new CitiesLayer(ctx);
}
