/**
 * render-political (docs/M1-SPEC.md §6, GDD §3 "Fronteiras de tinta viva"): the living-ink political map.
 *  - uploads the snapshot's owner/ctrl field into tSimField (double-buffered: the previous field is kept
 *    for the transfer animations) and the eased polity palette into tSimPalette (./palette.ts);
 *  - runs the GPU passes (./passes.ts): land fraction + transfer capture → tPoliticalB, jump flood
 *    distance to the border + wet-edge glow + transfer progress → tPoliticalA;
 *  - the terrain shader paints with them (./glsl.ts: watercolour wash, ink line, hatch, wet edge, crack);
 *  - stamp / crack effects above the ground (./fx.ts) and curved civ labels (./labels.ts).
 * M2a: the player's realm (SimFeed.playerPolity) gets a gold-leaf inner border and shared borders of
 * realms at war (SimSnapshot.wars) a vermilion front, both through the palette (./palette.ts setWar).
 * Reads ctx.sim (SimFeed). Dev: `?polfake=1` drives everything from a fake world (./fake.ts) so the look
 * can be built before the simulation exists; `?warfake=1` adds a fake player realm + wars on the current
 * borders (real or fake world); `window.__topkingsPolitical` exposes debug triggers (also `war()`).
 * All motion runs on uAnimTime (freezes on pause); fades/eases of view state use real time.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, RenderLayer, SharedUniforms } from "../core/contract";
import { FIELD_FLAG, SIM_H, SIM_W, simCellOf, simLatOf, simLonOf, type MapMode, type PolityId, type WarInfo } from "../../sim/types";
import { unproject } from "../core/projection";
import { FakePolitics, pickFakeWars, type FakeWarState } from "./fake";
import { TransferFxLayer } from "./fx";
import { inputFromSnapshot, type PoliticalInput } from "./input";
import { Labels } from "./labels";
import { fakeOccupation, OccupationPlane } from "./occupation";
import { Palette } from "./palette";
import { CRACK_SECONDS, PoliticalPasses, SLOTS, SLOT_TAIL, STAMP_SECONDS, WET_SECONDS, type SlotState } from "./passes";

// M3: the Fé mode (render/faith) washes over the "reinos" look
// M4: the economy modes (render/economy) wash over the "reinos" look too
const MODE_INDEX: Record<MapMode, number> = { reinos: 0, culturas: 1, lume: 2, fe: 0, recursos: 0, feiras: 0, teia: 0, prosperidade: 0, instrucao: 0, revolta: 0 };
/** Minimum real time between two jump-flood rebuilds when only frontier ownership drifts (s). */
const JFA_MIN_INTERVAL = 0.25;
/** Minimum real time between two neighbour scans for the palette's contrast pass (s). */
const ADJ_MIN_INTERVAL = 1.5;
type Rect = [number, number, number, number];
const FULL: Rect = [0, 0, SIM_W - 1, SIM_H - 1];
const LL = { lon: 0, lat: 0 };

function unionRect(a: Rect | null, b: Rect): Rect {
  return a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : [b[0], b[1], b[2], b[3]];
}

/** Upload only the rows/columns of `r` (texSubImage per row), or the whole texture when that is cheaper. */
function uploadRect(tex: THREE.DataTexture, r: Rect): void {
  tex.clearUpdateRanges();
  const w = r[2] - r[0] + 1;
  const h = r[3] - r[1] + 1;
  if (w * h < SIM_W * SIM_H * 0.35 && h < 160) {
    for (let y = r[1]; y <= r[3]; y++) tex.addUpdateRange((y * SIM_W + r[0]) * 4, w * 4);
  }
  tex.needsUpdate = true;
}

function fieldTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(SIM_W * SIM_H * 4), SIM_W, SIM_H, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

interface DebugApi {
  stamp(lon?: number, lat?: number): void;
  crack(lon?: number, lat?: number): void;
  /** Pause the fake world's own events (debug captures). */
  hold(on: boolean): void;
  state(): Record<string, unknown>;
  /**
   * Override the war state (player realm + pairs at war); null = back to the snapshot / ?warfake.
   * E.g. `__topkingsPolitical.war(12, [[12, 40]])`.
   */
  war(player: number, pairs: [number, number][]): void;
  /** Dev: midpoint (lon, lat) of the shared border of a pair at war (default: the first pair). */
  front(k?: number): { a: number; b: number; lon: number; lat: number; cells: number } | null;
  /** Owner of the cell at (lon, lat) and its name label's state. */
  probe(lon: number, lat: number): Record<string, unknown>;
}

