/**
 * econ-market selftest (docs/M4-SPEC.md §4 Mercado, §5–7):
 *   node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-market.ts
 * Synthetic world (3 realms, 22 settlements, a river and two ports): Feiras form by realm/road/river/
 * sea, prices answer scarcity, goods flow down price gradients across realms, tariffs and subsidies
 * hit the Tesouro, war closes routes and breaks treaties, an AI sends the player a treaty letter,
 * save/resume reproduces the checksum, and the per-day cost is measured. Node-only; never bundled.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { createMarketLayer, type MarketHost } from "./market";
import { GOOD, GOOD_COUNT, type EconEvent, type EconomyDeps, type EconSettlementView } from "./types";
import { marketHostFromCore } from "./market";
import { addSlot, createCore, type EconCoreCtx } from "./production";
import { coreDaily, defaultArea } from "./construction";

const G = GOOD_COUNT;
let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`  ${ok ? "ok   " : "FALHA"} ${msg}`);
  if (!ok) fails++;
};

// ---- synthetic grid: 360×180 (1° cells), a river along lat 10 from lon 0..12 ----------------------
const W = 360;
const H = 180;
const cellOf = (lon: number, lat: number) => Math.floor(90 - lat) * W + (Math.floor(lon + 180) % W);
const river = new Uint8Array(W * H);
for (let lon = 0; lon <= 12; lon++) river[cellOf(lon, 10)] = 6;
const coastKm = new Int16Array(W * H).fill(100);
const grid = {
  w: W,
  h: H,
  river,
  coastKm,
  neighbours(cell: number, out: Int32Array): number {
    const x = cell % W;
    const y = Math.floor(cell / W);
    let k = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        out[k++] = yy * W + ((x + dx + W) % W);
      }
    return k;
  },
} as unknown as EconomyDeps["grid"];

interface S extends EconSettlementView {
  id: number;
  cell: number;
  lon: number;
  lat: number;
  pop: number;
  cap: number;
  polity: number;
  stage: number;
  name: string;
  port: boolean;
}

function makeWorld() {
  const list: S[] = [];
  let id = 1;
  const add = (polity: number, lon: number, lat: number, pop: number, port = false) => {
    const c = cellOf(lon, lat);
    if (port) coastKm[c] = 5;
    list.push({ id: id++, cell: c, lon, lat, pop, cap: pop * 2, polity, stage: pop > 5000 ? 3 : 1, name: `Vila ${id - 1}`, port });
  };
  // Realm 1: grain/salt bowl on the river (lon 0..12, lat 10).
  for (let k = 0; k < 8; k++) add(1, k * 1.6 + 0.3, 10.2, 2000 + k * 600, k === 7);
  // Realm 2 (player): iron and arms hills, 450 km east of realm 1's end.
  for (let k = 0; k < 7; k++) add(2, 17 + (k % 3) * 1.2, 9 + Math.floor(k / 3) * 1.1, 1800 + k * 500, k === 0);
  // Realm 3: a far coastal realm with spices / salt, 1100 km away by sea.
  for (let k = 0; k < 6; k++) add(3, 27 + k * 1.3, 4, 1500 + k * 400, k === 0);
  // A lone hamlet (no Feira).
  add(1, -6, 22, 300);
  return list;
}

function run(days: number, splitAt = -1, warDay = 1e9) {
  const world = makeWorld();
  const n = world.length;
  const slotOf = new Int32Array(64).fill(-1);
  const slotId = new Int32Array(n);
  world.forEach((s, i) => {
    slotOf[s.id] = i;
    slotId[i] = s.id;
  });
  const treasury = new Float64Array(8).fill(500);
  const loyalty = new Float64Array(64);
  let war = false;
  const st = {
    stock: new Float32Array(n * G),
    consumed: new Float32Array(n * G),
    consumedCur: new Float32Array(n * G),
    feira: new Uint16Array(n),
    savings: new Float32Array(n * 3),
  };
  for (let i = 0; i < n; i++) st.stock[i * G + GOOD.grao] = 5;
  const deps: EconomyDeps = {
    seed: 7,
    grid,
    forEachSettlement: (fn) => world.forEach(fn),
    settlement: (id) => world[slotOf[id]] ?? null,
    ideasMask: (p) => (p === 3 ? 0xffffffff : 0),
    atWar: (a, b) => war && ((a === 1 && b === 2) || (a === 2 && b === 1)),
    capitalOf: (p) => world.find((s) => s.polity === p)?.id ?? 0,
    treasury: (p) => treasury[p],
    addTreasury: (p, d) => {
      treasury[p] += d;
    },
    addPop: () => {},
    addLoyalty: (id, d) => {
      loyalty[id] += d;
    },
    armyMen: () => 0,
    saharaGreen: () => 0,
    playerPolity: () => 2,
    roadFactor: () => 1,
  };
  const host: MarketHost = {
    deps,
    slotCount: () => n,
    slotSettlement: () => slotId,
    slotOf: (id) => (id >= 0 && id < slotOf.length ? slotOf[id] : -1),
    stock: () => st.stock,
    consumed: () => st.consumed,
    feiraOf: () => st.feira,
    commerce: (slot) => (world[slot].port ? 300 : 0),
    hasPort: (slot) => world[slot].port,
    addSavings: (slot, k, a) => {
      st.savings[slot * 3 + k] += a;
    },
    settlementName: (id) => world[slotOf[id]].name,
    polityName: (p) => `Reino ${p}`,
  };
  const events: EconEvent[] = [];
  let layer = createMarketLayer(host, events);
  layer.yearly(0);
  // Player (2) subsidises arms (−50%), realm 1 taxes salt +100%, realm 2 tariff 30%.
  layer.applyOrder({ kind: "setGoodTax", polityId: 2, good: GOOD.armas, rate: -50 }, 0, "player");
  layer.applyOrder({ kind: "setGoodTax", polityId: 1, good: GOOD.sal, rate: 100 }, 0, "ai");
  layer.applyOrder({ kind: "setTradeTax", polityId: 2, tariff: 30, production: 10 }, 0, "player");
  const rejectBad = layer.applyOrder({ kind: "setGoodTax", polityId: 2, good: 99, rate: 10 }, 0, "player");
  let ms = 0;
  const allEvents: EconEvent[] = [];
  const trace: string[] = [];
  let bytes = 0;
  for (let day = 0; day < days; day++) {
    if (day === warDay) war = true;
    if (day === splitAt) {
      const w = new BufferWriter();
      layer.codec.save(w);
      const buf = w.finish();
      bytes = buf.byteLength;
      layer = createMarketLayer(host, events);
      layer.codec.load(new BufferReader(buf));
    }
    // Settlements on their slot: produce + consume (stand-in for econ-core).
    const slot = day % 30;
    for (let i = 0; i < n; i++) {
      const s = world[i];
      if (s.id % 30 !== slot) continue;
      const k = s.pop / 1000;
      const o = i * G;
      const prod = (g: number, q: number) => {
        st.stock[o + g] += q;
        layer.marketPort.offer(i, st.feira[i], g, q);
        const v = q * layer.marketPort.price(i, st.feira[i], g);
        const r = layer.fiscalPort.goodRate(s.polity, g);
        if (r > 0) layer.fiscalPort.collect(s.polity, "bens", v * r);
        else if (r < 0) layer.fiscalPort.pay(s.polity, "subsidios", -v * r);
      };
      if (s.polity === 1) {
        prod(GOOD.grao, 8 * k);
        prod(GOOD.sal, 0.6 * k);
      } else if (s.polity === 2) {
        prod(GOOD.grao, 1.5 * k);
        prod(GOOD.ferro, 1 * k);
        prod(GOOD.armas, 0.5 * k);
      } else {
        prod(GOOD.grao, 3.2 * k);
        prod(GOOD.especiarias, 0.4 * k);
        prod(GOOD.peixe, 1 * k);
      }
      const take = (g: number, q: number) => {
        const got = layer.marketPort.take(i, st.feira[i], g, q);
        st.consumedCur[o + g] += got;
      };
      take(GOOD.grao, 3 * k);
      take(GOOD.sal, 0.15 * k);
      take(GOOD.especiarias, 0.05 * k);
      take(GOOD.armas, s.polity === 1 ? 0.3 * k : 0.05 * k);
      take(GOOD.ferro, 0.05 * k);
      layer.fiscalPort.collect(s.polity, "capitacao", k * layer.fiscalPort.headTaxRate(s.polity, 0));
      for (let g = 0; g < G; g++) {
        st.consumed[o + g] = st.consumedCur[o + g];
        st.consumedCur[o + g] = 0;
      }
    }
    const t0 = performance.now();
    layer.daily(day);
    if (day % 360 === 200) layer.yearly(day);
    ms += performance.now() - t0;
    if (events.length) allEvents.push(...events.splice(0));
    if (day % 180 === 0) trace.push(`${day}:${treasury[1].toFixed(0)}/${treasury[2].toFixed(0)}/${treasury[3].toFixed(0)}`);
  }
  return { trace, layer, world, st, treasury, loyalty, ms: ms / days, events: allEvents, bytes, rejectBad };
}

console.log("econ-market selftest");
const DAYS = 360 * 6;
const WAR = 360 * 4;
const a = run(DAYS, -1, WAR);
const L = a.layer;
const m = L.market;
console.log(`  Tesouros (1/2/3): ${a.trace.join(" ")}`);
console.log(`  Feiras: ${m.count}, rotas: ${L.trade.routeCount}, ms/dia ${a.ms.toFixed(4)}, eventos ${a.events.length}`);
for (let f = 1; f <= m.count; f++)
  console.log(`   F${f} ${m.name(f)} reino ${m.polityOf(f)} membros ${m.memberEnd(f) - m.memberStart(f)} grão ${m.price(f, GOOD.grao).toFixed(2)} sal ${m.price(f, GOOD.sal).toFixed(2)} armas ${m.price(f, GOOD.armas).toFixed(2)} especiarias ${m.price(f, GOOD.especiarias).toFixed(2)}`);
check(m.count === 3, "três Feiras (uma por reino; aldeola isolada sem Feira)");
check(a.st.feira[a.world.length - 1] === 0, "aldeola < 1000 hab. fica sem Feira");
const f1 = a.st.feira[0];
const f2 = a.st.feira[8];
const f3 = a.st.feira[15];
check(m.price(f1, GOOD.grao) < m.price(f2, GOOD.grao), `grão barato no celeiro do reino 1 (${m.price(f1, GOOD.grao).toFixed(2)}) e caro no 2 (${m.price(f2, GOOD.grao).toFixed(2)})`);
check(m.price(f2, GOOD.armas) < m.price(f1, GOOD.armas), "armas baratas onde se forjam");
check(L.trade.routeCount >= 2, `rotas entre Feiras (${L.trade.routeCount})`);
let sea = false;
for (let r = 0; r < L.trade.routeCount; r++) if (L.trade.routeMode(r) === 2) sea = true;
check(sea, "rota de mar entre portos (Vela)");
const flows = L.trade.flows([]);
const arrived = a.events.filter((e) => e.type === "goodArrived");
const closed = a.events.filter((e) => e.type === "routeClosed");
const treaties = a.events.filter((e) => e.type === "treaty");
const spikes = a.events.filter((e) => e.type === "priceSpike");
console.log(`  fluxos agora ${flows.length} (bloqueados ${flows.filter((f) => f.blocked).length}); chegadas ${arrived.length}; rotas fechadas ${closed.length}; tratados ${treaties.length} (${treaties.map((t) => t.type === "treaty" ? t.state : "").join(",")}); picos ${spikes.length}`);
check(arrived.length > 0, "primeira chegada de um bem (goodArrived)");
check(closed.length >= 1, "guerra fecha a rota (routeClosed)");
check(flows.some((f) => f.blocked), "rota bloqueada aparece no mapa");
const b2 = L.fiscal.budgetView(2);
const b1 = L.fiscal.budgetView(1);
console.log(`  orçamento 2: ${JSON.stringify(b2.income)} desp ${JSON.stringify(b2.expense)}`);
console.log(`  orçamento 1: ${JSON.stringify(b1.income)} desp ${JSON.stringify(b1.expense)}`);
check(b2.expense.subsidios > 0, "subsídio das armas sai do Tesouro do reino 2");
check(b1.income.bens > 0, "imposto do sal entra no Tesouro do reino 1");
const tv = L.treaties.views(0);
console.log(`  tratados: ${tv.map((t) => `#${t.id} ${t.fromName}→${t.toName} bem ${t.terms.good} ${t.terms.qty}/mês ${t.state}${t.awaitingPlayer ? " (carta)" : ""}`).join(" | ")}`);
check(treaties.some((t) => t.type === "treaty" && t.state === "proposed" && t.polityId !== 2 && t.otherId === 2), "IA manda carta de tratado ao jogador");
check(a.rejectBad === "invalid", "ordem inválida rejeitada");

// Treaty flow: player proposes to realm 3 (salt), realm 1 at war with 2 later breaks theirs.
{
  const r = run(360 * 2);
  const L2 = r.layer;
  const before = r.treasury[2];
  const res = L2.applyOrder({ kind: "proposeTreaty", polityId: 2, targetId: 3, terms: { good: GOOD.especiarias, qty: 2, price: 60, months: 6, direction: "receive" } }, 720, "player");
  check(res === null, "jogador propõe tratado (especiarias de 3 → 2)");
  const letters = L2.treaties.views(2).filter((t) => t.awaitingPlayer);
  console.log(`  cartas da IA ao jogador: ${letters.length}`);
  for (const t of letters) {
    const ans = L2.applyOrder({ kind: "answerTreaty", polityId: 2, treatyId: t.id, accept: true }, 720, "player");
    check(ans === null, `jogador aceita a carta #${t.id}`);
  }
  for (let d = 720; d < 720 + 240; d++) L2.daily(d);
  const v = L2.treaties.views(2);
  console.log(`  ${v.map((t) => `#${t.id} ${t.state} meses ${t.monthsDone} último ${t.lastShipped.toFixed(1)}`).join(" | ")}; Tesouro 2: ${before.toFixed(0)} → ${r.treasury[2].toFixed(0)}`);
  check(v.some((t) => t.state === "active" || t.state === "expired"), "tratado aceito pela IA e entregue");
  const bad = L2.applyOrder({ kind: "cancelTreaty", polityId: 2, treatyId: 9999 }, 960, "player");
  check(bad === "noTreaty", "cancelar tratado inexistente → noTreaty");
}

// Save/resume.
const b = run(DAYS, 360 * 3 + 17, WAR);
console.log(`  checksum direto ${a.layer.checksum().toString(16)} · com save/load ${b.layer.checksum().toString(16)} (${b.bytes} bytes)`);
check(a.layer.checksum() === b.layer.checksum(), "save/resume reproduz o checksum");
const c = run(DAYS, -1, WAR);
check(a.layer.checksum() === c.layer.checksum(), "determinismo (duas execuções iguais)");
check(a.ms < 0.02, `custo ${a.ms.toFixed(4)} ms/dia (22 cidades)`);

const SUB_GOOD = GOOD.grao;
// ---- econ-core + market layer (the wiring econ-integration uses) -------------------------------
// Real production (lots, staffing, organic investment) priced and taxed by the real Feiras/fiscal.
function coreWorld(n: number, subsidy: number, perRealm = 60) {
  const fert = new Float32Array(W * H).fill(0.6);
  const moist = new Uint8Array(W * H).fill(140);
  const slope = new Uint8Array(W * H).fill(30);
  const temp = new Int8Array(W * H).fill(16);
  const g2 = Object.assign(Object.create(null), grid, { fertility: fert, moisture: moist, slope, tempC: temp, land: new Uint8Array(W * H).fill(1) }) as EconomyDeps["grid"];
  g2.neighbours = (grid as unknown as { neighbours: EconomyDeps["grid"]["neighbours"] }).neighbours;
  const towns: S[] = [];
  const realms = Math.max(2, Math.ceil(n / perRealm));
  for (let i = 0; i < n; i++) {
    const p = 1 + (i % realms);
    const k = Math.floor(i / realms);
    const lon = -170 + (p - 1) * 12 + (k % 10) * 0.9;
    const lat = -60 + ((p * 7) % 110) + Math.floor(k / 10) * 0.9;
    towns.push({ id: i + 1, cell: cellOf(lon, lat), lon, lat, pop: 2500 + ((i * 977) % 20000), cap: 60000, polity: p, stage: 1 + (i % 4), name: `Burgo ${i + 1}`, port: false });
  }
  const treasury = new Float64Array(realms + 2).fill(8000);
  const deps: EconomyDeps = {
    seed: 11,
    grid: g2,
    forEachSettlement: (fn) => towns.forEach(fn),
    settlement: (id) => towns[id - 1] ?? null,
    ideasMask: () => 0xffffff,
    atWar: () => false,
    capitalOf: (p) => p,
    treasury: (p) => treasury[p],
    addTreasury: (p, d) => {
      treasury[p] += d;
    },
    addPop: (id, d) => {
      const s = towns[id - 1];
      s.pop = Math.max(100, s.pop + d);
    },
    addLoyalty: () => {},
    armyMen: () => 0,
    saharaGreen: () => 0,
    playerPolity: () => 1,
    roadFactor: () => 1,
  };
  const st = createCore(64);
  for (const s of towns) {
    const area = new Uint8Array(7);
    defaultArea(deps, s, area, 0);
    const slot = addSlot(st, s, g2, area);
    const go = slot * G;
    st.stock[go + GOOD.madeira] += 200;
    st.stock[go + GOOD.pedra] += 200;
    st.stock[go + GOOD.ferramentas] += 60;
    st.savings[slot * 3 + 1] = 400;
  }
  const events: EconEvent[] = [];
  const host = marketHostFromCore(st, deps, { settlement: (id) => towns[id - 1].name, polity: (p) => `Reino ${p}` });
  const layer = createMarketLayer(host, events);
  layer.yearly(0);
  if (subsidy) layer.applyOrder({ kind: "setGoodTax", polityId: 1, good: SUB_GOOD, rate: subsidy }, 0, "player");
  const ctx: EconCoreCtx = { deps, market: layer.marketPort, fiscal: layer.fiscalPort, events, silenced: false };
  return { st, towns, deps, layer, ctx, events, treasury };
}
const PROF = process.env.PROF ? new Float64Array(6) : null;
function runCore(n: number, days: number, subsidy: number, perRealm = 60) {
  const w = coreWorld(n, subsidy, perRealm);
  let msLayer = 0;
  const made = new Float64Array(G);
  for (let d = 0; d < days; d++) {
    coreDaily(w.st, d, w.ctx);
    const t0 = performance.now();
    if (PROF) {
      const L = w.layer;
      let t = performance.now();
      L.market.daily(d);
      if (L.market.rebuiltToday) L.trade.rebuildRoutes();
      PROF[0] += performance.now() - t;
      t = performance.now();
      L.trade.daily(d);
      PROF[1] += performance.now() - t;
      t = performance.now();
      L.treaties.daily(d);
      PROF[2] += performance.now() - t;
      t = performance.now();
      L.fiscal.daily(d);
      PROF[3] += performance.now() - t;
    } else w.layer.daily(d);
    if (d % 360 === 200) {
      if (PROF) {
        let t = performance.now();
        w.layer.market.rebuild();
        PROF[4] += performance.now() - t;
        if (process.env.PROF === "2") console.log(`   reconstrução Feiras ${(performance.now() - t).toFixed(2)} ms`);
        t = performance.now();
        w.layer.trade.rebuildRoutes();
        PROF[5] += performance.now() - t;
      } else w.layer.yearly(d);
    }
    if (d >= days / 2) msLayer += performance.now() - t0; // steady state (JIT warm)
    w.events.length = 0;
    // Realm 1 output over the last two years (produced = last closed month, read on the slot's day).
    if (d >= days - 720)
      for (let slot = d % 30; slot < w.st.count; slot += 30)
        if (w.towns[w.st.slotId[slot] - 1].polity === 1) for (let g = 0; g < G; g++) made[g] += w.st.produced[slot * G + g];
  }
  return { ...w, msLayer: msLayer / (days - Math.ceil(days / 2)), made };
}
{
  const DAYS_C = 360 * 8;
  const base = runCore(120, DAYS_C, 0);
  const sub = runCore(120, DAYS_C, -300);
  const L0 = base.layer;
  const mov0 = base.made[SUB_GOOD];
  const mov1 = sub.made[SUB_GOOD];
  const b1 = sub.layer.fiscal.budgetView(1);
  console.log(`  núcleo+mercado: ${L0.market.count} Feiras, ${L0.trade.routeCount} rotas, grão do reino 1 em 2 anos: sem subsídio ${mov0.toFixed(0)} · com −300% ${mov1.toFixed(0)} (subsídios pagos ${b1.expense.subsidios.toFixed(1)}/mês); camada ${base.msLayer.toFixed(4)} ms/dia`);
  check(L0.market.count >= 2, "Feiras reais sobre o núcleo (uma ou mais por reino)");
  const sav = (w: typeof base) => {
    let v = 0;
    for (let slot = 0; slot < w.st.count; slot++) if (w.towns[w.st.slotId[slot] - 1].polity === 1) v += w.st.savings[slot * 3] + w.st.savings[slot * 3 + 1] + w.st.savings[slot * 3 + 2];
    return v;
  };
  const b0 = base.layer.fiscal.budgetView(1);
  console.log(`  subsídio −300% ao grão no reino 1: subsídios ${b0.expense.subsidios.toFixed(1)} → ${b1.expense.subsidios.toFixed(1)}/mês, poupança dos produtores ${sav(base).toFixed(0)} → ${sav(sub).toFixed(0)}, grão ${mov0.toFixed(0)} → ${mov1.toFixed(0)}`);
  // The "subsidios" line also carries Crown-lot losses (production.ts), and the −300% grain subsidy drains
  // realm 1's Tesouro within the run (then it is cut), so compare the Tesouro itself, not the last month's line.
  console.log(`  Tesouro do reino 1 ao fim: ${base.treasury[1].toFixed(0)} → ${sub.treasury[1].toFixed(0)}`);
  check(sub.treasury[1] < base.treasury[1] - 1000 && sav(sub) > sav(base), "subsídio sai do Tesouro e chega ao lucro dos produtores");
  // Output response needs econ-core's investment to read fiscal.goodRate (methodMargin ignores it today).
  if (!(mov1 > mov0 * 1.05)) console.log("  (aviso) produção não responde ao subsídio: investimento do núcleo ainda ignora goodRate");

  // Shortage: empty the grain of one Feira and keep its use → price climbs; refill → falls.
  const m = L0.market;
  const f = base.st.feira[0];
  const mem = (fn: (slot: number) => void) => {
    for (let slot = 0; slot < base.st.count; slot++) if (base.st.feira[slot] === f) fn(slot);
  };
  const p0 = m.price(f, GOOD.grao);
  mem((slot) => {
    base.st.stock[slot * G + GOOD.grao] = 0;
    base.st.consumed[slot * G + GOOD.grao] = Math.max(base.st.consumed[slot * G + GOOD.grao], 20);
  });
  for (let d = DAYS_C; d < DAYS_C + 90; d++) {
    mem((slot) => {
      base.st.stock[slot * G + GOOD.grao] = 0;
    });
    mem((slot) => {
      if (base.st.slotId[slot] % 30 === d % 30) L0.marketPort.take(slot, f, GOOD.grao, 20);
    });
    L0.daily(d);
  }
  const p1 = m.price(f, GOOD.grao);
  mem((slot) => {
    base.st.stock[slot * G + GOOD.grao] = 5000;
  });
  for (let d = DAYS_C + 90; d < DAYS_C + 240; d++) {
    mem((slot) => {
      if (base.st.slotId[slot] % 30 === d % 30) L0.marketPort.take(slot, f, GOOD.grao, 20);
    });
    L0.daily(d);
  }
  const p2 = m.price(f, GOOD.grao);
  console.log(`  escassez de grão na ${m.name(f)}: ${p0.toFixed(2)} → ${p1.toFixed(2)} (celeiro vazio) → ${p2.toFixed(2)} (celeiro cheio)`);
  check(p1 > p0 * 1.3, "falta de grão faz o preço subir");
  check(p2 < p1 * 0.7, "fartura derruba o preço");

  // Scale: 2400 settlements in 200 realms (the real world has ~4300 in ~390) — market layer cost only.
  PROF?.fill(0);
  const big = runCore(2400, 1440, 0, 12);
  console.log(`  escala: ${big.layer.market.count} Feiras, ${big.layer.trade.routeCount} rotas, fluxos ${big.layer.trade.flows([]).length} → camada de mercado ${big.msLayer.toFixed(4)} ms/dia`);
  if (PROF) console.log(`  perfil (ms/dia, todas as execuções): mercado ${(PROF[0] / 1440).toFixed(4)} comércio ${(PROF[1] / 1440).toFixed(4)} tratados ${(PROF[2] / 1440).toFixed(4)} fiscal ${(PROF[3] / 1440).toFixed(4)}; anual: Feiras ${(PROF[4] / 4).toFixed(2)} ms, rotas ${(PROF[5] / 4).toFixed(2)} ms por reconstrução`);
  check(big.layer.trade.flows([]).length <= 200, "≤ 200 fluxos para o mapa");
}
console.log(fails ? `FALHAS: ${fails}` : "TUDO OK");
process.exit(fails ? 1 : 0);
