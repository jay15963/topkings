/**
 * render M5 "Mapa" (GDD §6c, docs/M5-SPEC.md "Mapa"): what the armies layer adds to the map overlay
 * (mapOverlay.tsx) every frame —
 *  - city nameplates (name + flag + population; red at war with the player, blue for allies, green
 *    on the player's own), picked ~5×/s by a greedy screen-space declutter (player > capital > size),
 *    explored land only, more of them as the view closes in (Atlas: great cities and capitals);
 *  - GDD §6f: a revolt medallion on city plates (yellow = risk, red pulsing = rising imminent, banner =
 *    risen) with the % and the two biggest causes on hover; in the "Revolta" map mode every plate
 *    carries its revolt % chip (green → red);
 *  - a badge on every drawn host: realm flag, attrition bar (worst of supply and budget: red / yellow /
 *    green), reason medallion when attriting, land / sea medallion over colonists.
 * Reads the M5 snapshot fields loosely (ArmyInfo.attrition / .flag / .coastal, the player's allies):
 * until sim-units / sim-diplo publish them, the M3 supply fields stand in.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext } from "../core/contract";
import { W, project } from "../core/contract";
import { STAGE_FOOTPRINT_KM } from "../cities/layout";
import { ARMY_FLAG, SETTLEMENT_FLAG, SIM_H, SIM_W, type ArmyInfo, type FlagSpec, type PolityInfo, type SimSnapshot } from "../../sim/types";
import { fmtPop, getMapOverlay, releaseMapOverlay, type ArmyBadge, type AttrIcon, type AttrTier, type CityPlate, type MapOverlay, type PlateRevolt } from "./mapOverlay";
import { REVOLT_FLAG, REVOLT_LABEL, REVOLT_TOP, type CityRevoltBlock } from "../../sim/society/revolt";
import { RISE_MONTHS } from "../../sim/society/tuning";
import { UNIT_DEFS } from "../../sim/war/units";
import { SHIP_DEFS } from "../../sim/war/naval";
import { UNIT_DEFAULT_GLYPH, UNIT_GLYPH } from "@/ui/hud/diplo/m5View";
import { SHIP_GLYPH } from "@/ui/hud/navy/NavyHud";

/** One queued build on a plate: unit or ship, its days and progress. */
interface QueuedBuild {
  label: string;
  glyph: string;
  ship: boolean;
  start: number;
  done: number;
}

/** What the badge needs from a drawn host (armies/index.ts UnitRec). */
export interface MarkUnit {
  id: number;
  info: ArmyInfo;
  x: number;
  y: number;
  z: number;
  alpha: number;
  pin: number;
  footPx: number;
  visible: boolean;
  keep: boolean;
}

/** M5 fields read loosely (sim-units / sim-diplo add them). */
type ArmyM5 = ArmyInfo & {
  attrition?: { tier?: AttrTier; reasons?: unknown[]; supplyUsed?: number; supplyLimit?: number } | null;
  flag?: FlagSpec | null;
  coastal?: boolean;
  units?: { kind?: string }[];
};

const MAX_CITIES = 48;