class PoliticalLayer implements RenderLayer {
  readonly name = "political";
  readonly object = new THREE.Group();
  private ctx: LayerContext;
  private u: SharedUniforms;
  private fields = [fieldTexture(), fieldTexture()];
  private cur = 0;
  private passes: PoliticalPasses;
  private palette = new Palette();
  private labels: Labels;
  private fx: TransferFxLayer;
  private fake: FakePolitics | null = null;
  private slots: SlotState[] = Array.from({ length: SLOTS + 1 }, () => ({ kind: -1, cellX: 0, cellY: 0, radiusKm: 0, start: 0 }) as SlotState);
  private nextSlot = 0;
  private lastVersion = -1;
  private hasData = false;
  private captured = false;
  private markFlips = false;
  private glowUntil = -1;
  private vis = 0;
  private selId: PolityId = 0;
  private selStr = 0;
  private mode = 0;
  private feW = 0;
  private originals: Pick<SharedUniforms, "tSimField" | "tSimPalette" | "tPoliticalA" | "tPoliticalB">;
  private lastInfo: Record<string, unknown> = {};
  /** Per field buffer: region changed since its GPU copy was last written (null = in sync). */
  private stale: (Rect | null)[] = [FULL, FULL];
  private jfaPending = false;
  /** Explored mask of the followed lineage (copy of the latest SimSnapshot.fog), for label culling. */
  private fog: Uint8Array | null = null;
  private sinceJfa = 1e9;
  private sinceAdj = 1e9;
  private adjPending = true;
  private aridMask: Uint8Array | null = null;
  /** Culturas mode: latest culture-per-cell buffer and the culture-tagged field copy built from it. */
  private cultCells: Uint16Array | null = null;
  private cultTex = fieldTexture();
  private cultDirty = false;
  private cultBuilt = false;
  private sinceCult = 1e9;
  private minorityIdx = new Map<number, number>();
  private minorityCells = 0;
  /** M2a war state: latest snapshot wars, the ?warfake pick, a debug override, the latest adjacency scan. */
  private wars: WarInfo[] | null = null;
  private warFake = false;
  private fakeWar: FakeWarState | null = null;
  private warOverride: FakeWarState | null = null;
  private warStamp = "";
  /** M2a-2: occupation plane (tSimOccupation), the last snapshot buffer seen, the fake's stamp. */
  private occ = new OccupationPlane();
  private occSrc: Uint16Array | null = null;
  private occFakeStamp = "";
  private sinceOccFake = 1e9;
  /** M4: how far the realm paint has receded for the Recursos / Feiras modes (eased). */
  private econW = 0;

