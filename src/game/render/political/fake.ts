/**
 * DEV ONLY (`?polfake=1`): a fake political world so render-political can be built and screenshotted
 * before the real simulation exists. It produces the same data the layer consumes from a SimSnapshot
 * (field RGBA8 + polities + transfers) on the real grid (SIM_W × SIM_H): ~70 polities grown over land
 * by a terrain-cost Dijkstra, frontier growth with flips, contested borders, unrest, and periodic
 * stamp (union) / crack (secession) transfers. Never used unless the URL asks for it.
 * Not simulation code: it lives in the renderer and may use floats freely (but is seeded anyway).
 */
import type { WorldAssets } from "../../world/types";
import type { CultureInfo } from "../../sim/types";
import {
  FIELD_FLAG,
  SIM_CELLS,
  SIM_CELL_KM_Y,
  SIM_H,
  SIM_W,
  simLatOf,
  simLonOf,
  type LabelSpec,
  type PolityStage,
  type RGB,
  type TransferFx,
} from "../../sim/types";
import type { PolityLite, PoliticalInput } from "./input";
import { oklchToSrgb } from "./palette";

const SYL = ["ka", "ru", "to", "ma", "ve", "ssa", "ith", "ra", "ol", "en", "dra", "mi", "su", "no", "ké", "lô", "vã", "zu", "tal", "ri", "an", "ço", "bé", "ur", "ões", "ín"];

function mulberry(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FakePolity {
  id: number;
  hue: number;
  color: RGB;
  name: string;
  area: number;
  lume: number;
  unrest: number;
  cultureId: number;
  capital: number;
}

/** Minimal binary heap (cost → cell, polity). */
class Heap {
  k = new Float32Array(1 << 16);
  v = new Int32Array(1 << 16);
  p = new Int32Array(1 << 16);
  n = 0;
  push(k: number, v: number, p: number): void {
    if (this.n >= this.k.length) {
      const grow = <T extends Float32Array | Int32Array>(a: T): T => {
        const b = new (a.constructor as { new (n: number): T })(a.length * 2);
        b.set(a);
        return b;
      };
      this.k = grow(this.k);
      this.v = grow(this.v);
      this.p = grow(this.p);
    }
    let i = this.n++;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (this.k[j] <= k) break;
      this.k[i] = this.k[j];
      this.v[i] = this.v[j];
      this.p[i] = this.p[j];
      i = j;
    }
    this.k[i] = k;
    this.v[i] = v;
    this.p[i] = p;
  }
  /** Pops into out [cost, cell, polity]. */
  pop(out: number[]): boolean {
    if (this.n === 0) return false;
    out[0] = this.k[0];
    out[1] = this.v[0];
    out[2] = this.p[0];
    const n = --this.n;
    const k = this.k[n];
    const v = this.v[n];
    const p = this.p[n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && this.k[c + 1] < this.k[c]) c++;
      if (this.k[c] >= k) break;
      this.k[i] = this.k[c];
      this.v[i] = this.v[c];
      this.p[i] = this.p[c];
      i = c;
    }
    this.k[i] = k;
    this.v[i] = v;
    this.p[i] = p;
    return true;
  }
}

const wrapX = (x: number) => ((x % SIM_W) + SIM_W) % SIM_W;

export class FakePolitics {
  private land = new Uint8Array(SIM_CELLS);
  private cost = new Uint8Array(SIM_CELLS);
  private owner = new Uint16Array(SIM_CELLS);
  private ctrl = new Float32Array(SIM_CELLS);
  private oneShot = new Uint8Array(SIM_CELLS);
  private unrestCell = new Uint8Array(SIM_CELLS);
  private field = new Uint8Array(SIM_CELLS * 4);
  private polities = new Map<number, FakePolity>();
  private rnd = mulberry(0xa7f3);
  private nextId = 1;
  private t = 0;
  private nextTick = 0;
  private nextEvent = 3;
  private eventNo = 0;
  private pending: TransferFx[] = [];
  private seq = 0;

  /** `?polfake=dense`: the Old World cluster of GDD §4 (many small neighbouring realms). */
  private dense: boolean;