/** The plate's revolt medallion / chip for one town (null = nothing to show). */
function plateRevolt(rv: number, fl: number, months: number, top: Uint8Array | undefined, k: number, mode: boolean): PlateRevolt | null {
  if (fl & REVOLT_FLAG.capital) return null;
  const risen = (fl & REVOLT_FLAG.risen) !== 0;
  const tier: PlateRevolt["tier"] = risen ? "risen" : fl & REVOLT_FLAG.imminent ? "crit" : fl & REVOLT_FLAG.risk ? "warn" : "calm";
  if (tier === "calm" && !mode) return null;
  const lines: string[] = [];
  if (risen) lines.push("Levantada: Guerra de Independência");
  else if (tier === "crit") {
    const left = Math.max(1, RISE_MONTHS - months);
    lines.push(`Levante iminente: ~${left >= 12 ? `${Math.round(left / 12)} ano${left >= 18 ? "s" : ""}` : `${left} ${left > 1 ? "meses" : "mês"}`} no vermelho e a cidade se levanta`);
  } else if (tier === "warn") lines.push("Risco de levante");
  else lines.push((fl & REVOLT_FLAG.calm) !== 0 ? "Calma depois de um levante esmagado" : "Tranquila");
  if (top && !risen) {
    const causes: string[] = [];
    for (let j = 0; j < 2; j++) {
      const c = top[k * 2 + j];
      if (c !== 255 && c < REVOLT_TOP.length) causes.push(REVOLT_LABEL[REVOLT_TOP[c]]);
    }
    if (causes.length) lines.push(`Motivos: ${causes.join(" · ")}`);
  }
  const calm: string[] = [];
  if (fl & REVOLT_FLAG.garrison) calm.push("guarnição");
  if (fl & REVOLT_FLAG.governor) calm.push("Casa do Governador");
  if (fl & REVOLT_FLAG.relief) calm.push("alívio de imposto");
  if (calm.length) lines.push(`Acalmam: ${calm.join(", ")}`);
  return { tier, pct: rv, text: lines.join(" | "), chip: mode };
}

const PICK_EVERY_S = 0.2;
/** Fallback "the village will reach the sea" distance to the coastline (km). */
const COAST_KM = 14;

const REASON_TEXT: Record<AttrIcon, string> = {
  supply: "A cidade não sustenta tantas unidades",
  far: "Longe de cidades: sem suprimento",
  border: "Território fechado: sem suprimento",
  budget: "Orçamento do exército cortado",
  hunger: "Sem comida e sem forragem",
  winter: "Inverno rigoroso",
  other: "Desgaste",
};

function iconOfKey(k: string): AttrIcon {
  const s = k.toLowerCase();
  if (s.includes("budget") || s.includes("orc") || s.includes("orç") || s.includes("pay") || s.includes("soldo")) return "budget";
  if (s.includes("border") || s.includes("closed") || s.includes("fronteira") || s.includes("territ")) return "border";
  if (s.includes("starv") || s.includes("hunger") || s.includes("food") || s.includes("fome")) return "hunger";
  if (s.includes("winter") || s.includes("season") || s.includes("monsoon") || s.includes("invern")) return "winter";
  if (s.includes("limit") || s.includes("over") || s.includes("capacity") || s.includes("sustent") || s.includes("support")) return "supply";
  if (s.includes("far") || s.includes("cut") || s.includes("longe") || s.includes("supply") || s.includes("distance")) return "far";
  return "other";
}

/** sim/war/units.ts ATTRITION_REASON_TEXT (copied: render does not pull the sim module in). */
const SIM_REASON_TEXT: Record<string, string> = {
  overSupply: "As cidades do reino não sustentam tantas unidades",
  farFromCities: "Longe de cidades que abasteçam",
  closedTerritory: "Território fechado: ninguém abastece aqui",
  budgetCut: "Orçamento do exército cortado",
  budgetLow: "Orçamento do exército apertado",
  starving: "Sem comida",
  winter: "Inverno rigoroso",
};

/** AttritionReason as sim-units sends it: a string code or { kind, text?, units?, limit? }. */
function reasonOf(x: unknown): { icon: AttrIcon; text: string } {
  if (typeof x === "string") {
    const icon = iconOfKey(x);
    if (SIM_REASON_TEXT[x]) return { icon, text: SIM_REASON_TEXT[x] };
    return { icon, text: icon === "other" && x.includes(" ") ? x : REASON_TEXT[icon] };
  }
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    const key = String(o.kind ?? o.code ?? o.type ?? "");
    const icon = iconOfKey(key);
    let text = typeof o.text === "string" ? o.text : typeof o.label === "string" ? o.label : REASON_TEXT[icon];
    if (typeof o.text !== "string" && icon === "supply" && typeof o.units === "number" && typeof o.limit === "number")
      text = `A cidade não sustenta ${o.units} unidades, limite ${o.limit}`;
    return { icon, text };
  }
  return { icon: "other", text: REASON_TEXT.other };
}

