/**
 * Basic materials probe (madeira / pedra / argila / ferramentas): can towns build their first
 * extraction, and why not? Read-only for game code: construction.ts is instrumented at load time by
 * scripts/sim/probeBasicsHooks.mjs (startBuild wrapper + core/ctx capture), nothing on disk changes.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeBasics.ts [--years 300] [--seed A7F3] [--near LON,LAT]
 *   (--near: the bot plays the follow candidate nearest to LON,LAT, e.g. --near 31.2,27 for the Nile;
 *   default = the same people as `npm run sim -- --crown bot`)
 *
 * Prints: (1) area potentials / extraction coverage / stocks for every stage >= 1 town (world and
 * boxes: Nilo, Mesopotamia, Europa florestal), split by full-detail (econ-core) vs aggregated realms;
 * (2) construction attempts by result, crown player / crown AI / organic; (3) "could start one now"
 * dry check for Lenhadores / Pedreira / Barreiro; (4) every building's level-1 goods cost vs the
 * starting stock of a fresh Aldeia.
 */
import { register } from "node:module";
register("./probeBasicsHooks.mjs", import.meta.url);

const { Simulation } = await import("../../src/game/sim/Simulation");
const { fsDataSource } = await import("./fsSource");
const { BUILDINGS, GOODS, costAt, START_MADEIRA, START_PEDRA, START_FERRAMENTAS } = await import("../../src/game/sim/economy/catalog");
const { areaPotentials } = await import("../../src/game/sim/economy/deposits");
const { kmBetween } = await import("../../src/game/sim/society/dmath");
const { GOOD, GOOD_COUNT, MAX_LOTS, LOTS_BY_STAGE } = await import("../../src/game/sim/economy/types");
const { SCR_PRICE } = await import("../../src/game/sim/economy/production");

