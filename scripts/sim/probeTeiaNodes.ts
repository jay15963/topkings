/**
 * M5 Teia probe (SIM-TEIA-NODES): who gets a Feira node in the web, how far-realm clusters absorb
 * realms, regional coverage (Iberia, Gaul, Italy, Anatolia, Egypt, Mesopotamia), edges per node, and
 * what teiaView returns for a spectator (viewer 0) vs the player (fog). Same bot game as probeRoutes.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeTeiaNodes.ts [--years 200] [--seed A7F3]
 */
export {};
const { Simulation } = await import("../../src/game/sim/Simulation");
const { fsDataSource } = await import("./fsSource");
const { kmBetween } = await import("../../src/game/sim/society/dmath");
const { emptySettlements } = await import("../../src/game/sim/society/index");
type TeiaView = import("../../src/game/sim/economy/types").TeiaView;

const args = process.argv.slice(2);
const argOf = (n: string, d: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const YEARS = Number(argOf("years", "200"));
const SEED = argOf("seed", "A7F3");

const sim = await Simulation.create({ seed: SEED, source: fsDataSource(), bot: true });
const cands = sim.staticInfo().followCandidates;
const social = cands.find((c) => cands.filter((d) => d !== c && kmBetween(c.lon, c.lat, d.lon, d.lat) <= 600).length >= 3);
const pick = social ?? cands[0];
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: pick?.polityId || 0 } });
sim.setFollow(pick?.polityId || 0);
type Econ = {
  snapshot(v: number, d: number): { teia: TeiaView | null } | null;
  realmView(p: number): { tier: number } | null;
};
const econ = sim.economy as unknown as Econ;
const player = () => (sim as unknown as { crown: { playerPolity: number } }).crown.playerPolity;

const endDay = YEARS * 365;
const t0 = performance.now();
while (sim.day < endDay) {
  sim.advance(Math.min(endDay, sim.day + 365 * 20), 1e9, () => performance.now());
  if (sim.halted) sim.clearHalt();
}
console.log(`ran ${YEARS} y in ${((performance.now() - t0) / 1000).toFixed(1)} s; day ${sim.day}; player ${player()}`);

// ---- polities + settlements
const pols = sim.society.polities();
const blk = emptySettlements(60000);
sim.society.writeSettlements(blk);
type Town = { id: number; lon: number; lat: number; stage: number; pop: number };
const towns = new Map<number, Town[]>();
for (let i = 0; i < blk.count; i++) {
  const p = blk.polityId[i];
  if (!towns.has(p)) towns.set(p, []);
  towns.get(p)!.push({ id: blk.id[i], lon: blk.lon[i], lat: blk.lat[i], stage: blk.stage[i], pop: blk.pop[i] });
}
const maxStage = (p: number) => Math.max(-1, ...(towns.get(p) ?? []).map((t) => t.stage));
const capStage = (p: number, cap: number) => (towns.get(p) ?? []).find((t) => t.id === cap)?.stage ?? -1;
const STAGES = ["band", "tribe", "chiefdom", "kingdom", "empire"] as const;
const live = pols.filter((p) => p.pop > 0);
console.log(`\n== polities alive: ${live.length}`);
for (const s of STAGES) {
  const L = live.filter((p) => p.stage === s);
  const settled = L.filter((p) => maxStage(p.id) >= 1).length;
  console.log(`  ${s.padEnd(9)} ${String(L.length).padStart(4)}  with an Aldeia+ ${String(settled).padStart(4)}  pop ${Math.round(L.reduce((a, p) => a + p.pop, 0))}`);
}
const capHist = [0, 0, 0, 0, 0, 0];
for (const p of live) capHist[capStage(p.id, p.capitalId) + 1]++;
console.log(`  capital stage histogram (none/acamp/aldeia/vila/cidade/grande): ${capHist.join(" / ")}`);