  constructor(assets: WorldAssets, dense = false) {
    this.dense = dense;
    for (let c = 0; c < SIM_CELLS; c++) {
      const lat = simLatOf(c);
      if (lat > 78 || lat < -56) continue;
      const lon = simLonOf(c);
      if (!assets.isLand(lon, lat) || assets.iceAt(lon, lat) > 0.5) continue;
      this.land[c] = 1;
      const h = Math.max(0, assets.heightKmAt(lon, lat));
      const k = assets.koppenAt(lon, lat);
      const desert = k === 4 || k === 5 ? 18 : 0; // BWh / BWk
      // smooth terrain-ish jitter so regions grow organically (not as Manhattan diamonds)
      const n = Math.sin(lon * 0.11 + Math.sin(lat * 0.07) * 3) * Math.sin(lat * 0.13 + lon * 0.03) + 0.5 * Math.sin(lon * 0.37 - lat * 0.29);
      this.cost[c] = Math.min(250, 10 + Math.round(h * 14) + desert + Math.round(Math.max(0, n) * 9));
    }
    this.seedWorld();
  }

  private newPolity(hue: number, lumeBias = 0): FakePolity {
    const id = this.nextId++;
    const r = this.rnd;
    const n = 2 + (r() < 0.4 ? 1 : 0);
    let name = "";
    for (let i = 0; i < n; i++) name += SYL[Math.floor(r() * SYL.length)];
    name = name.charAt(0).toUpperCase() + name.slice(1);
    const h = ((hue % 360) + 360) % 360;
    const p: FakePolity = {
      id,
      hue: h,
      color: oklchToSrgb(0.66 + r() * 0.1, 0.12 + r() * 0.05, h),
      name,
      area: 0,
      lume: Math.max(0, lumeBias + r() * r() * 100),
      unrest: 0,
      cultureId: 1 + (id % 12),
      capital: 0,
    };
    this.polities.set(id, p);
    return p;
  }

  /** Dense mode: the Old World arc (Mediterranean, Fertile Crescent, Europe, Nile) and a few Asian cradles. */
  private static inCluster(lon: number, lat: number): boolean {
    if (lon > -11 && lon < 62 && lat > 24 && lat < 64) return true; // Europe, Mediterranean, Near East
    if (lon > 24 && lon < 36 && lat > 12 && lat <= 24) return true; // the Nile
    if (lon > 66 && lon < 90 && lat > 18 && lat < 34) return true; // the Indus / Ganges
    if (lon > 104 && lon < 122 && lat > 24 && lat < 40) return true; // the Yellow / Yangtze rivers
    return false;
  }