const args = process.argv.slice(2);
const argOf = (n: string, d: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const YEARS = Number(argOf("years", "300"));
const SEED = argOf("seed", "A7F3");
const G = GOOD_COUNT;
const L = MAX_LOTS;
const A = { campos: 0, pasto: 1, pomar: 2, pesca: 3, mata: 4, rocha: 5, barro: 6 };
const bIdx = (k: string) => BUILDINGS.findIndex((d) => d.key === k);
const B_LEN = bIdx("lenhadores"), B_PED = bIdx("pedreira"), B_BAR = bIdx("barreiro"), B_FAZ = bIdx("fazenda");
const EXTRACT = new Set(BUILDINGS.map((d, i) => (d.kind === "extracao" ? i : -1)).filter((i) => i >= 0));

// ---------------------------------------------------------------------------------------------
// Boot (same default people as `npm run sim -- --crown bot`)
// ---------------------------------------------------------------------------------------------
const t0 = performance.now();
const sim = await Simulation.create({ seed: SEED, source: fsDataSource(), bot: true });
const cands = sim.staticInfo().followCandidates;
const social = cands.find((c) => cands.filter((d) => d !== c && kmBetween(c.lon, c.lat, d.lon, d.lat) <= 600).length >= 3);
const near = argOf("near", "");
const nearPick = near
  ? (() => {
      const [lo, la] = near.split(",").map(Number);
      return [...cands].sort((a, b) => kmBetween(a.lon, a.lat, lo, la) - kmBetween(b.lon, b.lat, lo, la))[0];
    })()
  : null;
const pick = nearPick ?? social ?? cands[0];
const dyn = pick?.polityId || 0;
const fr = sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: dyn } });
sim.setFollow(dyn);
const player = () => (sim as unknown as { crown: { playerPolity: number } }).crown.playerPolity;
console.log(`probeBasics seed ${SEED} years ${YEARS}: bot dynasty ${dyn} (${pick?.name}) at ${pick?.lon.toFixed(1)},${pick?.lat.toFixed(1)} -> ${fr.ok ? "ok" : fr.reason}; world ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// ---------------------------------------------------------------------------------------------
// Instrumentation
// ---------------------------------------------------------------------------------------------
type Who = "playerCrown" | "aiCrown" | "playerOrganic" | "aiOrganic";
const attempts: Record<Who, Map<string, number>> = { playerCrown: new Map(), aiCrown: new Map(), playerOrganic: new Map(), aiOrganic: new Map() };
/** Per basic building: who → reason → n. */
const basicAttempts = new Map<string, Map<string, number>>();
const inc = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const basicKey = (b: number) => (b >= 0 && b < BUILDINGS.length ? BUILDINGS[b].key : "");
/** Settlement ids that ever had a lot of building b (started or standing). */
const everHad = new Map<number, Set<number>>();
const markHad = (sid: number, b: number) => {
  let s = everHad.get(sid);
  if (!s) everHad.set(sid, (s = new Set()));
  s.add(b);
};
const ownerOfTown = new Map<number, number>();

const g = globalThis as unknown as Record<string, unknown>;
g.__probeStartBuild = (st: { lotBuilding: Int8Array }, slot: number, s: { id: number; polity: number }, lot: number, b: number, owner: number, r: string | null) => {
  // Crown attempts are counted at applyOrder (it also sees rejections before startBuild).
  if (owner === 0) return;
  const who: Who = s.polity === player() ? "playerOrganic" : "aiOrganic";
  const res = r ?? "ok";
  inc(attempts[who], res);
  const k = basicKey(b);
  if (k) {
    let m = basicAttempts.get(k);
    if (!m) basicAttempts.set(k, (m = new Map()));
    inc(m, `${who}:${res}`);
  }
  if (r === null) markHad(s.id, b);
  void st, slot, lot;
};
const econ = sim.economy as unknown as {
  applyOrder: (o: { kind: string; polityId: number; buildingKey?: string }, day: number, src: string) => string | null;
  realmView: (p: number) => { tier: number; prod: Float32Array; stock: Float32Array; pop: number } | null;
};
const origApply = econ.applyOrder.bind(econ);
econ.applyOrder = (o, day, src) => {
  const r = origApply(o, day, src);
  if (o.kind === "buildInLot") {
    const who: Who = o.polityId === player() ? "playerCrown" : "aiCrown";
    inc(attempts[who], r ?? "ok");
    const b = bIdx(o.buildingKey ?? "");
    const k = basicKey(b);
    if (k) {
      let m = basicAttempts.get(k);
      if (!m) basicAttempts.set(k, (m = new Map()));
      inc(m, `${who}:${r ?? "ok"}`);
    }
  }
  return r;
};

type Core = {
  count: number;
  slotId: Int32Array;
  slotOf: Int32Array;
  stock: Float32Array;
  produced: Float32Array;
  consumed: Float32Array;
  lotStaff: Float32Array;
  lotEff: Float32Array;
  lotProfit: Float32Array;
  lotOwner: Uint8Array;
  area: Uint8Array;
  lotBuilding: Int8Array;
  lotLevel: Uint8Array;
  lotBuild: Float32Array;
};
type SView = { id: number; cell: number; lon: number; lat: number; pop: number; polity: number; stage: number };
type Ctx = {
  deps: {
    grid: Parameters<typeof areaPotentials>[0];
    forEachSettlement(fn: (s: SView) => void): void;
    saharaGreen(): number;
    treasury(p: number): number;
    cellOwner?: (c: number) => number;
  };
};
const core = () => g.__probeCore as Core | undefined;
const ctx = () => g.__probeCtx as Ctx | undefined;

/** Yearly scan: every slot's lots → everHad. */
function scanLots(): void {
  const c = core();
  if (!c) return;
  for (let slot = 0; slot < c.count; slot++) {
    const sid = c.slotId[slot];
    if (sid < 0) continue;
    for (let l = 0; l < L; l++) {
      const b = c.lotBuilding[slot * L + l];
      if (b >= 0) markHad(sid, b);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------
const endDay = YEARS * 365;
const tRun = performance.now();
while (sim.day < endDay) {
  const to = Math.min(endDay, sim.day + 365);
  while (sim.day < to) {
    sim.advance(to, 1e9, () => performance.now());
    if (sim.halted) sim.clearHalt();
  }
  scanLots();
  ctx()?.deps.forEachSettlement((s) => ownerOfTown.set(s.id, s.polity));
}
console.log(`ran ${YEARS} y in ${((performance.now() - tRun) / 1000).toFixed(1)} s (day ${sim.day}); player polity ${player()}`);

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------
const c = core()!;
const cx = ctx()!;
const grid = cx.deps.grid;
const green = cx.deps.saharaGreen();
const areaBuf = new Uint8Array(7);
type Row = { s: SView; area: number[]; tier: number; isPlayer: boolean; slot: number; mad: number; ped: number; fer: number; freeLot: boolean; treasury: number };
const rows: Row[] = [];
cx.deps.forEachSettlement((s) => {
  if (s.stage < 1) return;
  areaPotentials(grid, s.cell, s.stage, green, areaBuf, 0);
  const rv = econ.realmView(s.polity);
  const slot = s.id < c.slotOf.length ? c.slotOf[s.id] : -1;
  const go = slot * G;
  let freeLot = false;
  if (slot >= 0) for (let l = 0; l < LOTS_BY_STAGE[Math.min(4, s.stage)]; l++) if (c.lotBuilding[slot * L + l] < 0) freeLot = true;
  rows.push({
    s,
    area: Array.from(areaBuf),
    tier: rv ? rv.tier : -1,
    isPlayer: s.polity === player(),
    slot,
    mad: slot >= 0 ? c.stock[go + GOOD.madeira] : NaN,
    ped: slot >= 0 ? c.stock[go + GOOD.pedra] : NaN,
    fer: slot >= 0 ? c.stock[go + GOOD.ferramentas] : NaN,
    freeLot,
    treasury: cx.deps.treasury(s.polity),
  });
});

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(0)}%` : "-");
const median = (xs: number[]) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? v[(v.length / 2) | 0] : NaN;
};
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-");
const had = (r: Row, b: number) => everHad.get(r.s.id)?.has(b) ?? false;
const hadAnyExtra = (r: Row) => [...(everHad.get(r.s.id) ?? [])].some((b) => EXTRACT.has(b) && b !== B_FAZ);