// ---- teia views
const spec = econ.snapshot(0, sim.day)?.teia ?? null;
const pl = player();
const plView = econ.snapshot(pl, sim.day)?.teia ?? null;
const T = spec ?? plView;
if (!T) throw new Error("no teia view");
console.log(`\n== teia nodes ${T.nodes.length}, edges ${T.edges.length}`);
const byKind: Record<string, number> = {};
for (const n of T.nodes) byKind[n.seat] = (byKind[n.seat] ?? 0) + 1;
console.log(`  by kind ${JSON.stringify(byKind)}`);
const deg = new Map<number, number>();
for (const e of T.edges) {
  deg.set(e.a, (deg.get(e.a) ?? 0) + 1);
  deg.set(e.b, (deg.get(e.b) ?? 0) + 1);
}
const polById = new Map(live.map((p) => [p.id, p]));
const nodeOf = new Map<number, number>();
for (const n of T.nodes) for (const m of n.memberPolities) if (!nodeOf.has(m) || n.seat === "capital") nodeOf.set(m, n.id);
const regiao = T.nodes.filter((n) => n.seat === "regiao").sort((a, b) => b.memberPolities.length - a.memberPolities.length);
const memSizes = regiao.map((n) => n.memberPolities.length);
console.log(`  regiao members: max ${memSizes[0] ?? 0}, mean ${(memSizes.reduce((a, b) => a + b, 0) / Math.max(1, memSizes.length)).toFixed(1)}, total ${memSizes.reduce((a, b) => a + b, 0)}`);
const memStages = (n: TeiaView["nodes"][number]) => {
  const c: Record<string, number> = {};
  for (const m of n.memberPolities) {
    const s = polById.get(m)?.stage ?? "dead";
    c[s] = (c[s] ?? 0) + 1;
  }
  return JSON.stringify(c);
};
for (const n of regiao.slice(0, 12))
  console.log(`   ${n.name.padEnd(28)} (${n.lon.toFixed(1)},${n.lat.toFixed(1)}) members ${n.memberPolities.length} ${memStages(n)} edges ${deg.get(n.id) ?? 0} hubTier ${n.hubTier}`);
for (const n of T.nodes.filter((x) => x.seat !== "regiao"))
  console.log(`   [${n.seat}] ${n.name.padEnd(24)} owner ${n.polityId} (${n.lon.toFixed(1)},${n.lat.toFixed(1)}) edges ${deg.get(n.id) ?? 0}`);
const degHist: number[] = [];
for (const n of T.nodes) {
  const d = deg.get(n.id) ?? 0;
  degHist[d] = (degHist[d] ?? 0) + 1;
}
console.log(`  degree histogram: ${degHist.map((v, i) => `${i}:${v ?? 0}`).join(" ")}`);
const unattached = live.filter((p) => !nodeOf.has(p.id));
const ua: Record<string, number> = {};
for (const p of unattached) ua[p.stage] = (ua[p.stage] ?? 0) + 1;
console.log(`  polities in NO node: ${unattached.length} ${JSON.stringify(ua)}`);
const settledNoNode = live.filter((p) => p.stage !== "band" && maxStage(p.id) >= 1);
console.log(`  settled (tribe+ with Aldeia+): ${settledNoNode.length}; capital Vila+: ${live.filter((p) => p.stage !== "band" && capStage(p.id, p.capitalId) >= 2).length}; pop>=5000: ${live.filter((p) => p.stage !== "band" && p.pop >= 5000).length}`);