  private seedWorld(): void {
    const r = this.rnd;
    const heap = new Heap();
    const limit: number[] = [];
    const seeds: number[] = [];
    // [count, min spacing (cells), cost limit range, cluster only]
    const passes: [number, number, number, number, boolean][] = this.dense
      ? [
          [160, 5, 12, 34, true],
          [60, 14, 7, 34, false],
        ]
      : [[70, 14, 7, 34, false]];
    for (const [count, spacing, lim0, lim1, cluster] of passes) {
      let tries = 0;
      let made = 0;
      while (made < count && tries++ < 40000) {
        const c = Math.floor(r() * SIM_CELLS);
        if (!this.land[c]) continue;
        if (cluster !== FakePolitics.inCluster(simLonOf(c), simLatOf(c))) continue;
        const cx = c % SIM_W;
        const cy = (c / SIM_W) | 0;
        let ok = true;
        for (const s of seeds) {
          const dx = Math.abs(cx - (s % SIM_W));
          const ddx = Math.min(dx, SIM_W - dx);
          const dy = cy - ((s / SIM_W) | 0);
          // the spacing is measured in km (x cells shrink with latitude)
          const kx = Math.cos((simLatOf(c) * Math.PI) / 180);
          if ((ddx * kx) ** 2 + dy * dy < spacing * spacing) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        seeds.push(c);
        made++;
        const p = this.newPolity(seeds.length * 137.508);
        p.capital = c;
        limit[p.id] = (lim0 + r() * (lim1 - lim0)) * 10;
        heap.push(0, c, p.id);
      }
    }
    const out = [0, 0, 0];
    while (heap.pop(out)) {
      const [k, c, pid] = out;
      if (this.owner[c]) continue;
      this.owner[c] = pid;
      this.ctrl[c] = 255 * Math.pow(Math.max(0, 1 - k / limit[pid]), 0.6) + 8;
      const x = c % SIM_W;
      const y = (c / SIM_W) | 0;
      for (let d = 0; d < 8; d++) {
        const ox = d < 3 ? d - 1 : d < 5 ? (d === 3 ? -1 : 1) : d - 6;
        const oy = d < 3 ? -1 : d < 5 ? 0 : 1;
        const nx = wrapX(x + ox);
        const ny = y + oy;
        if (ny < 0 || ny >= SIM_H) continue;
        const n = ny * SIM_W + nx;
        if (!this.land[n] || this.owner[n]) continue;
        const nk = k + this.cost[n] * (ox && oy ? 1.414 : 1);
        if (nk <= limit[pid]) heap.push(nk, n, pid);
      }
    }
    this.recount();
  }

  private recount(): void {
    for (const p of this.polities.values()) p.area = 0;
    for (let c = 0; c < SIM_CELLS; c++) {
      const o = this.owner[c];
      if (o) {
        const p = this.polities.get(o);
        if (p) p.area++;
      }
    }
    for (const [id, p] of this.polities) if (p.area === 0) this.polities.delete(id);
  }

  /** Debug triggers (window.__topkingsPolitical.stamp()/crack()). */
  forceEvent(kind: "stamp" | "crack", lon?: number, lat?: number): void {
    let at = -1;
    if (lon !== undefined && lat !== undefined) {
      const x = wrapX(Math.floor(((lon + 180) / 360) * SIM_W));
      const y = Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SIM_H)));
      at = y * SIM_W + x;
      if (!this.owner[at]) at = -1;
    }
    if (kind === "stamp") this.union(at);
    else this.secession(at);
    this.nextTick = this.t;
  }

  private held = false;
  hold(on: boolean): void {
    this.held = on;
  }

  /** Advance the fake world by animation seconds; returns a new input when something changed. */
  step(dt: number): PoliticalInput | null {
    this.t += dt;
    if (this.t < this.nextTick && this.pending.length === 0) return null;
    this.nextTick = this.t + 0.35;
    this.grow();
    if (this.held) this.nextEvent = this.t + 4.5;
    if (this.t >= this.nextEvent) {
      this.nextEvent = this.t + 4.5;
      const k = this.eventNo++ % 3;
      if (k === 0) this.secession();
      else if (k === 1) this.union();
      else this.colony();
    }
    this.recount();
    return this.emit();
  }

  private grow(): void {
    const r = this.rnd;
    const owner = this.owner;
    for (let i = 0; i < 2600; i++) {
      const c = Math.floor(r() * SIM_CELLS);
      if (!this.land[c]) continue;
      const x = c % SIM_W;
      const y = (c / SIM_W) | 0;
      const d = Math.floor(r() * 4);
      const nx = wrapX(x + (d === 0 ? 1 : d === 1 ? -1 : 0));
      const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
      if (ny < 0 || ny >= SIM_H) continue;
      const n = ny * SIM_W + nx;
      const o = owner[n];
      if (!o || o === owner[c]) continue;
      if (owner[c] === 0) {
        if (this.ctrl[n] > 30 && r() < 30 / this.cost[c]) {
          owner[c] = o;
          this.ctrl[c] = this.ctrl[n] * 0.55;
          this.oneShot[c] |= FIELD_FLAG.flipped;
        }
      } else if (this.ctrl[n] > this.ctrl[c] * 1.6 && r() < 0.05) {
        owner[c] = o;
        this.ctrl[c] = this.ctrl[n] * 0.5;
        this.oneShot[c] |= FIELD_FLAG.flipped;
      } else {
        this.ctrl[c] = Math.min(255, this.ctrl[c] + 0.5);
      }
    }
  }

  /** Flood a basin of `pid` cells around `start` within `maxCells` steps. */
  private basin(start: number, pid: number, maxSteps: number): number[] {
    const out: number[] = [start];
    const seen = new Set<number>([start]);
    let frontier = [start];
    for (let s = 0; s < maxSteps && frontier.length; s++) {
      const next: number[] = [];
      for (const c of frontier) {
        const x = c % SIM_W;
        const y = (c / SIM_W) | 0;
        for (let d = 0; d < 4; d++) {
          const nx = wrapX(x + (d === 0 ? 1 : d === 1 ? -1 : 0));
          const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
          if (ny < 0 || ny >= SIM_H) continue;
          const n = ny * SIM_W + nx;
          if (seen.has(n) || this.owner[n] !== pid) continue;
          if (this.rnd() < 0.12) continue; // ragged basin
          seen.add(n);
          out.push(n);
          next.push(n);
        }
      }
      frontier = next;
    }
    return out;
  }

  private centroid(cells: number[]): [number, number] {
    const x0 = cells[0] % SIM_W;
    let sx = 0;
    let sy = 0;
    for (const c of cells) {
      let dx = (c % SIM_W) - x0;
      if (dx > SIM_W / 2) dx -= SIM_W;
      if (dx < -SIM_W / 2) dx += SIM_W;
      sx += dx;
      sy += (c / SIM_W) | 0;
    }
    const cx = x0 + sx / cells.length;
    const cy = sy / cells.length;
    return [-180 + ((cx + 0.5) * 360) / SIM_W, 90 - ((cy + 0.5) * 180) / SIM_H];
  }

  private assign(cells: number[], pid: number): void {
    for (const c of cells) {
      this.owner[c] = pid;
      this.oneShot[c] |= FIELD_FLAG.transfer | FIELD_FLAG.flipped;
      this.unrestCell[c] = 0;
    }
  }

  private secession(at = -1): void {
    const big = [...this.polities.values()].filter((p) => p.area > 160).sort((a, b) => b.area - a.area);
    if (!big.length && at < 0) return;
    const mother = at >= 0 ? this.polities.get(this.owner[at])! : big[Math.floor(this.rnd() * Math.min(8, big.length))];
    // a cell of the mother far from its capital
    let start = at;
    for (let i = 0; i < 4000 && start < 0; i++) {
      const c = Math.floor(this.rnd() * SIM_CELLS);
      if (this.owner[c] !== mother.id) continue;
      const dx = Math.abs((c % SIM_W) - (mother.capital % SIM_W));
      const dy = ((c / SIM_W) | 0) - ((mother.capital / SIM_W) | 0);
      if (Math.min(dx, SIM_W - dx) ** 2 + dy * dy > 64) {
        start = c;
        break;
      }
    }
    if (start < 0) return;
    const cells = this.basin(start, mother.id, 7 + Math.floor(this.rnd() * 5));
    if (cells.length < 12) return;
    const rebel = this.newPolity(mother.hue + (this.rnd() < 0.5 ? -1 : 1) * (40 + this.rnd() * 30));
    rebel.capital = start;
    this.assign(cells, rebel.id);
    const [lon, lat] = this.centroid(cells);
    this.pending.push({
      kind: "crack",
      day: 0,
      polityId: rebel.id,
      fromIds: [mother.id],
      lon,
      lat,
      radiusKm: Math.sqrt(cells.length) * 39 * 0.62,
      eventId: this.seq,
    });
    // a new prenúncio somewhere else
    this.markUnrest();
  }

  private markUnrest(): void {
    this.unrestCell.fill(0);
    const big = [...this.polities.values()].filter((p) => p.area > 200);
    if (!big.length) return;
    const p = big[Math.floor(this.rnd() * big.length)];
    for (let i = 0; i < 3000; i++) {
      const c = Math.floor(this.rnd() * SIM_CELLS);
      if (this.owner[c] !== p.id) continue;
      for (const b of this.basin(c, p.id, 6)) this.unrestCell[b] = 1;
      p.unrest = 0.7;
      return;
    }
  }

  private union(at = -1): void {
    const ps = [...this.polities.values()].filter((p) => p.area > 30 && p.area < 900);
    if (!ps.length && at < 0) return;
    const a = at >= 0 ? this.polities.get(this.owner[at])! : ps[Math.floor(this.rnd() * ps.length)];
    // neighbours sharing a border
    const touch = new Map<number, number>();
    for (let c = 0; c < SIM_CELLS; c++) {
      if (this.owner[c] !== a.id) continue;
      const x = c % SIM_W;
      const y = (c / SIM_W) | 0;
      for (let d = 0; d < 4; d++) {
        const nx = wrapX(x + (d === 0 ? 1 : d === 1 ? -1 : 0));
        const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
        if (ny < 0 || ny >= SIM_H) continue;
        const o = this.owner[ny * SIM_W + nx];
        if (o && o !== a.id) touch.set(o, (touch.get(o) ?? 0) + 1);
      }
    }
    const nb = [...touch.entries()].sort((x, y) => y[1] - x[1]).slice(0, 2).map((e) => e[0]);
    if (!nb.length) return;
    const merged = [a.id, ...nb];
    const cells: number[] = [];
    for (let c = 0; c < SIM_CELLS; c++) if (merged.includes(this.owner[c])) cells.push(c);
    const u = this.newPolity(a.hue + 15, 60);
    u.capital = a.capital;
    this.assign(cells, u.id);
    for (const id of merged) this.polities.delete(id);
    const [lon, lat] = this.centroid(cells);
    this.pending.push({
      kind: "stamp",
      day: 0,
      polityId: u.id,
      fromIds: merged,
      lon,
      lat,
      radiusKm: Math.sqrt(cells.length) * 39 * 0.6,
      eventId: this.seq,
    });
  }

  /** Colonization of empty land (no transfer animation: wet-edge glow only). */
  private colony(): void {
    for (let i = 0; i < 6000; i++) {
      const c = Math.floor(this.rnd() * SIM_CELLS);
      if (!this.land[c] || this.owner[c]) continue;
      const p = this.newPolity(this.rnd() * 360);
      p.capital = c;
      let frontier = [c];
      this.owner[c] = p.id;
      this.ctrl[c] = 120;
      this.oneShot[c] |= FIELD_FLAG.flipped;
      for (let s = 0; s < 4; s++) {
        const next: number[] = [];
        for (const f of frontier) {
          const x = f % SIM_W;
          const y = (f / SIM_W) | 0;
          for (let d = 0; d < 4; d++) {
            const nx = wrapX(x + (d === 0 ? 1 : d === 1 ? -1 : 0));
            const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
            if (ny < 0 || ny >= SIM_H) continue;
            const n = ny * SIM_W + nx;
            if (!this.land[n] || this.owner[n]) continue;
            this.owner[n] = p.id;
            this.ctrl[n] = 90 - s * 15;
            this.oneShot[n] |= FIELD_FLAG.flipped;
            next.push(n);
          }
        }
        frontier = next;
      }
      return;
    }
  }

  private stageOf(area: number, capital: number): PolityStage {
    if (this.dense && FakePolitics.inCluster(simLonOf(capital), simLatOf(capital))) {
      return area < 3 ? "band" : area < 6 ? "tribe" : area < 30 ? "chiefdom" : area < 110 ? "kingdom" : "empire";
    }
    return area < 15 ? "band" : area < 40 ? "tribe" : area < 150 ? "chiefdom" : area < 500 ? "kingdom" : "empire";
  }

  private emit(): PoliticalInput {
    this.seq++;
    const f = this.field;
    const owner = this.owner;
    // moments per polity for labels (x unwrapped around the capital)
    const mom = new Map<number, number[]>();
    for (const p of this.polities.values()) mom.set(p.id, [0, 0, 0, 0, 0, 0, p.capital % SIM_W]);
    for (let c = 0; c < SIM_CELLS; c++) {
      const o = owner[c];
      const i = c * 4;
      let a = this.oneShot[c];
      if (o) {
        const x = c % SIM_W;
        const y = (c / SIM_W) | 0;
        const ct = this.ctrl[c];
        a |= ct >= 100 ? FIELD_FLAG.core : ct < 25 ? FIELD_FLAG.frontier : 0;
        if (this.unrestCell[c]) a |= FIELD_FLAG.unrest;
        // contested: cells on a border with another polity, in slowly drifting patches
        const e = owner[y * SIM_W + wrapX(x + 1)];
        const s = y + 1 < SIM_H ? owner[(y + 1) * SIM_W + x] : o;
        if ((e && e !== o) || (s && s !== o)) {
          const h = Math.sin(x * 0.21 + y * 0.17 + Math.floor(this.t / 9)) * 43758.5453;
          if (h - Math.floor(h) < 0.35) a |= FIELD_FLAG.contested;
        }
        const m = mom.get(o);
        if (m) {
          let dx = x - m[6];
          if (dx > SIM_W / 2) dx -= SIM_W;
          if (dx < -SIM_W / 2) dx += SIM_W;
          m[0]++;
          m[1] += dx;
          m[2] += y;
          m[3] += dx * dx;
          m[4] += dx * y;
          m[5] += y * y;
        }
      }
      f[i] = o & 255;
      f[i + 1] = o >> 8;
      f[i + 2] = Math.min(255, Math.max(0, Math.round(this.ctrl[c])));
      f[i + 3] = a;
    }
    this.oneShot.fill(0);
    const polities: PolityLite[] = [];
    for (const p of [...this.polities.values()].sort((a, b) => a.id - b.id)) {
      const stage = this.stageOf(p.area, p.capital);
      const m = mom.get(p.id)!;
      let label: LabelSpec | null = null;
      if (stage !== "band" && stage !== "tribe" && m[0] > 0) {
        const n = m[0];
        const mx = m[1] / n;
        const my = m[2] / n;
        const sxx = m[3] / n - mx * mx;
        const sxy = m[4] / n - mx * my;
        const syy = m[5] / n - my * my;
        // principal axis (x scaled by cos(lat) so the label follows the real shape)
        const lat = 90 - ((my + 0.5) * 180) / SIM_H;
        const k = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
        const ang = 0.5 * Math.atan2(2 * sxy * k, sxx * k * k - syy);
        const ev = Math.max(1, (sxx * k * k + syy) / 2 + Math.sqrt(((sxx * k * k - syy) / 2) ** 2 + (sxy * k) ** 2));
        const half = Math.sqrt(ev) * 1.25;
        const ux = (Math.cos(ang) * half) / k;
        const uy = Math.sin(ang) * half;
        const bend = Math.sqrt(Math.max(0.5, syy)) * 0.18;
        const cx = m[6] + mx;
        const toLL = (x: number, y: number): [number, number] => [-180 + ((x + 0.5) * 360) / SIM_W, 90 - ((y + 0.5) * 180) / SIM_H];
        // cap height like the sim's labels (sim/world/labels.ts): fits the realm's thickness and length
        const ev2 = Math.max(0.25, (sxx * k * k + syy) / 2 - Math.sqrt(((sxx * k * k - syy) / 2) ** 2 + (sxy * k) ** 2));
        const thickKm = 2 * Math.sqrt(ev2) * SIM_CELL_KM_Y;
        const lengthKm = 2 * half * SIM_CELL_KM_Y;
        const letters = Math.max(3, p.name.length);
        label = {
          points: [toLL(cx - ux, my - uy), toLL(cx, my - bend), toLL(cx + ux, my + uy)],
          sizeKm: this.dense
            ? Math.min(420, Math.max(18, Math.min(thickKm * 0.9, lengthKm / (letters * 0.85))))
            : Math.min(260, Math.max(36, Math.sqrt(n) * 39 * 0.11)),
          text: p.name.toLocaleUpperCase("pt-BR"),
        };
      }
      polities.push({
        id: p.id,
        name: p.name,
        shortName: p.name,
        color: p.color,
        stage,
        cultureId: p.cultureId,
        lume: p.lume,
        unrest: p.unrest,
        label,
      });
    }
    const transfers = this.pending;
    this.pending = [];
    // fake cultures (12) and, now and then, a culture field with minority patches on realm borders
    const cultures =
      this.seq % 10 === 1
        ? Array.from({ length: 12 }, (_, i) => {
            const h = (i * 137.5) % 360;
            const [r, g, b] = [0, 120, 240].map((o) => Math.round(150 + 90 * Math.cos(((h - o) * Math.PI) / 180)));
            return { id: i + 1, color: [r, g, b] } as unknown as CultureInfo;
          })
        : null;
    return { key: this.seq, field: f, dirty: [0, 0, SIM_W - 1, SIM_H - 1], polities, transfers, cultures, culture: cultures ? this.fakeCulture(polities) : null };
  }

  private fakeCulture(polities: PolityLite[]): Uint16Array {
    const cul = new Map(polities.map((p) => [p.id, p.cultureId]));
    const o = this.owner;
    const out = new Uint16Array(SIM_W * SIM_H);
    const hash = (a: number, b: number) => {
      let h = (a * 374761393 + b * 668265263) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    for (let y = 1; y < SIM_H - 1; y++) {
      for (let x = 1; x < SIM_W - 1; x++) {
        const c = y * SIM_W + x;
        const id = o[c];
        if (!id) continue;
        const pc = cul.get(id) ?? 0;
        out[c] = pc;
        if (hash(Math.floor(x / 7), Math.floor(y / 7)) > 0.22) continue;
        let edge = false;
        for (let dy = -3; dy <= 3 && !edge; dy++)
          for (let dx = -3; dx <= 3; dx++) {
            const q = o[(y + dy) * SIM_W + ((x + dx + SIM_W) % SIM_W)] ?? 0;
            if (q && q !== id) {
              edge = true;
              break;
            }
          }
        if (edge) out[c] = ((pc + 4) % 12) + 1;
      }
    }
    return out;
  }
}

