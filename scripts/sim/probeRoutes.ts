/**
 * M5 Teia probe (SIM-ROUTES): Rotas da Coroa, treaties between Feiras, national-stock builds and the AI
 * build orders, on the same bot game as `npm run sim -- --crown bot`.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeRoutes.ts [--years 120] [--seed A7F3]
 *
 * Prints, per printed year: player Feiras, Rotas da Coroa (all realms), AI build refusals by reason,
 * fretes booked; at the end it tries a Rota da Coroa and a national-stock build for the player.
 */
export {};
const { Simulation } = await import("../../src/game/sim/Simulation");
const { fsDataSource } = await import("./fsSource");
const { kmBetween } = await import("../../src/game/sim/society/dmath");
const { GOOD_NAME } = await import("../../src/game/sim/economy/index");
const { BUILDINGS } = await import("../../src/game/sim/economy/catalog");

const args = process.argv.slice(2);
const argOf = (n: string, d: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const YEARS = Number(argOf("years", "120"));
const SEED = argOf("seed", "A7F3");

const sim = await Simulation.create({ seed: SEED, source: fsDataSource(), bot: true });
const cands = sim.staticInfo().followCandidates;
const social = cands.find((c) => cands.filter((d) => d !== c && kmBetween(c.lon, c.lat, d.lon, d.lat) <= 600).length >= 3);
const pick = social ?? cands[0];
const dyn = pick?.polityId || 0;
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: dyn } });
sim.setFollow(dyn);
type Econ = {
  stats: { aiBuildRefused: number; aiRefusedBy?: Record<string, number> };
  crownRouteCount(p?: number): number;
  snapshot(v: number, d: number): import("../../src/game/sim/economy/types").EconSnapshot | null;
  applyOrder(o: unknown, day: number, src: "player" | "ai"): string | null;
  realmView(p: number): { tier: number; budget: { expense: { fretes?: number } } } | null;
  feirasOf(p: number): number[];
  marketStats(): Record<string, number>;
};
const econ = (sim as unknown as { economy: Econ }).economy;
const player = () => (sim as unknown as { crown: { playerPolity: number } }).crown.playerPolity;