/** The player's allies, from whichever M5 shape sim-diplo publishes. */
export function alliesOf(s: SimSnapshot, player: number): Set<number> {
  const out = new Set<number>();
  if (!player) return out;
  const any = s as unknown as Record<string, unknown>;
  const pick = (v: unknown) => {
    if (Array.isArray(v)) for (const x of v) if (typeof x === "number") out.add(x);
      else if (x && typeof x === "object") {
        const o = x as Record<string, unknown>;
        const id = o.id ?? o.polityId ?? o.targetId;
        if (typeof id === "number" && (o.alliance === true || o.ally === true || o.treaty === "alliance" || o.kind === "alliance")) out.add(id);
      }
  };
  pick(any.allies);
  const d = (any.diplomacy ?? any.diplo ?? any.relations) as Record<string, unknown> | null | undefined;
  if (d && typeof d === "object") {
    pick(d.allies);
    pick(d.treaties);
    pick(d.relations);
    pick(d.list);
  }
  const me = s.polities.find((p) => p.id === player) as (PolityInfo & { allies?: unknown }) | undefined;
  if (me) pick(me.allies);
  for (const p of s.polities as (PolityInfo & { ally?: boolean; allied?: boolean })[]) if (p.ally === true || p.allied === true) out.add(p.id);
  out.delete(player);
  return out;
}

function enemiesOf(s: SimSnapshot, player: number): Set<number> {
  const out = new Set<number>();
  if (!player) return out;
  for (const w of s.wars ?? []) {
    if (w.attackers.includes(player)) for (const d of w.defenders) out.add(d);
    else if (w.defenders.includes(player)) for (const a of w.attackers) out.add(a);
  }
  return out;
}

export class MapMarks {
  private ov: MapOverlay | null;
  private canvas: HTMLCanvasElement;
  private v3 = new THREE.Vector3();
  private xz = { x: 0, z: 0 };
  private version = -1;
  // settlement copy (the snapshot's buffers are recycled after the frame)
  private n = 0;
  private sid = new Uint32Array(0);
  private lon = new Float32Array(0);
  private lat = new Float32Array(0);
  private pop = new Float32Array(0);
  private pol = new Uint16Array(0);
  private stage = new Uint8Array(0);
  private sflags = new Uint8Array(0);
  private names = new Map<number, string>();
  private fog: Uint8Array | null = null;
  private polities = new Map<number, PolityInfo>();
  private enemies = new Set<number>();
  private allies = new Set<number>();
  private player = 0;
  private pickAt = -1e9;
  /** Cities picked this round: index, scene x/y/z (y = ground), lift px. */
  private picked: { i: number; x: number; y: number; z: number; lift: number; item: CityPlate }[] = [];
  private cand: { i: number; sx: number; sy: number; w: number; pri: number; y: number }[] = [];
  private plateCache = new Map<number, CityPlate>();
  /** GDD §6f: the last revolt layer (null in a snapshot = unchanged) and its id → index map. */
  private revolt: CityRevoltBlock | null = null;
  private revoltIdx = new Map<number, number>();
  private revoltMode = false;
  private badgeCache = new Map<number, ArmyBadge>();
  stats = { cities: 0, badges: 0 };

  constructor(private ctx: LayerContext) {
    this.canvas = ctx.three.renderer.domElement;
    this.ov = getMapOverlay(this.canvas);
  }

  private sync(s: SimSnapshot, player: number): void {
    const b = s.settlements;
    const n = b.count;
    if (this.sid.length < n) {
      const cap = Math.max(64, n * 2);
      this.sid = new Uint32Array(cap);
      this.lon = new Float32Array(cap);
      this.lat = new Float32Array(cap);
      this.pop = new Float32Array(cap);
      this.pol = new Uint16Array(cap);
      this.stage = new Uint8Array(cap);
      this.sflags = new Uint8Array(cap);
    }
    this.n = n;
    this.sid.set(b.id.subarray(0, n));
    this.lon.set(b.lon.subarray(0, n));
    this.lat.set(b.lat.subarray(0, n));
    this.pop.set(b.pop.subarray(0, n));
    this.pol.set(b.polityId.subarray(0, n));
    this.stage.set(b.stage.subarray(0, n));
    this.sflags.set(b.flags.subarray(0, n));
    for (const nm of s.settlementNames) this.names.set(nm.id, nm.name);
    if (s.fog) {
      if (!this.fog || this.fog.length !== s.fog.length) this.fog = new Uint8Array(s.fog.length);
      this.fog.set(s.fog);
    }
    this.polities.clear();
    for (const p of s.polities) this.polities.set(p.id, p);
    if (s.cityRevolt && s.cityRevolt !== this.revolt) {
      this.revolt = s.cityRevolt;
      this.revoltIdx.clear();
      const ids = s.cityRevolt.ids;
      for (let k = 0; k < ids.length; k++) this.revoltIdx.set(ids[k], k);
    }
    this.player = player;
    this.enemies = enemiesOf(s, player);
    this.allies = alliesOf(s, player);
    this.plateCache.clear();
    this.pickAt = -1e9;
  }

