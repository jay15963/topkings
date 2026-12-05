/**
 * City territories (GDD §6f, 2026-12-04). Every town of a settled people (tribe or above) owns a set
 * of cells: `cityOf[cell]` = settlement id. The realm border (influence field `owner`) of a settled
 * people is the union of its towns' territories; land of a settled realm without a town is either
 * handed to the nearest own town (when close enough) or released. Bands keep the old roaming field.
 *
 * Rules:
 * - A town grows over FREE land (unowned or band land) inside a radius that rises with √population
 *   (`territoryKm`): ~1 000 people → its own cell; a 5 000 Vila → ~48 km; a big city → hundreds of
 *   km (capped). In peace it never takes the cells of another realm; between two towns of the same
 *   realm a cell goes to the nearer one, except cells within the 100 km safety radius of a town.
 * - New towns (any realm, player or AI) need 100 km from every other town (band camps exempt) and
 *   ~10 km from every resource node; they stand on the exact point given (no snapping).
 * - Founding inside own land splits it: own cells nearer the new town move to it, except those
 *   within 100 km of an existing town of the realm.
 *
 * Deterministic: fixed scan orders, dmath distances, no RNG. `cityOf` is a saved society plane; a
 * cell's entry is only meaningful while the field owner is that town's polity (`cityAt`).
 */
import { SIM_CELLS, SIM_H, SIM_W, simCellOf, simLatOf, simLonOf, type InfluenceField, type SimGrid } from "../types";
import type { Polity, Settlement } from "./model";
import { ORDER_REJECT_TEXT } from "../crownTypes";
import { kmBetween, offsetKm } from "./dmath";

/** No new town within this distance of another (GDD §6f). */
export const CITY_MIN_KM = 100;
/** Safety radius: nodes within it (on own realm land) always serve the town; founding splits never take it. */
export const CITY_SAFE_KM = 100;
/** A town may not be founded this close to a resource node ("em cima de uma jazida"). */
export const NODE_CLEAR_KM = 10;
/** Largest territory radius. */
export const TERRITORY_MAX_KM = 320;
/** Orphan land (realm cells without a town) is kept by the nearest town within its radius + this. */
const ORPHAN_SLACK_KM = 40;
const ORPHAN_MIN_KM = 60;
/** Box half-size of any scan for a town's cells. */
const SCAN_KM = TERRITORY_MAX_KM + ORPHAN_SLACK_KM + 40;

/** Territory radius of a town of `pop` people, km. */
export function territoryKm(pop: number): number {
  const r = 0.75 * Math.sqrt(pop > 0 ? pop : 0) - 5;
  return r <= 0 ? 0 : r > TERRITORY_MAX_KM ? TERRITORY_MAX_KM : r;
}

export type FoundRefusal = "land" | "ermo" | "rascunho" | "foreign" | "nearCity" | "onNode";

/** pt-BR reason for each refusal (alerts, tooltips). */
export const FOUND_REFUSAL_TEXT: Record<FoundRefusal, string> = {
  land: ORDER_REJECT_TEXT.foundLand,
  ermo: ORDER_REJECT_TEXT.foundErmo,
  rascunho: ORDER_REJECT_TEXT.foundRascunho,
  foreign: ORDER_REJECT_TEXT.foundForeign,
  nearCity: ORDER_REJECT_TEXT.foundNearCity,
  onNode: ORDER_REJECT_TEXT.foundOnNode,
};

/** pt-BR text of a refusal ("" when allowed); names the town that is too close. */
export function foundRefusalText(chk: FoundCheck): string {
  if (!chk.reason) return "";
  if (chk.reason === "nearCity" && chk.nearName) return `Perto demais de ${chk.nearName} (${Math.round(chk.nearKm)} km; o mínimo entre cidades é 100 km).`;
  if (chk.reason === "rascunho" && chk.nearName) return `Guarda de ${chk.nearName} (${Math.round(chk.nearKm)} km daqui): ninguém funda cidade perto de um Rascunho. Só a margem de um grande rio, a mais de 120 km dele, fica fora da guarda.`;
  return FOUND_REFUSAL_TEXT[chk.reason];
}