  constructor(ctx: LayerContext) {
    this.ctx = ctx;
    this.u = ctx.uniforms;
    this.object.name = "political";
    this.originals = {
      tSimField: { value: this.u.tSimField.value },
      tSimPalette: { value: this.u.tSimPalette.value },
      tPoliticalA: { value: this.u.tPoliticalA.value },
      tPoliticalB: { value: this.u.tPoliticalB.value },
    };
    this.passes = new PoliticalPasses(this.u);
    this.labels = new Labels(this.u);
    this.fx = new TransferFxLayer(this.u, this.labels.atlasTexture);
    this.object.add(this.labels.object, this.fx.object);
    this.labels.setOwnerLookup((x, z) => {
      unproject(x, z, LL);
      const c = simCellOf(LL.lon, LL.lat);
      const d = this.fields[this.cur].image.data as Uint8Array;
      return d[c * 4] + 256 * d[c * 4 + 1];
    });
    // HUD: who owns the land at a point (city card: a deposit only works inside the realm, GDD §6c).
    (window as unknown as { __topkingsOwnerAt?: (lon: number, lat: number) => number }).__topkingsOwnerAt = (lon, lat) => {
      const c = simCellOf(lon, lat);
      const d = this.fields[this.cur].image.data as Uint8Array;
      return d[c * 4] + 256 * d[c * 4 + 1];
    };
    // names keep clear of the Nascente medallions, the town standards and (softly) the Veio threads
    this.labels.setMarks(ctx.assets.nascentes ?? [], () => this.ctx.sim.snapshot?.settlements ?? null, ctx.assets.veios ?? []);
    this.labels.setExploredLookup((x, z) => {
      if (!this.fog || this.ctx.sim.reveal) return true;
      unproject(x, z, LL);
      return this.fog[simCellOf(LL.lon, LL.lat)] >= 96;
    });

    let fakeArg: string | null = null;
    try {
      fakeArg = new URLSearchParams(window.location.search).get("polfake");
    } catch {
      fakeArg = null;
    }
    if (fakeArg === "1" || fakeArg === "dense") this.fake = new FakePolitics(ctx.assets, fakeArg === "dense");
    try {
      this.warFake = new URLSearchParams(window.location.search).get("warfake") === "1";
    } catch {
      this.warFake = false;
    }
    const api: DebugApi = {
      stamp: (lon, lat) => this.fake?.forceEvent("stamp", lon, lat),
      crack: (lon, lat) => this.fake?.forceEvent("crack", lon, lat),
      hold: (on) => this.fake?.hold(on),
      war: (player, pairs) => {
        this.warOverride = player || pairs?.length ? { player: player | 0, pairs: (pairs ?? []).map(([a, b]) => [a | 0, b | 0] as [number, number]) } : null;
        this.warStamp = "";
      },
      probe: (lon, lat) => {
        const c = simCellOf(lon, lat);
        const d = this.fields[this.cur].image.data as Uint8Array;
        const id = d[c * 4] + 256 * d[c * 4 + 1];
        const p = this.ctx.sim.snapshot?.polities.find((q) => q.id === id);
        return { id, name: p?.name ?? null, stage: p?.stage ?? null, label: p?.label ?? null, state: this.labels.debugLabel(id) };
      },
      front: (k = 0) => {
        const src = this.warOverride ?? this.fakeWar;
        const pr = src?.pairs[k];
        if (!pr) return null;
        const d = this.fields[this.cur].image.data as Uint8Array;
        const own = (c: number) => d[c * 4] + 256 * d[c * 4 + 1];
        let n = 0;
        let sx = 0;
        let sy = 0;
        for (let y = 0; y < SIM_H; y++) {
          for (let x = 0; x < SIM_W; x++) {
            const o = own(y * SIM_W + x);
            if (o !== pr[0]) continue;
            const e = own(y * SIM_W + ((x + 1) % SIM_W));
            const s2 = y + 1 < SIM_H ? own((y + 1) * SIM_W + x) : 0;
            const w = own(y * SIM_W + ((x + SIM_W - 1) % SIM_W));
            const nn = y > 0 ? own((y - 1) * SIM_W + x) : 0;
            if (e === pr[1] || s2 === pr[1] || w === pr[1] || nn === pr[1]) {
              n++;
              sx += x;
              sy += y;
            }
          }
        }
        if (!n) return { a: pr[0], b: pr[1], lon: 0, lat: 0, cells: 0 };
        const c = Math.round(sy / n) * SIM_W + Math.round(sx / n);
        return { a: pr[0], b: pr[1], lon: simLonOf(c), lat: simLatOf(c), cells: n };
      },
      state: () => ({ ...this.lastInfo, war: { ...this.palette.warInfo(), fake: this.fakeWar, wars: this.wars?.length ?? 0 }, cult: { built: this.cultBuilt, cells: this.minorityCells, cultures: this.minorityIdx.size, haveBuf: !!this.cultCells }, fake: !!this.fake, vis: this.vis, mode: this.mode, labels: this.labels.debugInfo(), palette: this.palette.debugInfo() }),
    };
    (window as unknown as { __topkingsPolitical?: DebugApi }).__topkingsPolitical = api;
  }