  private explored(lon: number, lat: number): boolean {
    if (!this.fog || this.ctx.sim.reveal || !this.ctx.sim.followPolity) return true;
    const x = Math.min(SIM_W - 1, Math.max(0, Math.floor(((lon + 180) / 360) * SIM_W)));
    const y = Math.min(SIM_H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * SIM_H)));
    return this.fog[y * SIM_W + x] > 96;
  }

  private rel(polity: number): "war" | "ally" | "own" | "" {
    if (!polity) return "";
    if (polity === this.player) return "own";
    if (this.enemies.has(polity)) return "war";
    if (this.allies.has(polity)) return "ally";
    return "";
  }

  /** Project scene (x, y, z) to canvas CSS px (x wrapped to the view); false when off screen. */
  private toScreen(f: FrameInfo, x: number, y: number, z: number, out: { sx: number; sy: number }, margin = 1.1): boolean {
    const xn = x + W * Math.round((f.view.centerX - x) / W);
    this.v3.set(xn, y, z).project(f.camera3);
    if (this.v3.z > 1 || Math.abs(this.v3.x) > margin || Math.abs(this.v3.y) > margin) return false;
    out.sx = ((this.v3.x + 1) / 2) * f.view.viewportWidth;
    out.sy = ((1 - this.v3.y) / 2) * f.view.viewportHeight;
    return true;
  }

  private sxy = { sx: 0, sy: 0 };

  private pickCities(f: FrameInfo): void {
    const widthKm = f.view.widthKm;
    const minStage = widthKm > 7000 ? 4 : widthKm > 3500 ? 3 : widthKm > 1500 ? 2 : 1;
    const capitalsFrom = widthKm > 12000 ? 99 : 1;
    const exag = f.uniforms.uExaggeration.value;
    const seabed = f.uniforms.uSeabedScale.value;
    const vb = f.view.visibleBoundsXZ;
    let sieges: Map<number, NonNullable<NonNullable<typeof this.ctx.sim.snapshot>["sieges"]>[number]> | null = null;
    for (const sg of this.ctx.sim.snapshot?.sieges ?? []) {
      if (sg.state !== "investing" && sg.state !== "starving" && sg.state !== "breached") continue;
      (sieges ??= new Map()).set(sg.settlementId, sg);
    }
    // GDD §6h: the player's unit and ship queues by town (the plate medallion shows the one in work).
    const snap = this.ctx.sim.snapshot;
    const today = snap?.day ?? 0;
    let queues: Map<number, QueuedBuild[]> | null = null;
    for (const b of snap?.unitBuilds ?? []) {
      const def = (UNIT_DEFS as Record<string, { label: string } | undefined>)[b.kind];
      const list = (queues ??= new Map()).get(b.settlementId) ?? [];
      list.push({ label: def?.label ?? String(b.kind), glyph: UNIT_GLYPH[b.kind] ?? UNIT_DEFAULT_GLYPH, ship: false, start: b.startDay, done: b.doneDay });
      queues.set(b.settlementId, list);
    }
    for (const b of snap?.shipBuilds ?? []) {
      const def = (SHIP_DEFS as Record<string, { label: string } | undefined>)[b.kind];
      const list = (queues ??= new Map()).get(b.settlementId) ?? [];
      list.push({ label: def?.label ?? String(b.kind), glyph: SHIP_GLYPH[b.kind] ?? UNIT_DEFAULT_GLYPH, ship: true, start: b.startDay, done: b.doneDay });
      queues.set(b.settlementId, list);
    }
    const cand = this.cand;
    cand.length = 0;
    for (let i = 0; i < this.n; i++) {
      const st = this.stage[i];
      const fl = this.sflags[i];
      const pol = this.pol[i];
      const own = pol !== 0 && pol === this.player;
      // The player's own camps and villages always get a plate (green), even at stage 0 / mobile.
      if (!own && (st === 0 || (fl & SETTLEMENT_FLAG.mobile) !== 0)) continue;
      const cap = (fl & SETTLEMENT_FLAG.capital) !== 0;
      if (st < minStage && !(cap && st >= capitalsFrom && widthKm < 7000) && !(own && widthKm < 3500)) continue;
      const lon = this.lon[i];
      const lat = this.lat[i];
      project(lon, lat, this.xz);
      const xn = this.xz.x + W * Math.round((f.view.centerX - this.xz.x) / W);
      if (xn < vb.minX || xn > vb.maxX || this.xz.z < vb.minZ || this.xz.z > vb.maxZ) continue;
      if (!this.toScreen(f, this.xz.x, 0, this.xz.z, this.sxy, 1.0)) continue;
      if (!this.explored(lon, lat)) continue;
      const name = this.names.get(this.sid[i]) ?? "";
      if (!name) continue;
      let pri = this.pop[i] / 1e6 + st;
      if (cap) pri += 6;
      if (own) pri += 20;
      const r = this.rel(pol);
      if (r === "war") pri += 10;
      else if (r === "ally") pri += 4;
      // the revolt medallion / % chip widen the plate (declutter)
      let extra = 0;
      const rk = this.revolt ? this.revoltIdx.get(this.sid[i]) : undefined;
      if (rk !== undefined && this.revolt) {
        const rf = this.revolt.flags[rk];
        if (rf & (REVOLT_FLAG.risk | REVOLT_FLAG.imminent | REVOLT_FLAG.risen)) extra += 18;
        if (this.revoltMode && !(rf & REVOLT_FLAG.capital)) extra += 32;
      }
      if (own && queues?.has(this.sid[i])) extra += 64; // GDD §6h queue medallion (left side; symmetric box)
      cand.push({ i, sx: this.sxy.sx, sy: this.sxy.sy, w: name.length * 7 + 62 + extra, pri, y: 0 });
    }
    cand.sort((a, b) => b.pri - a.pri);
    const kept: { sx: number; sy: number; w: number }[] = [];
    const old = this.picked;
    this.picked = [];
    for (const c of cand) {
      if (this.picked.length >= MAX_CITIES) break;
      let ok = true;
      for (const k of kept)
        if (Math.abs(k.sx - c.sx) < (k.w + c.w) / 2 + 4 && Math.abs(k.sy - c.sy) < 22) {
          ok = false;
          break;
        }
      if (!ok) continue;
      kept.push(c);
      const i = c.i;
      const id = this.sid[i];
      let item: CityPlate | undefined = this.plateCache.get(id);
      if (!item) {
        const p = this.polities.get(this.pol[i]);
        const st = this.stage[i];
        item = {
          kind: "city",
          key: `c${id}`,
          name: this.names.get(id) ?? "",
          pop: fmtPop(this.pop[i]),
          flag: p?.flag ?? null,
          rel: this.rel(this.pol[i]),
          capital: (this.sflags[i] & SETTLEMENT_FLAG.capital) !== 0,
          size: st >= 4 ? 2 : st >= 3 ? 1 : 0,
        };
        this.plateCache.set(id, item);
      }
      // GDD §6f: the revolt medallion (risk / imminent / risen), and the % chip in the Revolta mode
      const rb = this.revolt;
      const rk = rb ? this.revoltIdx.get(id) : undefined;
      const pr = rb && rk !== undefined ? plateRevolt(rb.revolt[rk], rb.flags[rk], rb.months[rk], rb.top, rk, this.revoltMode) : null;
      if (pr || item.revolt) {
        const o = item.revolt;
        if (!pr) item = { ...item, revolt: undefined };
        else if (!o || o.tier !== pr.tier || o.pct !== pr.pct || o.text !== pr.text || o.chip !== pr.chip) item = { ...item, revolt: pr };
        this.plateCache.set(id, item);
      }
      // GDD §6h: the unit / ship in work above the plate (gold ring = progress, +N = more queued)
      const ql = own(this.pol[i], this.player) ? queues?.get(id) : undefined;
      const pq = ql && ql.length ? plateQueue(ql, today) : undefined;
      if (pq || item.queue) {
        const o = item.queue;
        if (!pq) item = { ...item, queue: undefined };
        else if (!o || o.glyph !== pq.glyph || o.more !== pq.more || Math.abs(o.p - pq.p) > 0.01 || o.text !== pq.text) item = { ...item, queue: pq };
        this.plateCache.set(id, item);
      }
      // a besieged town carries the siege bar on its plate (progress toward the fall)
      const sg = sieges?.get(id);
      if (sg || item.siege) {
        const text = sg ? `Cerco: ${Math.round(sg.progress * 100)}% até cair · muralha ${Math.round((100 * sg.wallHp) / Math.max(1, sg.wallHpMax))}% · guarnição ${Math.round(sg.garrison)} · comida ${Math.max(0, Math.round(sg.foodDays))} dias` : "";
        if (!sg) item = { ...item, siege: undefined };
        else if (!item.siege || Math.abs(item.siege.p - sg.progress) > 0.01 || item.siege.text !== text) item = { ...item, siege: { p: sg.progress, text } };
        this.plateCache.set(id, item);
      }
      project(this.lon[i], this.lat[i], this.xz);
      const y = Math.max(0, this.ctx.assets.groundKmAt(this.lon[i], this.lat[i], widthKm, seabed)) * exag;
      this.picked.push({ i, x: this.xz.x, y, z: this.xz.z, lift: 0, item });
    }
    old.length = 0;
  }

  update(f: FrameInfo, units: Iterable<MarkUnit>, player: number, selected: number): void {
    const ov = this.ov;
    if (!ov) return;
    const s = this.ctx.sim.snapshot;
    const real = f.uniforms.uRealTime.value;
    if (s && (this.ctx.sim.version !== this.version || player !== this.player)) {
      this.version = this.ctx.sim.version;
      this.sync(s, player);
    }
    const rmode = this.ctx.sim.mapMode === "revolta";
    if (rmode !== this.revoltMode) {
      this.revoltMode = rmode;
      this.pickAt = -1e9;
    }
    if (real - this.pickAt > PICK_EVERY_S) {
      this.pickAt = real;
      this.pickCities(f);
    }
    // cities
    ov.begin("c");
    const kmpp = Math.max(1e-6, f.view.kmPerPixel);
    let nc = 0;
    for (const p of this.picked) {
      if (!this.toScreen(f, p.x, p.y, p.z, this.sxy, 1.15)) continue;
      const foot = STAGE_FOOTPRINT_KM[this.stage[p.i]] ?? 5;
      const lift = Math.min(40, (foot / kmpp) * 0.45) + 6;
      ov.put(p.item, this.sxy.sx, this.sxy.sy - lift, 1, p.item.rel === "own" ? 3 : 2);
      nc++;
    }
    ov.end("c", f.dt, real);
    // army badges
    ov.begin("a");
    let na = 0;
    for (const r of units) {
      const want = r.alpha * r.pin;
      if (!r.visible || !r.keep || want < 0.02) continue;
      if (!this.toScreen(f, r.x, r.y, r.z, this.sxy, 1.1)) continue;
      const a = r.info as ArmyM5;
      const item = this.badge(a);
      const miniPx = Math.min(r.footPx, 60);
      const lift = 24 + miniPx * 0.55;
      ov.put(item, this.sxy.sx, this.sxy.sy - lift, want, r.id === selected ? 6 : a.polityId === player ? 5 : 4);
      na++;
    }
    ov.end("a", f.dt, real);
    this.stats.cities = nc;
    this.stats.badges = na;
  }

  private badge(a: ArmyM5): ArmyBadge {
    let tier: AttrTier;
    let reasons: { icon: AttrIcon; text: string }[] = [];
    const at = a.attrition;
    if (at && at.tier) {
      tier = at.tier;
      if (tier === "red")
        reasons = (at.reasons ?? []).map((x) => {
          const r = reasonOf(x);
          if (x === "overSupply" && typeof at.supplyUsed === "number" && typeof at.supplyLimit === "number")
            r.text = `As cidades não sustentam ${at.supplyUsed} unidades, limite ${at.supplyLimit}`;
          return r;
        });
    } else {
      const starving = (a.flags & ARMY_FLAG.starving) !== 0;
      const cut = a.supply === "cut";
      const harsh = a.season === "harshWinter" || a.season === "monsoon";
      tier = starving || cut || (a.attritionDay ?? 0) > 0.002 ? "red" : a.supply === "supplied" || a.season === "winter" ? "yellow" : "green";
      if (tier === "red") {
        if (starving) reasons.push({ icon: "hunger", text: REASON_TEXT.hunger });
        if (cut) reasons.push({ icon: "far", text: REASON_TEXT.far });
        if (harsh) reasons.push({ icon: "winter", text: a.season === "monsoon" ? "Monção: chuvas e cheias" : REASON_TEXT.winter });
        if (reasons.length === 0) reasons.push({ icon: "other", text: "Perdendo homens" });
      }
    }
    if (tier === "red" && reasons.length === 0) reasons.push({ icon: "other", text: "Perdendo homens" });
    const isColony = a.kind === "colonists" || (a.units?.some((u) => u.kind === "colono") ?? false);
    // sim-units sends `coastal`; until then the coastline distance where the colonists stand stands in
    const coastal = typeof a.coastal === "boolean" ? a.coastal : isColony ? this.ctx.assets.coastDistKm(a.lon, a.lat) < COAST_KM : false;
    const colony: "land" | "sea" | "" = isColony ? (coastal ? "sea" : "land") : "";
    const flag = a.flag ?? this.polities.get(a.polityId)?.flag ?? null;
    const fill = a.menMax > 0 ? a.men / a.menMax : 1;
    const prev = this.badgeCache.get(a.id);
    // reuse the object while nothing visible changed (the overlay compares signatures anyway)
    if (
      prev &&
      prev.tier === tier &&
      prev.flag === flag &&
      prev.colony === colony &&
      Math.abs(prev.fill - fill) < 0.025 &&
      prev.reasons.length === reasons.length &&
      prev.reasons.every((r, i) => r.text === reasons[i].text)
    )
      return prev;
    const item: ArmyBadge = { kind: "army", key: `a${a.id}`, flag, tier, fill, reasons, colony, rel: this.rel(a.polityId) };
    this.badgeCache.set(a.id, item);
    if (this.badgeCache.size > 600) this.badgeCache.clear();
    return item;
  }

  dispose(): void {
    if (this.ov) releaseMapOverlay(this.canvas);
    this.ov = null;
  }
}

function own(pol: number, player: number): boolean {
  return pol !== 0 && pol === player;
}

/** GDD §6h: the plate's queue medallion — the build in work (earliest start), its progress and the list. */
function plateQueue(list: QueuedBuild[], today: number): NonNullable<CityPlate["queue"]> {
  const q = list.slice().sort((a, b) => a.start - b.start || a.done - b.done);
  const cur = q[0];
  const span = Math.max(1, cur.done - cur.start);
  const p = Math.max(0, Math.min(1, (today - cur.start) / span));
  const lines = q.map((b, k) => {
    const left = Math.max(0, Math.ceil(b.done - today));
    return `${k === 0 ? "⚒ " : `${k + 1}. `}${b.label}: ${left > 0 ? `${left} ${left === 1 ? "dia" : "dias"}` : "pronta"}`;
  });
  return { glyph: cur.glyph, ship: cur.ship, p, more: q.length - 1, text: lines.join(" | ") };
}