export interface FoundCheck {
  ok: boolean;
  reason: FoundRefusal | null;
  /** The town that is too close (nearCity), else 0 / "". */
  nearId: number;
  nearName: string;
  nearKm: number;
  /** The node that is too close (onNode): index into the economy's deposit list, else −1. */
  nodeIndex: number;
}

/** Resource nodes (economy deposits), installed by the economy wiring. */
export interface NodeProbe {
  /** Index of the nearest node within `km` of the point, or −1. */
  near(lon: number, lat: number, km: number): number;
  /** Every node within `km` of the point, in index order. */
  each(lon: number, lat: number, km: number, fn: (index: number, cell: number, good: number, lon: number, lat: number) => void): void;
}

/** What the territory needs from the society engine. */
export interface TerritoryHost {
  readonly grid: SimGrid;
  readonly field: InfluenceField;
  readonly cityOf: Int32Array;
  readonly occ: Int32Array;
  readonly blocked: Uint8Array;
  /** Nearest Rascunho to a point (name, km), for the guard refusal; null when none. */
  rascunhoNear?(lon: number, lat: number): { name: string; km: number } | null;
  settlement(id: number): Settlement | null;
  polity(id: number): Polity | null;
  /** `n` city-cell entries changed (snapshot revision + checksum). */
  changed(n: number): void;
}

/** View-only preview of a founding (worker query; never touches sim state). */
export interface FoundPreview {
  ok: boolean;
  reason: FoundRefusal | null;
  /** pt-BR text of the refusal ("" when ok). */
  text: string;
  nearId: number;
  nearName: string;
  nearKm: number;
  /** Cells the new town would own at once (its own cell first). */
  cells: number[];
  /** Own towns that would lose cells (ascending id), and the nodes on those cells. */
  losers: { id: number; name: string; cells: number; nodes: { index: number; good: number; withinSafeKm: boolean }[] }[];
  /** Safety radius around the new town, km. */
  safeKm: number;
  /** Minimum distance to other towns, km. */
  minKm: number;
}

/** A town's area (Ver área): its cells and the nodes that serve it. */
export interface CityAreaView {
  id: number;
  polityId: number;
  cells: number[];
  safeKm: number;
  radiusKm: number;
  /** Nodes inside the territory or within the safety radius on own realm land. */
  nodes: { index: number; good: number; inTerritory: boolean }[];
}

export class CityTerritory {
  nodes: NodeProbe | null = null;
  private readonly seen = new Uint32Array(SIM_CELLS);
  private seenId = 0;
  private readonly mark = new Uint32Array(SIM_CELLS);
  private markId = 0;
  private queue = new Int32Array(4096);
  private readonly nb = new Int32Array(8);

  private readonly h: TerritoryHost;

  constructor(h: TerritoryHost) {
    this.h = h;
  }

  private settledPolity(id: number): Polity | null {
    if (!id) return null;
    const p = this.h.polity(id);
    return p && !p.died && p.stage !== "band" ? p : null;
  }

  /** The town owning `cell` (0 = none / stale entry). */
  cityAt(cell: number): number {
    const id = this.h.cityOf[cell];
    if (!id) return 0;
    const s = this.h.settlement(id);
    return s && s.alive && !s.mobile && s.polity === this.h.field.owner[cell] ? id : 0;
  }