  update(f: FrameInfo): void {
    const u = f.uniforms;
    const r = f.renderer;
    const t = u.uAnimTime.value;
    const sim = this.ctx.sim;
    this.passes.warm(r);

    let input: PoliticalInput | null = null;
    if (this.fake) input = this.fake.step(this.hasData ? f.animDt : 0.4);
    else if (sim.snapshot && sim.version !== this.lastVersion) {
      this.lastVersion = sim.version;
      input = inputFromSnapshot(sim.snapshot);
      if (sim.snapshot.wars) this.wars = sim.snapshot.wars;
      const occ = sim.snapshot.occupation;
      if (occ && occ !== this.occSrc && !this.warFake && !this.warOverride) {
        this.occSrc = occ;
        this.occ.set(occ, u.uAnimTime.value);
      }
      const fog = sim.snapshot.fog;
      if (fog && fog.length === SIM_W * SIM_H) {
        if (!this.fog) this.fog = new Uint8Array(SIM_W * SIM_H);
        this.fog.set(fog);
        this.labels.invalidate();
      }
    }
    this.sinceJfa += f.dt;
    this.sinceAdj += f.dt;
    if (input) this.consume(input, f);
    if (this.jfaPending && this.sinceJfa >= JFA_MIN_INTERVAL) {
      this.passes.runJfa(r, this.fields[this.cur]);
      this.jfaPending = false;
      this.sinceJfa = 0;
      this.markFlips = true;
    }

    if (this.adjPending && this.hasData && this.sinceAdj >= ADJ_MIN_INTERVAL) {
      this.adjPending = false;
      this.sinceAdj = 0;
      const { pairs, arid, area } = this.scanAdjacency();
      this.palette.setAdjacency(pairs, arid);
      if (this.warFake) {
        this.fakeWar = pickFakeWars(pairs, area, sim.playerPolity || sim.followPolity, this.fakeWar);
        this.warStamp = "";
      }
      this.labels.retint((id) => this.palette.displayColor(id));
    }

    this.syncWar();
    this.syncFakeOccupation(f.dt);
    this.occ.update(t);
    if (this.occ.active) {
      u.tSimOccupation.value = this.occ.texture;
      u.uOccupation.value = 1;
    }

    // expire transfer slots
    let slotsActive = false;
    let expired = false;
    for (let i = 1; i <= SLOTS; i++) {
      const s = this.slots[i];
      if (s.kind < 0) continue;
      const dur = (s.kind === 1 ? CRACK_SECONDS : STAMP_SECONDS) + SLOT_TAIL;
      if (t - s.start > dur) {
        s.kind = -1;
        expired = true;
      } else slotsActive = true;
    }
    const fieldNow = this.fields[this.cur];
    if (expired && this.captured) this.passes.runCapture(r, fieldNow, this.fields[1 - this.cur], false, [], this.slots);
    if (this.hasData && (this.markFlips || slotsActive || expired || t < this.glowUntil)) {
      this.passes.runInfo(r, fieldNow, f.animDt / WET_SECONDS, this.markFlips, t, this.slots);
      this.markFlips = false;
    }
    // Culturas: paint minority cultures (a culture-tagged copy of the field, see glsl.ts)
    this.sinceCult += f.dt;
    const wantCult = (MODE_INDEX[sim.mapMode] ?? 0) === 1;
    if (wantCult && this.cultCells && (this.cultDirty || !this.cultBuilt) && this.sinceCult >= 0.5) this.buildCulture();
    u.tSimField.value = this.cultBuilt && (wantCult || u.uMapMode.value > 0.02) ? this.cultTex : fieldNow;
    u.tPoliticalA.value = this.passes.infoTexture;
    u.tPoliticalB.value = this.passes.bTexture;
    u.tSimPalette.value = this.palette.texture;

    // view state (real time: a paused map still answers the UI)
    const mode = MODE_INDEX[sim.mapMode] ?? 0;
    this.mode = mode;
    this.palette.update(f.dt, mode);
    const kv = 1 - Math.exp(-f.dt * 2.2);
    this.vis += ((this.hasData ? 1 : 0) - this.vis) * kv;
    if (Math.abs(this.vis - (this.hasData ? 1 : 0)) < 0.002) this.vis = this.hasData ? 1 : 0;
    // M3 Fé mode: the faith wash (render/faith) takes over; the realms fade to a faint underlay
    this.feW += ((sim.mapMode === "fe" ? 1 : 0) - this.feW) * (1 - Math.exp(-f.dt * 3.2));
    // M4 Recursos / Feiras (and GDD §6f Revolta): the realms recede the same way everywhere (not only where the wash happens to
    // cover them), so deposit icons, Feira fields and trade ribbons read over dense Europe as over the Nile
    const econT = sim.mapMode === "recursos" ? 0.62 : sim.mapMode === "feiras" ? 0.5 : sim.mapMode === "revolta" ? 0.55 : 0;
    this.econW += (econT - this.econW) * (1 - Math.exp(-f.dt * 3.2));
    u.uPolitical.value = this.vis * (1 - 0.6 * this.feW) * (1 - this.econW);
    u.uMapMode.value += (mode - u.uMapMode.value) * (1 - Math.exp(-f.dt * 3.5));
    if (sim.selectedPolity) this.selId = sim.selectedPolity;
    const selT = sim.selectedPolity ? 1 : 0;
    this.selStr += (selT - this.selStr) * (1 - Math.exp(-f.dt * 5));
    if (this.selStr < 0.002 && !selT) this.selId = 0;
    u.uPoliticalParams.value.set(this.selId, this.selStr, this.palette.modeW[2], 1);

    this.labels.update(f, this.vis, this.fake ? 0 : sim.followPolity, this.fake ? 0 : sim.selectedPolity);
    this.fx.update(f, this.vis);
  }