// ---- regions
const REG: [string, number, number, number, number][] = [
  ["Ibéria", -10, 3, 36, 44],
  ["Gália", -5, 8, 43, 51],
  ["Itália", 7, 19, 37, 47],
  ["Anatólia", 26, 45, 36, 42],
  ["Egito", 25, 35, 22, 32],
  ["Mesopotâmia", 38, 50, 29, 38],
];
const known = new Set<number>(sim.knowledge.known(pl));
const plVis = (n: TeiaView["nodes"][number]) => n.polityId === pl || known.has(n.polityId) || n.memberPolities.some((m) => known.has(m));
for (const [name, lo0, lo1, la0, la1] of REG) {
  const inR = live.filter((p) => p.capitalLon >= lo0 && p.capitalLon <= lo1 && p.capitalLat >= la0 && p.capitalLat <= la1);
  const nodesIn = T.nodes.filter((n) => n.lon >= lo0 && n.lon <= lo1 && n.lat >= la0 && n.lat <= la1);
  console.log(`\n== ${name}: ${inR.length} polities, Feira nodes seated inside: ${nodesIn.length} (${nodesIn.map((n) => `${n.name}/${n.seat}/edges ${deg.get(n.id) ?? 0}`).join(", ")})`);
  for (const p of inR.sort((a, b) => b.pop - a.pop).slice(0, 14)) {
    const f = nodeOf.get(p.id);
    const n = f ? T.nodes.find((x) => x.id === f)! : null;
    const why = n
      ? `${n.name}/${n.seat} seat (${n.lon.toFixed(1)},${n.lat.toFixed(1)}) ${kmBetween(p.capitalLon, p.capitalLat, n.lon, n.lat).toFixed(0)} km away${n.polityId === p.id ? " [HUB]" : ""}`
      : p.stage === "band"
        ? "none: band with no non-band hub within 850 km"
        : "none: ?";
    const ts = towns.get(p.id) ?? [];
    console.log(`   ${p.shortName.padEnd(14)} ${p.stage.padEnd(8)} pop ${String(Math.round(p.pop)).padStart(6)} towns ${ts.length} maxStage ${maxStage(p.id)} capStage ${capStage(p.id, p.capitalId)} tier ${econ.realmView(p.id)?.tier ?? "-"} known-by-player ${known.has(p.id) ? "Y" : "n"} -> ${why}${n ? ` · player sees ${plVis(n) ? "Y" : "n"}` : ""}`);
  }
}

// ---- fog
const visCount = (v: TeiaView | null) => (v ? v.nodes.filter(plVis).length : -1);
console.log(`\n== fog: spectator view nodes ${spec?.nodes.length ?? "null"} edges ${spec?.edges.length ?? "null"}; player view nodes ${plView?.nodes.length ?? "null"} (same data, ownIds ${plView?.ownIds.length ?? "-"}); render-visible for player ${visCount(plView ?? spec)}; player knows ${known.size} polities`);
const pc = polById.get(pl);
if (pc) console.log(`  player capital (${pc.capitalLon.toFixed(1)},${pc.capitalLat.toFixed(1)}) ${pc.shortName} ${pc.stage}`);

// ---- proposal estimates: own Feira per settled people (tribe+ with an Aldeia), variants
const variants: [string, (p: (typeof live)[number]) => boolean][] = [
  ["tribe+ & Aldeia+", (p) => p.stage !== "band" && maxStage(p.id) >= 1],
  ["tribe+ & capital Aldeia+", (p) => p.stage !== "band" && capStage(p.id, p.capitalId) >= 1],
  ["tribe+ & capital Vila+", (p) => p.stage !== "band" && capStage(p.id, p.capitalId) >= 2],
  ["chiefdom+", (p) => p.stage !== "band" && p.stage !== "tribe"],
  ["tribe+ & pop>=3000", (p) => p.stage !== "band" && p.pop >= 3000],
];
console.log(`\n== proposal estimates (nodes = qualifying capitals + current sede; edges <= 6/node):`);
for (const [nm, ok] of variants) {
  const q = live.filter(ok);
  const ib = q.filter((p) => p.capitalLon >= -10 && p.capitalLon <= 3 && p.capitalLat >= 36 && p.capitalLat <= 44).length;
  // Mean number of other qualifying capitals within 900 km (local Dijkstra reach proxy).
  let nb = 0;
  for (const a of q) for (const b of q) if (a !== b && kmBetween(a.capitalLon, a.capitalLat, b.capitalLon, b.capitalLat) <= 900) nb++;
  console.log(`  ${nm.padEnd(26)} capitals ${String(q.length).padStart(4)}  Iberia ${ib}  mean neighbours<=900km ${(nb / Math.max(1, q.length)).toFixed(1)}`);
}

// ---- Iberia detail: the Nikuna cluster's edges, and which nodes the player's renderer would draw
{
  const ib = T.nodes.filter((n) => n.lon >= -10 && n.lon <= 3 && n.lat >= 36 && n.lat <= 44);
  for (const n of ib) {
    const es = T.edges.filter((e) => e.a === n.id || e.b === n.id);
    console.log(`\n== ${n.name} edges: ${es.map((e) => { const o = T.nodes.find((x) => x.id === (e.a === n.id ? e.b : e.a))!; return `${o.name}(${e.mode} ${e.km.toFixed(0)} km vol ${e.volume.toFixed(1)} vis ${plVis(o) ? "Y" : "n"})`; }).join(", ")}; volume ${n.volume.toFixed(1)} throughput ${n.throughput.toFixed(1)}`);
  }
}