/** A fake war state for `?warfake=1` (render-political §7.3): the player's realm + pairs at war. */
export interface FakeWarState {
  player: number;
  pairs: [number, number][];
}

/**
 * DEV ONLY (`?warfake=1`): pick a player realm and a few wars from the current borders so the gold
 * border and the vermilion fronts can be built and screenshotted without the war simulation. The player
 * is `preferred` (the real dynasty / followed band) when it holds land, else the realm with the most
 * land; it fights its two biggest neighbours, and two other neighbouring realms far from it fight each
 * other. A complete previous pick is kept while all its realms are alive (no flicker when borders drift)
 * and the player realm is kept while it lives.
 */
export function pickFakeWars(
  pairs: Iterable<number>,
  area: Map<number, number>,
  preferred: number,
  prev: FakeWarState | null,
): FakeWarState | null {
  const alive = (id: number) => (area.get(id) ?? 0) > 0;
  // a complete previous pick (two fronts for the player + one elsewhere) is kept while its realms live
  if (prev && prev.pairs.length >= 3 && prev.pairs.every(([a, b]) => alive(a) && alive(b)) && (!preferred || preferred === prev.player || !alive(preferred))) return prev;
  const nb = new Map<number, number[]>();
  const add = (a: number, b: number) => {
    const l = nb.get(a);
    if (l) l.push(b);
    else nb.set(a, [b]);
  };
  for (const k of pairs) {
    const a = Math.floor(k / 65536);
    const b = k % 65536;
    add(a, b);
    add(b, a);
  }
  const byArea = [...area.keys()].filter((id) => nb.has(id)).sort((a, b) => (area.get(b) ?? 0) - (area.get(a) ?? 0) || a - b);
  const keep = prev && alive(prev.player) && nb.has(prev.player) && (!preferred || preferred === prev.player) ? prev.player : 0;
  const player = keep || (preferred && alive(preferred) && nb.has(preferred) ? preferred : byArea[0]);
  if (!player) return null;
  const enemies = [...(nb.get(player) ?? [])].sort((a, b) => (area.get(b) ?? 0) - (area.get(a) ?? 0) || a - b).slice(0, 2);
  const out: [number, number][] = enemies.map((e) => [player, e]);
  const busy = new Set([player, ...enemies]);
  const near = new Set<number>([player, ...enemies, ...(nb.get(player) ?? [])]);
  for (const id of byArea) {
    if (busy.has(id) || near.has(id)) continue;
    const foe = (nb.get(id) ?? []).filter((o) => !busy.has(o) && !near.has(o)).sort((a, b) => (area.get(b) ?? 0) - (area.get(a) ?? 0) || a - b)[0];
    if (!foe) continue;
    out.push([id, foe]);
    break;
  }
  return { player, pairs: out };
}