  private consume(input: PoliticalInput, f: FrameInfo): void {
    const r = f.renderer;
    const t = f.uniforms.uAnimTime.value;
    const fieldChanged = !!input.dirty || !this.captured;
    let flips = false;
    let ownersChanged = !this.captured || !input.dirty;
    if (fieldChanged) {
      const d: Rect = input.dirty ? [input.dirty[0], input.dirty[1], input.dirty[2], input.dirty[3]] : FULL;
      const src = input.field;
      const curData = this.fields[this.cur].image.data as Uint8Array;
      const bits = FIELD_FLAG.flipped | FIELD_FLAG.transfer;
      for (let y = d[1]; y <= d[3]; y++) {
        for (let x = d[0]; x <= d[2]; x++) {
          const i = (y * SIM_W + x) * 4;
          if (src[i + 3] & bits) flips = true;
          if (!ownersChanged && (src[i] !== curData[i] || src[i + 1] !== curData[i + 1])) ownersChanged = true;
        }
        if (flips && ownersChanged) break;
      }
      for (let b = 0; b < 2; b++) this.stale[b] = unionRect(this.stale[b], d);
      // ownership moved (or a transfer starts): swap buffers so the previous field keeps the old owners;
      // otherwise (ctrl / flag drift only) update the current buffer in place
      const swap = ownersChanged || input.transfers.length > 0;
      const target = swap ? 1 - this.cur : this.cur;
      const tex = this.fields[target];
      const data = tex.image.data as Uint8Array;
      if (src.length === data.length) data.set(src);
      uploadRect(tex, this.stale[target] ?? d);
      this.stale[target] = null;
      this.cur = target;
    }
    if (flips) {
      this.markFlips = true;
      this.glowUntil = t + WET_SECONDS + 0.25;
    }

    // transfers → slots + fx
    const news: { cellX: number; cellY: number; stored: number }[] = [];
    const byId = new Map(input.polities.map((p) => [p.id, p]));
    for (const tr of input.transfers) {
      const idx = (this.nextSlot++ % SLOTS) + 1;
      const crack = tr.kind === "crack";
      const s = this.slots[idx];
      s.kind = crack ? 1 : 0;
      s.cellX = ((tr.lon + 180) / 360) * SIM_W - 0.5;
      s.cellY = ((90 - tr.lat) / 180) * SIM_H - 0.5;
      s.radiusKm = Math.max(40, tr.radiusKm);
      s.start = t;
      news.push({ cellX: s.cellX, cellY: s.cellY, stored: idx + (crack ? SLOTS : 0) });
      const p = byId.get(tr.polityId);
      const initial = p ? Array.from(p.shortName || p.name)[0] ?? "" : "";
      this.fx.spawn(
        {
          kind: tr.kind,
          lon: tr.lon,
          lat: tr.lat,
          radiusKm: tr.radiusKm,
          color: p ? (this.palette.displayColor(p.id) ?? [p.color[0], p.color[1], p.color[2]]) : [200, 160, 90],
          glyph: initial ? this.labels.glyphFor(initial) : null,
        },
        t,
      );
    }
    if (!this.captured || (fieldChanged && news.length)) {
      this.passes.runCapture(r, this.fields[this.cur], this.fields[1 - this.cur], this.captured && news.length > 0, news, this.slots);
      this.captured = true;
    }
    if (fieldChanged && ownersChanged) {
      // distance to the border only depends on ownership: rebuild it at most ~4×/s while frontiers drift,
      // at once when a transfer animation needs it
      if (news.length || this.sinceJfa >= JFA_MIN_INTERVAL) {
        this.passes.runJfa(r, this.fields[this.cur]);
        this.jfaPending = false;
        this.sinceJfa = 0;
        this.markFlips = true;
      } else this.jfaPending = true;
    }

    if (input.culture && input.culture.length === SIM_W * SIM_H) {
      if (!this.cultCells) this.cultCells = new Uint16Array(SIM_W * SIM_H);
      this.cultCells.set(input.culture);
      this.cultDirty = true;
    }
    if (fieldChanged) this.cultDirty = true;
    if (fieldChanged && ownersChanged) this.adjPending = true;
    this.palette.setPolities(input.polities, input.cultures);
    this.labels.setPolities(input.polities, t);
    this.labels.retint((id) => this.palette.displayColor(id));
    this.hasData = input.polities.length > 0;
    this.lastInfo = { key: input.key, polities: input.polities.length, transfers: input.transfers.length, flips, ownersChanged };
  }

