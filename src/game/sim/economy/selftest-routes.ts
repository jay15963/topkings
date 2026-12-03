/**
 * M5 Teia — Rotas da Coroa + national-stock builds selftest (docs/M5-TEIA-SPEC.md §5, §7, §14):
 * `node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-routes.ts`
 *
 * A fake web of three own Feiras (1–2: 300 km; 1–3: 1000 km; 2–3: no path) checks that a route moves
 * the origin's surplus and pays the superlinear freight, idles without surplus (paused event) and
 * resumes (event), refuses unreachable / foreign Feiras, stops at 12, survives a codec round trip,
 * and that the AI plans a route for a lacking Feira. Then a crown build in the standalone econ-core:
 * the same Feira gives its goods for free; another Feira only with "Usar estoque nacional" and freight.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { BUILDINGS, costAt } from "./catalog";
import { createCrownRoutes, MAX_CROWN_ROUTES, type CrownRouteHost } from "./crownRoutes";
import { freightCost, freightPerUnit, NATIONAL_MIN_PER_LINE, type SourcingTown } from "./freight";
import { GOOD, GOOD_COUNT, type EconEvent, type EconSettlementView, type EconomyDeps } from "./types";
import { addSlot, createCore, createLocalFiscal, createLocalMarket, type EconCoreCtx } from "./production";
import { applyLotOrder, defaultArea } from "./construction";

const fails: string[] = [];
const ok = (cond: boolean, msg: string) => {
  console.log(`  ${cond ? "ok  " : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

// ---------------------------------------------------------------------------------------------
// 1. Rotas da Coroa over a fake web
// ---------------------------------------------------------------------------------------------
function fakeWorld() {
  const P = 1;
  const seats = [0, 101, 102, 103];
  const store = [0, 1, 2, 3].map(() => new Float64Array(GOOD_COUNT));
  const use = [0, 1, 2, 3].map(() => new Float64Array(GOOD_COUNT));
  const km = (a: number, b: number) => {
    if (a === b) return 0;
    const k = a < b ? `${a}-${b}` : `${b}-${a}`;
    return k === "1-2" ? 300 : k === "1-3" ? 1000 : -1;
  };
  let treasury = 1000;
  let freight = 0;
  const flows: number[] = [];
  const events: EconEvent[] = [];
  const host: CrownRouteHost = {
    atWar: () => false,
    treasury: () => treasury,
    payFreight(_p, v) {
      treasury -= v;
      freight += v;
    },
    feiraBySeat: (p, sid) => (p === P ? Math.max(0, seats.indexOf(sid)) : 0),
    atWarAny: () => false,
    feiraUse: (_p, f, g) => use[f][g],
    price: () => 2,
    settlementPos: () => null,
    net: {
      nameOf: (f) => `Feira ${f}`,
      lonOf: (f) => f,
      latOf: () => 0,
      ownerOf: () => P,
      seatOf: (f) => seats[f] ?? -1,
      pathKm: km,
      pathNodes(a, b, out) {
        out.length = 0;
        if (km(a, b) >= 0) out.push(a, b);
        return out;
      },
      nodeSurplus: (f, _p, g, keep) => Math.max(0, store[f][g] - keep * use[f][g]),
      nodeTake(f, _p, g, q) {
        const t = Math.min(q, Math.max(0, store[f][g]));
        store[f][g] -= t;
        return t;
      },
      nodeGive(f, _p, g, q) {
        store[f][g] += q;
      },
      noteRouteFlow: (_a, _b, q) => void flows.push(q),
      feirasOfRealm(p, out) {
        out.length = 0;
        if (p === P) out.push(1, 2, 3);
        return out;
      },
    },
    pushEvent: (e) => void events.push(e),
  };
  const routes = createCrownRoutes(host);
  return { routes, store, use, events, flows, get treasury() { return treasury; }, set treasury(v: number) { treasury = v; }, get freight() { return freight; } };
}

console.log("Rotas da Coroa");
{
  const w = fakeWorld();
  const g = GOOD.pedra;
  w.store[1][g] = 100;
  w.use[1][g] = 10;
  const r0 = w.routes.applyOrder({ kind: "createCrownRoute", polityId: 1, good: g, qty: 30, fromFeira: 101, toFeira: 102 }, 0, "player");
  ok(r0 === null, `criar rota 1→2 (${r0})`);
  ok(w.routes.applyOrder({ kind: "createCrownRoute", polityId: 1, good: g, qty: 30, fromFeira: 102, toFeira: 103 }, 0, "player") === "unreachable", "sem caminho → unreachable");
  ok(w.routes.applyOrder({ kind: "createCrownRoute", polityId: 1, good: g, qty: 30, fromFeira: 101, toFeira: 999 }, 0, "player") === "invalid", "feira que não é sua → invalid");
  ok(w.routes.applyOrder({ kind: "createCrownRoute", polityId: 1, good: g, qty: 0, fromFeira: 101, toFeira: 102 }, 0, "player") === "invalid", "qtd 0 → invalid");
  ok(w.routes.applyOrder({ kind: "editCrownRoute", polityId: 2, routeId: 1, qty: 5 }, 0, "player") === "notYours", "rota de outro → notYours");
  // Route id 1 runs on slot 1.
  w.routes.daily(1);
  const v = w.routes.views(1)[0];
  ok(near(w.store[2][g], 30) && near(w.store[1][g], 70), `move 30 de pedra (origem ${w.store[1][g]}, destino ${w.store[2][g]})`);
  ok(near(w.freight, freightCost(30, 300)) && near(v.lastFreight, w.freight), `frete pago = 30 × frete(300 km) = ${w.freight.toFixed(3)}`);
  ok(v.status === "ok" && v.km === 300 && v.path.length === 2 && v.fromName === "Feira 1", "view: estado, km, caminho e nomes");
  ok(w.flows.length === 1 && near(w.flows[0], 30), "volume contado nas arestas (noteRouteFlow)");
  // Origin keeps one month of use: 70 − 10 = 60 → moves 30 again, then 30 left − 10 kept = 20.
  w.routes.daily(31);
  w.routes.daily(61);
  ok(near(w.store[1][g], 10), `a origem guarda 1 mês de uso (${w.store[1][g]})`);
  w.routes.daily(91);
  const vs = w.routes.views(1)[0];
  ok(vs.status === "noSurplus" && w.events.some((e) => e.type === "crownRoute" && e.state === "paused" && e.reason === "noSurplus"), "sem sobra → parada, com evento");
  w.store[1][g] = 200;
  w.routes.daily(121);
  ok(w.routes.views(1)[0].status === "ok" && w.events.some((e) => e.type === "crownRoute" && e.state === "resumed"), "sobra de volta → retomada, com evento");
  // Superlinear freight: 1000 km costs far more than 3× 300 km per unit.
  ok(freightPerUnit(1000) / 1000 > 1.5 * (freightPerUnit(300) / 300), "frete superlinear (por km, 1000 km custa mais que 300 km)");
  // Tesouro caps the move.
  const before = w.store[1][g];
  w.treasury = freightPerUnit(300) * 5;
  w.routes.daily(151);
  ok(near(before - w.store[1][g], 5, 1e-3), `Tesouro curto → move só o que paga (${(before - w.store[1][g]).toFixed(3)})`);
  w.treasury = 0;
  w.routes.daily(181);
  ok(w.routes.views(1)[0].status === "noWealth", "Tesouro vazio → noWealth");
  // Pause / resume / edit / cancel.
  ok(w.routes.applyOrder({ kind: "editCrownRoute", polityId: 1, routeId: 1, paused: true }, 200, "player") === null && w.routes.views(1)[0].status === "paused", "pausar");
  ok(w.routes.applyOrder({ kind: "editCrownRoute", polityId: 1, routeId: 1, paused: false, qty: 12 }, 200, "player") === null && w.routes.views(1)[0].qty === 12, "retomar e mudar qtd");
  // Limit.
  let lastRes: string | null = null;
  for (let k = 0; k < MAX_CROWN_ROUTES + 2; k++) lastRes = w.routes.applyOrder({ kind: "createCrownRoute", polityId: 1, good: GOOD.madeira, qty: 1, fromFeira: 101, toFeira: 103 }, 210, "player");
  ok(w.routes.countOf(1) === MAX_CROWN_ROUTES && lastRes === "routeLimit", `limite de ${MAX_CROWN_ROUTES} rotas`);
  // Codec round trip.
  const wr = new BufferWriter();
  w.routes.save(wr);
  const h1 = w.routes.checksum(7);
  const w2 = fakeWorld();
  w2.routes.load(new BufferReader(wr.finish()));
  ok(w2.routes.checksum(7) === h1 && w2.routes.countOf(1) === MAX_CROWN_ROUTES, "ida e volta no codec mantém o checksum");
  ok(w.routes.applyOrder({ kind: "cancelCrownRoute", polityId: 1, routeId: 1 }, 220, "player") === null && w.routes.countOf(1) === MAX_CROWN_ROUTES - 1, "cancelar");
  w.routes.compact((p) => p !== 1);
  ok(w.routes.countOf(1) === 0, "compactação anual remove reinos mortos");
}
{
  // AI: Feira 2 lacks grain (stock < 1 month of use), Feira 1 has ≥ 2 months of it to spare.
  const w = fakeWorld();
  const g = GOOD.grao;
  w.use[2][g] = 20;
  w.store[2][g] = 5;
  w.store[1][g] = 200;
  w.routes.aiPlan(1, 6 * 30 + 1 * 30); // month 7 → 7 % 6 === 1 % 6
  const v = w.routes.views(1);
  ok(v.length === 1 && v[0].fromFeira === 101 && v[0].toFeira === 102 && v[0].ai && v[0].qty === 20, `IA cria rota de grão 1→2 (${JSON.stringify(v.map((x) => [x.fromFeira, x.toFeira, x.qty]))})`);
  w.routes.aiPlan(1, 8 * 30);
  ok(w.routes.countOf(1) === 1, "IA só planeja no seu mês");
}

// ---------------------------------------------------------------------------------------------
// 2. Crown builds: own celeiro → same Feira (free) → other Feiras with "Usar estoque nacional"
// ---------------------------------------------------------------------------------------------
console.log("Obras com estoque nacional");
{
  // A building whose level 1 needs goods and no land / deposit (e.g. a workshop or an institution).
  const b = BUILDINGS.findIndex((d) => !d.source && !d.coastal && d.minStage <= 2 && costAt(d, 1).goods.length > 0);
  ok(b >= 0, `obra de teste: ${b >= 0 ? BUILDINGS[b].key : "nenhuma"}`);
  const cost = costAt(BUILDINGS[b], 1);
  const mk = (feiraOfTown: (sid: number) => number, donorStock: number, national: boolean) => {
    const towns: EconSettlementView[] = [1, 2].map((id) => ({ id, cell: id - 1, lon: id, lat: 0, pop: 5000, cap: 60000, polity: 1, stage: 3 }) as EconSettlementView);
    let treasury = 10000;
    const grid = {
      w: 2,
      h: 1,
      fertility: new Float32Array([0.5, 0.5]),
      moisture: new Uint8Array([120, 120]),
      slope: new Uint8Array([40, 40]),
      tempC: new Int8Array([18, 18]),
      river: new Uint8Array([3, 3]),
      coastKm: new Int16Array([200, 200]),
    } as unknown as EconomyDeps["grid"];
    const deps: EconomyDeps = {
      seed: 1,
      grid,
      forEachSettlement: (fn) => towns.forEach(fn),
      settlement: (id) => towns[id - 1] ?? null,
      ideasMask: () => 0x7fffffff,
      atWar: () => false,
      capitalOf: () => 1,
      treasury: () => treasury,
      addTreasury: (_p, d) => void (treasury += d),
      addPop: () => {},
      addLoyalty: () => {},
      armyMen: () => 0,
      saharaGreen: () => 0,
      playerPolity: () => 1,
      roadFactor: () => 1,
    };
    const st = createCore(8);
    for (const s of towns) {
      const area = new Uint8Array(7);
      defaultArea(deps, s, area, 0);
      addSlot(st, s, grid, area);
    }
    const G = GOOD_COUNT;
    // Target (town 1) holds nothing of the goods; donor (town 2) holds `donorStock` of each.
    for (const ln of cost.goods) {
      st.stock[0 * G + ln.good] = 0;
      st.stock[1 * G + ln.good] = donorStock;
    }
    const ctx: EconCoreCtx = {
      deps,
      market: createLocalMarket(st),
      fiscal: createLocalFiscal(deps),
      events: [],
      silenced: false,
      national,
      sourcing: (_p, sid) => {
        const ts: SourcingTown[] = towns.map((t) => ({ sid: t.id, feira: feiraOfTown(t.id), stock: st.stock.subarray((t.id - 1) * G, t.id * G) }));
        return { target: ts.find((t) => t.sid === sid)!, towns: ts, webKm: (a, b2) => (a === b2 ? 0 : 800) };
      },
    };
    const res = applyLotOrder(st, 0, { kind: "buildInLot", polityId: 1, settlementId: 1, lot: 2, buildingKey: BUILDINGS[b].key, national }, ctx);
    return { res, spent: 10000 - treasury, donorLeft: cost.goods.map((ln) => st.stock[G + ln.good]) };
  };
  const goodsQty = Math.max(...cost.goods.map((g) => g.qty));
  const same = mk(() => 1, goodsQty * 2, false);
  ok(same.res === null, `mesma feira: obra aceita (${same.res})`);
  const sameMoney = same.spent;
  const off = mk((sid) => sid, goodsQty * 2, false);
  ok(off.res === "noGoods", `outra feira, caixa desmarcada → noGoods (${off.res})`);
  const on = mk((sid) => sid, goodsQty * 2, true);
  ok(on.res === null, `outra feira, estoque nacional → aceita (${on.res})`);
  ok(on.spent >= sameMoney + NATIONAL_MIN_PER_LINE * 0.999, `estoque nacional paga frete (${(on.spent - sameMoney).toFixed(2)} a mais que a mesma feira)`);
  ok(near(sameMoney, same.spent) && off.donorLeft.every((v) => v === goodsQty * 2), "recusa não move bens");
  const poor = mk((sid) => sid, 0, true);
  ok(poor.res === "noGoods", "sem bens em lugar nenhum → noGoods");
}

if (fails.length) {
  console.error(`\nselftest-routes FALHOU (${fails.length})`);
  process.exit(1);
}
console.log("\nselftest-routes OK");