// ---- cost estimate of the proposal: real edge builder + Dijkstra on the qualifying capitals
{
  const W = await import("../../src/game/sim/economy/web");
  const grid = sim.grid;
  const landLab = W.labelLandmasses(grid);
  const riverLab = W.labelRivers(grid);
  const nb = new Int32Array(8);
  for (const [nm, ok] of variants) {
    const q = live.filter(ok);
    const sites = q.map((p) => {
      const cell = W.gridCellAt(grid, p.capitalLon, p.capitalLat);
      return {
        lon: p.capitalLon,
        lat: p.capitalLat,
        owner: p.id,
        land: W.labelNear(grid, landLab, cell, nb),
        river: W.labelNear(grid, riverLab, cell, nb),
        port: !!grid.coastKm && grid.coastKm[cell] <= W.PORT_COAST_KM,
        vela: false,
        kind: 0,
      };
    });
    let t = performance.now();
    const E = W.buildEdges(sites, (i, j) => kmBetween(sites[i].lon, sites[i].lat, sites[j].lon, sites[j].lat));
    const tEdges = performance.now() - t;
    const n = sites.length;
    const m = E.a.length;
    const adjStart = new Int32Array(n + 2);
    for (let k = 0; k < m; k++) {
      adjStart[E.a[k] + 2]++;
      adjStart[E.b[k] + 2]++;
    }
    for (let v = 1; v <= n + 1; v++) adjStart[v] += adjStart[v - 1];
    const fill = adjStart.slice();
    const adjEdge = new Int32Array(2 * m);
    for (let k = 0; k < m; k++) {
      adjEdge[fill[E.a[k] + 1]++] = k;
      adjEdge[fill[E.b[k] + 1]++] = k;
    }
    const g = {
      n,
      eA: Int32Array.from(E.a, (x) => x + 1),
      eB: Int32Array.from(E.b, (x) => x + 1),
      eEkm: Float32Array.from(E.ekm),
      eOpen: new Uint8Array(m).fill(1),
      eCap: new Float32Array(m).fill(50),
      eUsed: new Float32Array(m),
      adjStart,
      adjEdge,
      owner: Int32Array.from([0, ...q.map((p) => p.id)]),
    };
    const ps = new W.PathSearch();
    ps.ensure(n, m);
    const ekm = new Float32Array(n + 1), prev = new Int32Array(n + 1), hops = new Uint8Array(n + 1), dest = new Int32Array(16);
    let reached = 0;
    t = performance.now();
    for (let rep = 0; rep < 5; rep++) for (let S = 1; S <= n; S++) { ps.run(g, S, ekm, prev, hops, dest, false, null); if (rep === 0) for (let v = 1; v <= n; v++) if (ekm[v] >= 0) reached++; }
    const tAll = (performance.now() - t) / 5;
    const iso = Array.from({ length: n }, (_, i) => adjStart[i + 2] - adjStart[i + 1]).filter((d) => d === 0).length;
    const ibIdx = q.map((p, i) => [p, i] as const).filter(([p]) => p.capitalLon >= -10 && p.capitalLon <= 3 && p.capitalLat >= 36 && p.capitalLat <= 44);
    const ibDeg = ibIdx.map(([, i]) => adjStart[i + 2] - adjStart[i + 1]);
    console.log(`  cost ${nm.padEnd(26)} nodes ${n} edges ${m} isolated ${iso} · buildEdges ${tEdges.toFixed(1)} ms · all-origins Dijkstra ${tAll.toFixed(2)} ms (${(tAll / n * 1000).toFixed(1)} µs/row, mean reach ${(reached / n).toFixed(0)}) · row cache ${((n * (n + 1) * 9) / 1024).toFixed(0)} KiB · Iberia degrees [${ibDeg.join(",")}]`);
  }
}