  /** Player realm + pairs at war → palette (only when they changed). */
  private syncWar(): void {
    const sim = this.ctx.sim;
    const src = this.warOverride ?? (this.warFake ? this.fakeWar : null);
    const player = src ? src.player : sim.playerPolity;
    const stamp = src ? `o${player}|${src.pairs.length}|${src === this.fakeWar ? "f" : "d"}` : `s${player}|${sim.version}`;
    if (stamp === this.warStamp) return;
    this.warStamp = stamp;
    const pairs: [number, number][] = [];
    if (src) pairs.push(...src.pairs);
    else if (this.wars) {
      for (const w of this.wars) for (const a of w.attackers) for (const d of w.defenders) pairs.push([a, d]);
    }
    this.palette.setWar(player, pairs, this.u.uAnimTime.value);
  }

  /** `?warfake=1` / debug override: fake occupation + ravaged land behind the fronts (rebuilt ~every 6 s). */
  private syncFakeOccupation(dt: number): void {
    const src = this.warOverride ?? (this.warFake ? this.fakeWar : null);
    if (!src || !this.hasData) return;
    this.sinceOccFake += dt;
    const stamp = `${src.player}|${src.pairs.map((p) => p.join(":")).join(",")}`;
    if (stamp === this.occFakeStamp && this.sinceOccFake < 6) return;
    this.occFakeStamp = stamp;
    this.sinceOccFake = 0;
    const { occ, rav } = fakeOccupation(this.fields[this.cur].image.data as Uint8Array, src.pairs);
    this.occ.set(occ, this.u.uAnimTime.value, rav);
  }

  /**
   * Culture-tagged copy of the current field for the Culturas mode: R/G owner and A flags as-is plus bits
   * core|frontier (6, never set together by the sim), B = index (1..255) of the minority culture on that cell (its culture is not the owner's), 0 none.
   * Index → colour goes to palette row 255. Indices stay stable while their culture is present.
   */
  private buildCulture(): void {
    const cells = this.cultCells;
    if (!cells) return;
    this.cultDirty = false;
    this.sinceCult = 0;
    const src = this.fields[this.cur].image.data as Uint8Array;
    const dst = this.cultTex.image.data as Uint8Array;
    const seen = new Set<number>();
    const idx = this.minorityIdx;
    const used = new Set(idx.values());
    let n = 0;
    let lastOwner = -1;
    let lastPc = 0;
    for (let c = 0; c < SIM_W * SIM_H; c++) {
      const i = c * 4;
      const o = src[i] + 256 * src[i + 1];
      dst[i] = src[i];
      dst[i + 1] = src[i + 1];
      dst[i + 3] = src[i + 3] | 6;
      let k = 0;
      if (o) {
        if (o !== lastOwner) {
          lastOwner = o;
          lastPc = this.palette.polityCulture(o);
        }
        const cc = cells[c];
        if (cc && lastPc && cc !== lastPc) {
          k = idx.get(cc) ?? 0;
          if (!k) {
            for (let j = 1; j < 256; j++)
              if (!used.has(j)) {
                k = j;
                break;
              }
            if (k) {
              idx.set(cc, k);
              used.add(k);
            }
          }
          if (k) {
            seen.add(cc);
            n++;
          }
        }
      }
      dst[i + 2] = k;
    }
    // free the indices of cultures no longer shown (next build can reuse them)
    for (const [cc] of idx) if (!seen.has(cc)) idx.delete(cc);
    const cols: ([number, number, number] | null)[] = new Array(256).fill(null);
    for (const [cc, k] of idx) cols[k] = this.palette.cultureRgb(cc) ?? [200, 170, 120];
    this.palette.setMinorityColors(cols);
    this.minorityCells = n;
    this.cultTex.needsUpdate = true;
    this.cultBuilt = true;
  }

