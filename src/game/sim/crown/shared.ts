/**
 * Shared helpers of the crown (docs/M2-SPEC.md §2.8, §2.11, §2.14): polity lookups, adjacency
 * (shared borders), seeded streams, Chronicle event emission. Owned by sim-crown.
 *
 * Deterministic: only sim state is read; streams are stateless (`rngFor(...)` derives a fresh
 * generator from the world seed and stable keys, so nothing needs saving). Text is pt-BR.
 */
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { createRng, mixSeed, type Rng } from "../../core/names";
import {
  SIM_CELLS,
  SIM_W,
  type ChronicleCause,
  type ChronicleEvent,
  type ChronicleEventType,
  type CrownContext,
  type LineageId,
  type PolityId,
  type PolityInfo,
} from "../types";
import type { NoticeCategory } from "../../core/types";
import { fitTitle } from "../society/naming";

export const yearASOf = (day: number) => START_YEAR_AS - Math.floor(day / DAYS_PER_YEAR);
export const yearPhrase = (day: number) => {
  const y = yearASOf(day);
  return y <= 0 ? "No Ano 0" : `Em ${y} a.S.`;
};

/** Month index 0..11 of a day (GDD calendar; mirrors Simulation's MONTH_START). */
const MONTH_STARTS = [0, 30, 60, 91, 122, 152, 183, 213, 243, 274, 304, 334];
export function monthOf(day: number): number {
  const doy = day % DAYS_PER_YEAR;
  let m = 0;
  while (m < 11 && MONTH_STARTS[m + 1] <= doy) m++;
  return m;
}

export function pairKey(a: PolityId, b: PolityId): number {
  return a < b ? a * 65536 + b : b * 65536 + a;
}

export class CrownShared {
  readonly ctx: CrownContext;
  /** Per-month cache of PolityInfo (society.polities() allocates: called at most once per day). */
  private polDay = -1;
  private polMap = new Map<number, PolityInfo>();
  private polList: PolityInfo[] = [];

  constructor(ctx: CrownContext) {
    this.ctx = ctx;
  }

  get bridge() {
    return this.ctx.bridge;
  }

  rngFor(...parts: Array<string | number>): Rng {
    return createRng(mixSeed(this.ctx.world.seed, "crown", ...parts));
  }

  /**
   * All polities, cached: refreshed when older than `maxAgeDays` (0 = today's). society.polities()
   * allocates every PolityInfo (~0.2 ms with ~400 realms), so the AI strategy reads a list up to a
   * season old (deterministic: the refresh days depend only on the call days).
   */
  polities(day: number, maxAgeDays = 0): PolityInfo[] {
    if (this.polDay < 0 || day - this.polDay > maxAgeDays || day < this.polDay) {
      this.polList = this.ctx.society.polities();
      this.polMap.clear();
      for (const p of this.polList) this.polMap.set(p.id, p);
      this.polDay = day;
      this.listDay = day;
    }
    return this.polList;
  }

  /** Day of the last real refresh (survives dirtyPolities). */
  private listDay = -1;

  /**
   * Today's list even if dirtied since (perf: a declaration dirties the cache, and the next scan
   * would pay a full society.polities() again). Membership is as of today's first refresh; entries
   * are the society's live info objects. Callers must re-check liveness/war state themselves.
   */
  politiesToday(day: number): PolityInfo[] {
    return this.listDay === day ? this.polList : this.polities(day);
  }

  /**
   * The cached list as it is, never refreshed (views only: a refresh moves the cache's schedule, and a
   * resumed run starts with an empty cache, so a view that refreshed it would change what the AI reads).
   */
  peekPolities(): readonly PolityInfo[] {
    return this.polList;
  }

  /** Invalidate the polity cache (after a transfer / death within the same day). */
  dirtyPolities(): void {
    this.polDay = -1;
  }

  polity(id: PolityId, day: number): PolityInfo | null {
    if (!id) return null;
    this.polities(day);
    return this.polMap.get(id) ?? null;
  }

  isAlive(id: PolityId): boolean {
    if (!id) return false;
    const b = this.ctx.bridge;
    if (b) return b.isAlive(id);
    return this.ctx.society.polityDetail(id) !== null;
  }

  lineageOf(id: PolityId): LineageId {
    return id ? this.ctx.society.lineageOf(id) : 0;
  }

  /** Short display name ("Toruma") at the time (falls back to "um povo"). */
  shortName(id: PolityId, day: number): string {
    const p = this.polity(id, day) ?? this.ctx.society.polityDetail(id)?.polity ?? null;
    return p?.shortName || p?.name || "um povo";
  }