const levelCost = (b: number) => { const c = costAt(BUILDINGS[b], 1); return c.goods.reduce((v, x) => v + x.qty * SCR_PRICE[x.good], c.riqueza); };
/** Dry check of a crown order (startBuild order, own stock only — the core's market.take is the town's own stock). */
function dry(r: Row, b: number): string {
  if (r.slot < 0) return "noSlot";
  if (r.tier !== 1 && !r.isPlayer) return "aggregated";
  if (!r.freeLot) return "noLot";
  const def = BUILDINGS[b];
  const ak = def.source && def.source.type === "area" ? A[def.source.potential as keyof typeof A] : -1;
  if (ak >= 0 && c.area[r.slot * 7 + ak] === 0) return "noDeposit(area0)";
  if (r.treasury < levelCost(b)) return "noWealth";
  const go = r.slot * G;
  for (const x of costAt(def, 1).goods) if (c.stock[go + x.good] < x.qty - 1e-6) return `noGoods(${GOODS[x.good].key})`;
  return "ok";
}

function block(label: string, sel: Row[]): void {
  const n = sel.length;
  const z = (k: number) => sel.filter((r) => r.area[k] === 0).length;
  const mean = (k: number) => (n ? sel.reduce((v, r) => v + r.area[k], 0) / n / 255 : 0);
  const full = sel.filter((r) => r.tier === 1 || r.isPlayer);
  const fn = full.length;
  console.log(
    `  ${label.padEnd(22)} towns ${String(n).padStart(4)} (full ${String(fn).padStart(3)}, player ${sel.filter((r) => r.isPlayer).length})` +
      ` | zero: Mata ${pct(z(A.mata), n).padStart(4)} Rocha ${pct(z(A.rocha), n).padStart(4)} Barro ${pct(z(A.barro), n).padStart(4)} Campos ${pct(z(A.campos), n).padStart(4)}` +
      ` | mean: Mata ${mean(A.mata).toFixed(2)} Rocha ${mean(A.rocha).toFixed(2)} Barro ${mean(A.barro).toFixed(2)}`,
  );
  if (!fn) return;
  console.log(
    `  ${"".padEnd(22)} full-detail towns ever built: Lenhadores ${pct(full.filter((r) => had(r, B_LEN)).length, fn).padStart(4)} Pedreira ${pct(full.filter((r) => had(r, B_PED)).length, fn).padStart(4)}` +
      ` Barreiro ${pct(full.filter((r) => had(r, B_BAR)).length, fn).padStart(4)} any extraction (not the free Fazenda) ${pct(full.filter(hadAnyExtra).length, fn).padStart(4)}` +
      ` | median stock madeira ${f1(median(full.map((r) => r.mad)))} pedra ${f1(median(full.map((r) => r.ped)))} ferramentas ${f1(median(full.map((r) => r.fer)))}`,
  );
  for (const [b, nm] of [[B_LEN, "Lenhadores"], [B_PED, "Pedreira"], [B_BAR, "Barreiro"]] as const) {
    const m = new Map<string, number>();
    for (const r of full) if (!had(r, b)) inc(m, dry(r, b));
    const s = [...m].sort((a, b2) => b2[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
    console.log(`  ${"".padEnd(22)}   dry "build ${nm} now" for towns without one: ${s || "(all have one)"}`);
  }
}

const inBox = (r: Row, lo0: number, lo1: number, la0: number, la1: number) => r.s.lon >= lo0 && r.s.lon <= lo1 && r.s.lat >= la0 && r.s.lat <= la1;
console.log(`\n(1)+(3) towns stage >= 1 at year ${YEARS} (area potentials recomputed from the grid; 'full' = player or tier-1 realm running econ-core lots)`);
block("World", rows);
block("World, player realm", rows.filter((r) => r.isPlayer));
block("World, AI tier-1", rows.filter((r) => !r.isPlayer && r.tier === 1));
block("Nilo 29-34E 22-32N", rows.filter((r) => inBox(r, 29, 34, 22, 32)));
block("Mesopot. 43-48E 30-37N", rows.filter((r) => inBox(r, 43, 48, 30, 37)));
block("Europa 5-25E 45-55N", rows.filter((r) => inBox(r, 5, 25, 45, 55)));

// Nile detail: what the grid says around each town (terrain counts in its lands).
const nile = rows.filter((r) => inBox(r, 29, 34, 22, 32));
if (nile.length) {
  console.log(`  Nilo towns (name stage pop | campos pasto pomar pesca mata rocha barro /255 | tier):`);
  for (const r of nile.slice(0, 12)) console.log(`    ${String(r.s.id).padStart(5)} st${r.s.stage} pop ${String(Math.round(r.s.pop)).padStart(6)} | ${r.area.map((v) => String(v).padStart(3)).join(" ")} | tier ${r.tier}${r.isPlayer ? " PLAYER" : ""}`);
}

console.log(`\n(2) construction attempts over ${YEARS} y by result (crown = buildInLot order; organic = artesaos/letrados investSlot)`);
for (const who of Object.keys(attempts) as Who[]) {
  const m = attempts[who];
  const tot = [...m.values()].reduce((a, b) => a + b, 0);
  console.log(`  ${who.padEnd(14)} ${String(tot).padStart(6)}: ${[...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ") || "(none)"}`);
}
for (const [k, m] of basicAttempts) console.log(`  ${k.padEnd(14)} ${[...m].sort((a, b) => b[1] - a[1]).map(([kk, v]) => `${kk} ${v}`).join(", ")}`);

// Realm-level wood/stone output (econ-core + aggregated baseline).
{
  const pols = new Set(rows.map((r) => r.s.polity));
  const agg = (t: (p: number) => boolean) => {
    let mad = 0, ped = 0, pop = 0, n = 0;
    for (const p of pols) {
      if (!t(p)) continue;
      const rv = econ.realmView(p);
      if (!rv) continue;
      mad += rv.prod[GOOD.madeira];
      ped += rv.prod[GOOD.pedra];
      pop += rv.pop;
      n++;
    }
    return `${n} realms, pop ${(pop / 1000).toFixed(0)}k, madeira ${mad.toFixed(1)}/mo (${pop ? ((mad / pop) * 1000).toFixed(2) : "-"} per 1k), pedra ${ped.toFixed(1)}/mo (${pop ? ((ped / pop) * 1000).toFixed(2) : "-"} per 1k)`;
  };
  console.log(`  realm output: player ${agg((p) => p === player())}`);
  console.log(`  realm output: AI tier-1 ${agg((p) => p !== player() && econ.realmView(p)?.tier === 1)}`);
  console.log(`  realm output: AI tier-0 (aggregated) ${agg((p) => p !== player() && econ.realmView(p)?.tier === 0)}`);
}

console.log(`\n(4) level-1 goods cost vs a fresh Aldeia's stock (madeira ${START_MADEIRA}, pedra ${START_PEDRA}, ferramentas ${START_FERRAMENTAS})`);
const START = new Float64Array(G);
START[GOOD.madeira] = START_MADEIRA;
START[GOOD.pedra] = START_PEDRA;
START[GOOD.ferramentas] = START_FERRAMENTAS;
for (let b = 0; b < BUILDINGS.length; b++) {
  const d = BUILDINGS[b];
  const c1 = costAt(d, 1);
  const cost = (c1.goods.map((x) => `${x.qty} ${GOODS[x.good].key}`).join(" + ") || "-") + (c1.riqueza ? ` +${c1.riqueza}R` : "");
  void d.cost.goods.map((x) => `${x.qty} ${GOODS[x.good].key}`).join(" + ");
  const short = c1.goods.filter((x) => START[x.good] < x.qty).map((x) => `${GOODS[x.good].key} -${x.qty - START[x.good]}`);
  const src = d.source ? (d.source.type === "area" ? `area:${d.source.potential}` : "deposit") : "-";
  console.log(`  ${d.key.padEnd(12)} ${d.kind.padEnd(11)} st${d.minStage} ${src.padEnd(13)} ${cost.padEnd(38)} obra ${String(c1.obra).padStart(3)} | ${short.length ? `NO (${short.join(", ")})` : "yes"}`);
}
console.log(`\ntotal ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// Full-detail towns: lots and basic stock (diagnostic).
console.log(`\n(5) full-detail towns: lots (key Ln) and stock madeira/pedra/ferramentas, last-month produced/consumed ferramentas and pedra`);
for (const r of rows) {
  if (r.slot < 0 || !(r.tier === 1 || r.isPlayer)) continue;
  const lots: string[] = [];
  for (let l = 0; l < LOTS_BY_STAGE[Math.min(4, r.s.stage)]; l++) {
    const b = c.lotBuilding[r.slot * L + l];
    const li = r.slot * L + l;
    lots.push(b < 0 ? "-" : `${BUILDINGS[b].key}${c.lotLevel[li]}${c.lotBuild[li] > 0 ? "*" : ""}${BUILDINGS[b].key === "ferraria" ? `(s${c.lotStaff[li].toFixed(2)} e${c.lotEff[li].toFixed(2)} p${c.lotProfit[li].toFixed(0)} o${c.lotOwner[li]})` : ""}`);
  }
  const go = r.slot * G;
  console.log(`  ${String(r.s.id).padStart(5)} st${r.s.stage} pop ${Math.round(r.s.pop)} ${r.isPlayer ? "PLAYER" : "tier1"} | ${lots.join(" ")} | m ${f1(r.mad)} p ${f1(r.ped)} f ${f1(r.fer)} | ferr last month +${f1(c.produced[go + GOOD.ferramentas])} -${f1(c.consumed[go + GOOD.ferramentas])} pedra +${f1(c.produced[go + GOOD.pedra])} -${f1(c.consumed[go + GOOD.pedra])} | area ${r.area.join(" ")}`);
}