  /** Desert (BWh/BWk = 2) / steppe (BSh/BSk = 1) weight per sim cell, built once from the Köppen map. */
  private aridCells(): Uint8Array {
    if (this.aridMask) return this.aridMask;
    const m = new Uint8Array(SIM_W * SIM_H);
    const k = this.ctx.assets.koppenAt;
    if (typeof k === "function") {
      for (let c = 0; c < m.length; c++) {
        const v = k(simLonOf(c), simLatOf(c));
        m[c] = v === 4 || v === 5 ? 2 : v === 6 || v === 7 ? 1 : 0;
      }
    }
    this.aridMask = m;
    return m;
  }

  /**
   * Bordering polity pairs in the current field (also across a 1-cell strait), and each realm's share of
   * arid land (desert counts full, steppe half) for the palette's sand rule.
   */
  private scanAdjacency(): { pairs: Set<number>; arid: Map<number, number>; area: Map<number, number> } {
    const d = this.fields[this.cur].image.data as Uint8Array;
    const pairs = new Set<number>();
    const own = (c: number) => d[c * 4] + 256 * d[c * 4 + 1];
    const am = this.aridCells();
    const cnt = new Map<number, number>();
    const dry = new Map<number, number>();
    for (let y = 0; y < SIM_H; y++) {
      const row = y * SIM_W;
      for (let x = 0; x < SIM_W; x++) {
        const o = own(row + x);
        if (!o) continue;
        cnt.set(o, (cnt.get(o) ?? 0) + 2);
        const a = am[row + x];
        if (a) dry.set(o, (dry.get(o) ?? 0) + a);
        for (let k = 0; k < 4; k++) {
          const nx = k === 0 ? x + 1 : k === 1 ? x + 2 : x;
          const ny = k < 2 ? y : y + (k === 2 ? 1 : 2);
          if (ny >= SIM_H) continue;
          const q = own(ny * SIM_W + (nx % SIM_W));
          if (q && q !== o) pairs.add(Math.min(o, q) * 65536 + Math.max(o, q));
        }
      }
    }
    const arid = new Map<number, number>();
    const area = new Map<number, number>();
    for (const [o, n] of cnt) {
      arid.set(o, (dry.get(o) ?? 0) / n);
      area.set(o, n / 2);
    }
    return { pairs, arid, area };
  }

  dispose(): void {
    const u = this.u;
    u.tSimField.value = this.originals.tSimField.value;
    u.tSimPalette.value = this.originals.tSimPalette.value;
    u.tPoliticalA.value = this.originals.tPoliticalA.value;
    u.tPoliticalB.value = this.originals.tPoliticalB.value;
    u.uPolitical.value = 0;
    if (u.tSimOccupation.value === this.occ.texture) {
      u.uOccupation.value = 0;
    }
    this.occ.dispose();
    for (const t of this.fields) t.dispose();
    this.cultTex.dispose();
    this.passes.dispose();
    this.palette.dispose();
    this.labels.dispose();
    this.fx.dispose();
    const w = window as unknown as { __topkingsPolitical?: DebugApi };
    delete w.__topkingsPolitical;
  }
}

export function createPoliticalLayer(ctx: LayerContext): RenderLayer | null {
  return new PoliticalLayer(ctx);
}