const endDay = YEARS * 365;
while (sim.day < endDay) {
  const to = Math.min(endDay, sim.day + 365 * 20);
  while (sim.day < to) {
    sim.advance(to, 1e9, () => performance.now());
    if (sim.halted) sim.clearHalt();
  }
  const p = player();
  const own = econ.feirasOf(p);
  console.log(`year ${Math.round(sim.day / 365)}: player ${p} feiras ${own.length} · rotas da Coroa ${econ.crownRouteCount()} · IA recusas ${econ.stats.aiBuildRefused} ${JSON.stringify(econ.stats.aiRefusedBy ?? {})}`);
}
// The realm with the most own Feiras (the player when it has ≥ 2) tests the orders.
const st = (econ as unknown as { state(): { n: number; sid: Int32Array; pol: Int32Array } }).state();
let p = player();
let most = econ.feirasOf(p).length;
for (let i = 0; i < st.n; i++) {
  const q = st.pol[i];
  if (st.sid[i] < 0 || q <= 0 || most >= 2) continue;
  const k = econ.feirasOf(q).length;
  if (k > most) {
    most = k;
    p = q;
  }
}
console.log(`test realm ${p} (${p === player() ? "player" : "AI"}) with ${most} own Feiras`);
const snap = econ.snapshot(p, sim.day)!;
console.log(`player feiras: ${snap.feiras.filter((f) => f.polityId === p).map((f) => `${f.name}(${f.seat ?? "?"})`).join(", ")}`);
console.log(`cities: ${(snap.cities ?? []).map((c) => `${c.name}→${c.feiraName}`).join(", ")}`);
for (const t of snap.treaties) console.log(`treaty ${t.id} ${t.state} ${GOOD_NAME[t.terms.good]} ${t.exportFeiraName} → ${t.importFeiraName} km ${t.freightKm?.toFixed(0)} frete/mês ${t.freightPerMonth?.toFixed(2)} último ${t.freightLast?.toFixed(2)}`);
// National-stock build: a town of one Feira, its Feira emptied of the building's goods, another Feira
// of the realm holding plenty (probe-only stock edits): off → noGoods, on → ok with freight.
{
  const full = (econ as unknown as { state(): { n: number; sid: Int32Array; pol: Int32Array; stock: Float32Array; lotBuilding: Int8Array } }).state();
  const ex = econ as unknown as { canStartBuild(slot: number, key: string): boolean; sourcing(p: number, sid: number): { target: { feira: number }; towns: { sid: number; feira: number }[] } | null };
  const cities = snap.cities ?? [];
  const feiraOf = new Map(cities.map((c) => [c.settlementId, c.feiraNode ?? 0]));
  const feirasUsed = [...new Set(feiraOf.values())];
  let done = false;
  for (const c of cities) {
    if (done || feirasUsed.length < 2) break;
    const slot = full.sid.indexOf(c.settlementId);
    const free = c.lots.find((l) => l.building < 0);
    if (slot < 0 || !free) continue;
    for (const b of BUILDINGS) {
      if (b.cost.goods.length === 0 || !ex.canStartBuild(slot, b.key)) continue;
      const lvl1 = (await import("../../src/game/sim/economy/catalog")).costAt(b, 1).goods;
      if (lvl1.length === 0) continue;
      const myF = feiraOf.get(c.settlementId);
      for (let k = 0; k < full.n; k++) {
        if (full.sid[k] < 0 || full.pol[k] !== p) continue;
        const sameF = feiraOf.get(full.sid[k]) === myF;
        for (const ln of lvl1) full.stock[k * 30 + ln.good] = sameF ? 0 : 500;
      }
      const t0 = econ.snapshot(p, sim.day)?.treasury ?? 0;
      const off = econ.applyOrder({ kind: "buildInLot", polityId: p, settlementId: c.settlementId, lot: free.lot, buildingKey: b.key, national: false }, sim.day, "player");
      const on = econ.applyOrder({ kind: "buildInLot", polityId: p, settlementId: c.settlementId, lot: free.lot, buildingKey: b.key, national: true }, sim.day, "player");
      console.log(`build ${b.key} L1 (${lvl1.map((l) => `${l.qty} ${GOOD_NAME[l.good]}`).join(", ")}) in ${c.name} (${c.feiraName}): national off → ${off ?? "ok"} · on → ${on ?? "ok"} · Tesouro ${t0.toFixed(1)} → ${(econ.snapshot(p, sim.day)?.treasury ?? 0).toFixed(1)}`);
      done = true;
      break;
    }
  }
  if (!done) console.log("no national-stock build test (one Feira or no fitting building)");
}
// Try a Rota da Coroa between the player's first two Feiras.
const own = snap.feiras.filter((f) => f.polityId === p && (f.seat === "capital" || f.seat === "sede"));
if (own.length >= 2) {
  let goodId = 5; // madeira, or the good the origin has most of
  let best = -1;
  for (let k = 0; k < 30; k++) {
    const v = own[0].stock?.[k] ?? 0;
    if (v > best) {
      best = v;
      goodId = k;
    }
  }
  const res = econ.applyOrder({ kind: "createCrownRoute", polityId: p, good: goodId, qty: 2, fromFeira: own[0].hubSettlementId, toFeira: own[1].hubSettlementId }, sim.day, "player");
  console.log(`createCrownRoute ${own[0].name} → ${own[1].name}: ${res ?? "ok"}`);
  const until = sim.day + 70;
  while (sim.day < until) sim.advance(until, 1e9, () => performance.now());
  const s2 = econ.snapshot(p, sim.day)!;
  for (const r of s2.crownRoutes ?? []) console.log(`  rota ${r.id} ${GOOD_NAME[r.good]} ${r.fromName} → ${r.toName} km ${r.km.toFixed(0)} movido ${r.lastMoved.toFixed(2)} frete ${r.lastFreight.toFixed(3)} estado ${r.status}`);
  console.log(`  feiras after: ${s2.feiras.filter((f) => f.polityId === p).map((f) => `${f.id}:${f.name}(${f.seat}) seat ${f.hubSettlementId}`).join(", ")} · from ${own[0].hubSettlementId} to ${own[1].hubSettlementId}`);
  console.log(`  fretes no orçamento: ${s2.budget?.expense.fretes?.toFixed(3)}`);
} else console.log(`player has ${own.length} own Feira(s): no Crown route test`);