  fullName(id: PolityId, day: number): string {
    const p = this.polity(id, day) ?? this.ctx.society.polityDetail(id)?.polity ?? null;
    return p?.name || p?.shortName || "um povo";
  }

  // ---- adjacency (shared 4-neighbour borders on the field) ----

  /** Polities sharing a border with `p` right now (exact full-grid scan, ~0.5 ms: rare callers only). */
  neighboursOf(p: PolityId, out: Set<number> = new Set()): Set<number> {
    out.clear();
    if (!p) return out;
    const owner = this.ctx.field.owner;
    for (let c = 0; c < SIM_CELLS; c++) {
      if (owner[c] !== p) continue;
      const x = c % SIM_W;
      const r = c - x;
      const e = owner[r + (x === SIM_W - 1 ? 0 : x + 1)];
      const w = owner[r + (x === 0 ? SIM_W - 1 : x - 1)];
      if (e && e !== p) out.add(e);
      if (w && w !== p) out.add(w);
      if (c >= SIM_W) {
        const n = owner[c - SIM_W];
        if (n && n !== p) out.add(n);
      }
      if (c + SIM_W < SIM_CELLS) {
        const s = owner[c + SIM_W];
        if (s && s !== p) out.add(s);
      }
    }
    return out;
  }

  /** Every bordering pair (pairKey) in one scan (first AI adjacency). Sorted ascending. */
  allBorders(): number[] {
    const set = new Set<number>();
    this.scanBorders(0, SIM_CELLS / SIM_W, set);
    return [...set].sort((a, b) => a - b);
  }

  /** Add the bordering pairs of rows [y0, y1) (each cell vs its east and south neighbour) to `set`. */
  scanBorders(y0: number, y1: number, set: Set<number>): void {
    const owner = this.ctx.field.owner;
    const rows = SIM_CELLS / SIM_W;
    // Borders run along rows: the same pair repeats cell after cell, so skip the Set for repeats.
    // Perf (M5 Passada B): row by row (no modulo per cell), interior cells (same owner east and south)
    // cost two reads and two compares.
    let lastE = -1;
    let lastS = -1;
    for (let y = y0; y < y1; y++) {
      const r0 = y * SIM_W;
      const south = y + 1 < rows;
      for (let x = 0; x < SIM_W; x++) {
        const c = r0 + x;
        const o = owner[c];
        if (!o) continue;
        const e = owner[x === SIM_W - 1 ? r0 : c + 1];
        if (e !== o && e) {
          const k = o < e ? o * 65536 + e : e * 65536 + o;
          if (k !== lastE) {
            set.add(k);
            lastE = k;
          }
        }
        if (south) {
          const s = owner[c + SIM_W];
          if (s !== o && s) {
            const k = o < s ? o * 65536 + s : s * 65536 + o;
            if (k !== lastS) {
              set.add(k);
              lastS = k;
            }
          }
        }
      }
    }
  }

  // ---- Chronicle ----

  /**
   * Emit a Chronicle event through the society (ids stay monotonic, history and lineage milestones
   * recorded there). No-op without a bridge (stand-in societies). Returns the id (0 = not emitted).
   */
  emit(
    day: number,
    type: ChronicleEventType,
    importance: 0 | 1 | 2 | 3,
    category: NoticeCategory,
    actors: PolityId[],
    place: { lon: number; lat: number; name: string },
    causes: ChronicleCause[],
    title: string,
    text: string,
  ): number {
    const b = this.ctx.bridge;
    if (!b) return 0;
    const lineages: number[] = [];
    for (const a of actors) {
      const l = this.lineageOf(a);
      if (l && !lineages.includes(l)) lineages.push(l);
    }
    const e: Omit<ChronicleEvent, "id"> = {
      day,
      yearAS: yearASOf(day),
      type,
      actors: actors.slice(),
      actorNames: actors.map((a) => this.fullName(a, day)),
      lineages,
      place,
      causes,
      title: fitTitle(title),
      text,
      importance,
      category,
    };
    return b.emitEvent(e);
  }

  /** Where a polity "is" for an event (its capital). */
  placeOf(p: PolityId, day: number): { lon: number; lat: number; name: string } {
    const b = this.ctx.bridge;
    const cap = b ? b.capitalOf(p) : 0;
    const s = cap && b ? b.settlement(cap) : null;
    if (s) return { lon: s.lon, lat: s.lat, name: s.name };
    const info = this.polity(p, day);
    return info ? { lon: info.capitalLon, lat: info.capitalLat, name: info.shortName } : { lon: 0, lat: 0, name: "" };
  }
}