  /** Cells of a box of half-size `km` around a point, row by row (fixed order). */
  private box(lon: number, lat: number, km: number, fn: (c: number) => void): void {
    const g = this.h.grid;
    const c0 = simCellOf(lon, lat);
    const x0 = c0 % SIM_W;
    const y0 = (c0 - x0) / SIM_W;
    const ry = Math.ceil(km / g.cellKmY) + 1;
    for (let dy = -ry; dy <= ry; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= SIM_H) continue;
      let rx = Math.ceil(km / Math.max(4, g.cellKmX[y])) + 1;
      if (rx > (SIM_W >> 1) - 1) rx = (SIM_W >> 1) - 1;
      const row = y * SIM_W;
      for (let dx = -rx; dx <= rx; dx++) fn(row + ((x0 + dx + SIM_W) % SIM_W));
    }
  }

  /** Cells of town `id` (fixed order). */
  cellsOf(id: number, out: number[] = []): number[] {
    const s = this.h.settlement(id);
    if (!s || !s.alive || s.mobile) return out;
    const cityOf = this.h.cityOf;
    const owner = this.h.field.owner;
    this.box(s.lon, s.lat, SCAN_KM, (c) => {
      if (cityOf[c] === id && owner[c] === s.polity) out.push(c);
    });
    return out;
  }

  /** Nearest fixed town (any realm, band camps exempt) within `km` of the point, excluding `except`. */
  nearestTown(lon: number, lat: number, km: number, except = 0): { s: Settlement; km: number } | null {
    const occ = this.h.occ;
    let best: Settlement | null = null;
    let bestKm = km;
    this.box(lon, lat, km + 30, (c) => {
      const id = occ[c];
      if (!id || id === except) return;
      const s = this.h.settlement(id);
      if (!s || !s.alive || s.mobile) return;
      const d = kmBetween(lon, lat, s.lon, s.lat);
      if (d < bestKm || (d === bestKm && best && s.id < best.id)) {
        bestKm = d;
        best = s;
      }
    });
    return best ? { s: best, km: bestKm } : null;
  }

  /** May `polity` found a town at exactly (lon, lat)? */
  check(polity: number, lon: number, lat: number): FoundCheck {
    const g = this.h.grid;
    const c = simCellOf(lon, lat);
    const res: FoundCheck = { ok: false, reason: null, nearId: 0, nearName: "", nearKm: 0, nodeIndex: -1 };
    if (!g.playable[c] || g.land[c] < 140) {
      res.reason = "land";
      return res;
    }
    if (this.h.blocked[c]) {
      if (g.ermo[c]) res.reason = "ermo";
      else {
        res.reason = "rascunho";
        const r = this.h.rascunhoNear?.(lon, lat);
        if (r) {
          res.nearName = r.name;
          res.nearKm = r.km;
        }
      }
      return res;
    }
    const o = this.h.field.owner[c];
    if (o && o !== polity && this.settledPolity(o)) {
      res.reason = "foreign";
      return res;
    }
    const near = this.nearestTown(lon, lat, CITY_MIN_KM);
    if (near) {
      res.reason = "nearCity";
      res.nearId = near.s.id;
      res.nearName = near.s.name;
      res.nearKm = near.km;
      return res;
    }
    const node = this.nodes ? this.nodes.near(lon, lat, NODE_CLEAR_KM) : -1;
    if (node >= 0) {
      res.reason = "onNode";
      res.nodeIndex = node;
      return res;
    }
    res.ok = true;
    return res;
  }

  /**
   * AI placement: the point itself when it passes, else the first passing point on fixed rings
   * around it (15, 25, 40 km × 8 directions). Null when none passes.
   */
  nudge(polity: number, lon: number, lat: number): { lon: number; lat: number } | null {
    if (this.check(polity, lon, lat).ok) return { lon, lat };
    for (const r of [15, 25, 40]) {
      for (let k = 0; k < 8; k++) {
        const [nlon, nlat] = offsetKm(lon, lat, DIRS[k][0] * r, DIRS[k][1] * r);
        if (nlat > 79 || nlat < -57) continue;
        if (this.check(polity, nlon, nlat).ok) return { lon: nlon, lat: nlat };
      }
    }
    return null;
  }

  private pushQ(n: number, tail: number): void {
    if (tail >= this.queue.length) {
      const q = new Int32Array(this.queue.length * 2);
      q.set(this.queue);
      this.queue = q;
    }
    this.queue[tail] = n;
  }

  private neighbours(c: number): number {
    const x = c % SIM_W;
    const y = (c - x) / SIM_W;
    const l = (x + SIM_W - 1) % SIM_W;
    const r = (x + 1) % SIM_W;
    let k = 0;
    const nb = this.nb;
    const row = y * SIM_W;
    nb[k++] = row + l;
    nb[k++] = row + r;
    if (y > 0) {
      const up = row - SIM_W;
      nb[k++] = up + x;
      nb[k++] = up + l;
      nb[k++] = up + r;
    }
    if (y < SIM_H - 1) {
      const dn = row + SIM_W;
      nb[k++] = dn + x;
      nb[k++] = dn + l;
      nb[k++] = dn + r;
    }
    return k;
  }

  /**
   * Growth from `c0` over cells within `R` km of (lon, lat): free land, band land, orphan own land
   * and own cells nearer to this town than to theirs (outside that town's safety radius). Inside
   * cells (`sid`'s, or marked with the current markId) are walked through. Taken cells are marked
   * and pushed to `out`.
   */
  private spread(sid: number, polity: number, lon: number, lat: number, c0: number, R: number, out: number[]): void {
    const h = this.h;
    const g = h.grid;
    const owner = h.field.owner;
    const cityOf = h.cityOf;
    const mark = this.mark;
    const mk = this.markId;
    const seen = this.seen;
    const sd = (this.seenId = (this.seenId + 1) >>> 0 || 1);
    let head = 0;
    let tail = 0;
    this.pushQ(c0, tail++);
    seen[c0] = sd;
    while (head < tail) {
      const u = this.queue[head++];
      const k = this.neighbours(u);
      for (let i = 0; i < k; i++) {
        const n = this.nb[i];
        if (seen[n] === sd) continue;
        seen[n] = sd;
        if (!g.playable[n] || h.blocked[n]) continue;
        const o = owner[n];
        if (mark[n] === mk || (sid && cityOf[n] === sid && o === polity)) {
          this.pushQ(n, tail++);
          continue;
        }
        if (R <= 0) continue;
        const nl = simLonOf(n);
        const nt = simLatOf(n);
        const d = kmBetween(lon, lat, nl, nt);
        if (d > R) continue;
        let take = false;
        if (!o) take = true;
        else if (o === polity) {
          const q = this.cityAt(n);
          if (!q) take = true;
          else if (q !== sid) {
            const qs = h.settlement(q)!;
            const dq = kmBetween(qs.lon, qs.lat, nl, nt);
            take = d < dq && dq > CITY_SAFE_KM;
          }
        } else take = !this.settledPolity(o);
        if (!take) continue;
        mark[n] = mk;
        out.push(n);
        this.pushQ(n, tail++);
      }
    }
  }

  /** Write cells to town `sid` of `polity` (field cells not yet the realm's are assigned). */
  private apply(sid: number, polity: number, cells: readonly number[]): void {
    if (!cells.length) return;
    const owner = this.h.field.owner;
    const cityOf = this.h.cityOf;
    const fresh: number[] = [];
    let n = 0;
    for (const c of cells) {
      if (owner[c] !== polity) fresh.push(c);
      if (cityOf[c] !== sid) {
        cityOf[c] = sid;
        n++;
      }
    }
    if (fresh.length) this.h.field.assign(fresh, fresh.length, polity, 30);
    if (n) this.h.changed(n);
  }

  /** Grow town `s` to its current radius (monthly, staggered). Returns the cells taken. */
  grow(s: Settlement): number {
    if (!s.alive || s.mobile) return 0;
    const p = this.settledPolity(s.polity);
    if (!p) return 0;
    const owner = this.h.field.owner;
    this.markId = (this.markId + 1) >>> 0 || 1;
    const out: number[] = [];
    const c0 = s.cell;
    if (this.cityAt(c0) !== s.id) {
      const o = owner[c0];
      // A town standing on another realm's land (old saves) has no territory until it changes hands.
      if (o && o !== p.id && this.settledPolity(o)) return 0;
      this.mark[c0] = this.markId;
      out.push(c0);
    }
    this.spread(s.id, p.id, s.lon, s.lat, c0, territoryKm(s.pop), out);
    this.apply(s.id, p.id, out);
    return out.length;
  }

  /**
   * The cells a new town of `polity` at (lon, lat) with `pop` people would own at once: its cell,
   * the split of own land (cells nearer to it, outside every own town's safety radius) and its
   * first growth over free land. Pure (marks only scratch). `taken` gets cells per losing town.
   */
  plan(polity: number, lon: number, lat: number, pop: number, taken?: Map<number, number>): number[] {
    const h = this.h;
    const owner = h.field.owner;
    const mark = this.mark;
    const mk = (this.markId = (this.markId + 1) >>> 0 || 1);
    const out: number[] = [];
    const c0 = simCellOf(lon, lat);
    mark[c0] = mk;
    out.push(c0);
    const q0 = owner[c0] === polity ? this.cityAt(c0) : 0;
    if (q0 && taken) taken.set(q0, (taken.get(q0) ?? 0) + 1);
    const p = this.settledPolity(polity);
    if (p) {
      const towns = p.settlements.filter((t) => t.alive && !t.mobile);
      this.box(lon, lat, SCAN_KM, (c) => {
        if (owner[c] !== polity || mark[c] === mk || !h.grid.playable[c]) return;
        const q = this.cityAt(c);
        const cl = simLonOf(c);
        const ct = simLatOf(c);
        const d = kmBetween(lon, lat, cl, ct);
        if (q) {
          const qs = h.settlement(q)!;
          if (!(d < kmBetween(qs.lon, qs.lat, cl, ct))) return;
        } else if (d > TERRITORY_MAX_KM) return;
        for (const t of towns) if (kmBetween(t.lon, t.lat, cl, ct) <= CITY_SAFE_KM) return;
        mark[c] = mk;
        out.push(c);
        if (q && taken) taken.set(q, (taken.get(q) ?? 0) + 1);
      });
    }
    const before = out.length;
    this.spread(0, polity, lon, lat, c0, territoryKm(pop), out);
    if (taken)
      for (let i = before; i < out.length; i++) {
        const c = out[i];
        const q = owner[c] === polity ? this.cityAt(c) : 0;
        if (q) taken.set(q, (taken.get(q) ?? 0) + 1);
      }
    return out;
  }

  /** A town was just founded: give it the planned cells (call right after plan() for the same point). */
  settle(s: Settlement, cells: readonly number[]): void {
    this.apply(s.id, s.polity, cells);
  }

  /**
   * Realm cells whose town entry is stale: hand each to the nearest own town within its radius +
   * slack, else release it (settled land without a town does not exist). Unowned / band cells just
   * lose their entry.
   */
  fixOrphans(cells: readonly number[]): void {
    const h = this.h;
    const owner = h.field.owner;
    const cityOf = h.cityOf;
    const rel: number[] = [];
    let n = 0;
    let lastPol = 0;
    let towns: Settlement[] = [];
    for (const c of cells) {
      const o = owner[c];
      const p = this.settledPolity(o);
      if (!p) {
        if (cityOf[c]) {
          cityOf[c] = 0;
          n++;
        }
        continue;
      }
      if (this.cityAt(c)) continue;
      if (o !== lastPol) {
        lastPol = o;
        towns = p.settlements.filter((t) => t.alive && !t.mobile);
      }
      const cl = simLonOf(c);
      const ct = simLatOf(c);
      let best: Settlement | null = null;
      let bd = Infinity;
      for (const t of towns) {
        const d = kmBetween(t.lon, t.lat, cl, ct);
        if (d < bd) {
          bd = d;
          best = t;
        }
      }
      if (best && bd <= Math.max(territoryKm(best.pop) + ORPHAN_SLACK_KM, ORPHAN_MIN_KM)) {
        if (cityOf[c] !== best.id) {
          cityOf[c] = best.id;
          n++;
        }
      } else {
        if (cityOf[c]) {
          cityOf[c] = 0;
          n++;
        }
        rel.push(c);
      }
    }
    if (rel.length) this.h.field.unassign?.(rel, rel.length);
    if (n || rel.length) h.changed(n + rel.length);
  }

  /** Rows [y0, y1) checked for stale entries / orphan realm land (monthly stripe; full on build). */
  sweepRows(y0: number, y1: number): void {
    const owner = this.h.field.owner;
    const cityOf = this.h.cityOf;
    const fix: number[] = [];
    const settled = new Map<number, boolean>();
    for (let c = y0 * SIM_W, e = y1 * SIM_W; c < e; c++) {
      const o = owner[c];
      if (!o) {
        if (cityOf[c]) fix.push(c);
        continue;
      }
      let st = settled.get(o);
      if (st === undefined) settled.set(o, (st = !!this.settledPolity(o)));
      if (!st) {
        if (cityOf[c]) fix.push(c);
        continue;
      }
      if (!this.cityAt(c)) fix.push(c);
    }
    if (fix.length) {
      // Group by owner (fixOrphans caches one realm's towns at a time); stable for determinism.
      fix.sort((a, b) => owner[a] - owner[b] || a - b);
      this.fixOrphans(fix);
    }
  }

  /** Cells taken over by `s`'s new polity (it changed hands): the town carries its territory. */
  cellsOwnedBy(s: Settlement, polity: number): number[] {
    const out: number[] = [];
    const cityOf = this.h.cityOf;
    const owner = this.h.field.owner;
    this.box(s.lon, s.lat, SCAN_KM, (c) => {
      if (cityOf[c] === s.id && owner[c] === polity) out.push(c);
    });
    return out;
  }

  /** View-only founding preview (worker query). Never mutates sim state. */
  preview(polity: number, lon: number, lat: number, pop: number): FoundPreview {
    const chk = this.check(polity, lon, lat);
    const res: FoundPreview = {
      ok: chk.ok,
      reason: chk.reason,
      text: foundRefusalText(chk),
      nearId: chk.nearId,
      nearName: chk.nearName,
      nearKm: chk.nearKm,
      cells: [],
      losers: [],
      safeKm: CITY_SAFE_KM,
      minKm: CITY_MIN_KM,
    };
    if (chk.reason === "land" || chk.reason === "ermo" || chk.reason === "rascunho" || chk.reason === "foreign") return res;
    const taken = new Map<number, number>();
    const cells = this.plan(polity, lon, lat, pop, taken);
    res.cells = cells;
    const mk = this.markId;
    const ids = [...taken.keys()].sort((a, b) => a - b);
    for (const id of ids) {
      const s = this.h.settlement(id);
      if (!s) continue;
      const nodes: FoundPreview["losers"][number]["nodes"] = [];
      if (this.nodes)
        this.nodes.each(lon, lat, SCAN_KM, (index, cell, good, nl, nt) => {
          if (this.mark[cell] !== mk || this.cityAt(cell) !== id) return;
          nodes.push({ index, good, withinSafeKm: kmBetween(s.lon, s.lat, nl, nt) <= CITY_SAFE_KM });
        });
      res.losers.push({ id, name: s.name, cells: taken.get(id)!, nodes });
    }
    return res;
  }

  /** A town's area for "Ver área": its cells and the nodes that serve it. */
  area(id: number): CityAreaView | null {
    const s = this.h.settlement(id);
    if (!s || !s.alive || s.mobile) return null;
    const cells = this.cellsOf(id);
    const nodes: CityAreaView["nodes"] = [];
    if (this.nodes) {
      const owner = this.h.field.owner;
      this.nodes.each(s.lon, s.lat, SCAN_KM, (index, cell, good, nl, nt) => {
        const inT = this.cityAt(cell) === id;
        if (inT || (owner[cell] === s.polity && kmBetween(s.lon, s.lat, nl, nt) <= CITY_SAFE_KM)) nodes.push({ index, good, inTerritory: inT });
      });
    }
    return { id, polityId: s.polity, cells, safeKm: CITY_SAFE_KM, radiusKm: territoryKm(s.pop), nodes };
  }
}

/** Unit directions E, NE, N, NW, W, SW, S, SE (fixed order for AI nudges). */
const R2 = Math.SQRT1_2;
const DIRS: readonly [number, number][] = [
  [1, 0],
  [R2, R2],
  [0, 1],
  [-R2, R2],
  [-1, 0],
  [-R2, -R2],
  [0, -1],
  [R2, -R2],
];
