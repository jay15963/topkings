/**
 * M5 Teia de Comércio selftest (docs/M5-TEIA-SPEC.md §14, SIM-WEB):
 *   node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-teia.ts
 * Synthetic world: five full-detail realms on a 1° grid. A (big, cheap goods) – B – C (big, hungry) on a
 * line, D a longer detour north of B, E an island south of A reachable only by sea. Checks: A sells to C
 * through B (multi-hop) and B collects the toll; congestion on A–B pushes goods through D; war A–B closes
 * the edge and trade reroutes; E is served by sea; variety raises the merchants' capacity; save/load keeps
 * the checksum and the run; a save without the TEIA tail rebuilds the web. Node-only; never bundled.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { createFeiraNet, varietyMul, type FeiraNetHost, type NetRealm, type StoreRef } from "./market";
import { TEIA_TAIL_MAGIC } from "./saveTail";
import { GOOD, GOOD_COUNT, type EconEvent } from "./types";
import { BASE_PRICE } from "./catalog";
import type { SimGrid } from "../types";

const G = GOOD_COUNT;
let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`  ${ok ? "ok   " : "FALHA"} ${msg}`);
  if (!ok) fails++;
};

// ---- grid: 360×180 1° cells, all land except a sea strait at rows 92–93 (lat −2..−4) -------------
const W = 360;
const H = 180;
const land = new Uint8Array(W * H).fill(255);
for (let x = 0; x < W; x++) {
  land[92 * W + x] = 0;
  land[93 * W + x] = 0;
}
const coastKm = new Int16Array(W * H).fill(100);
const cellOf = (lon: number, lat: number) => Math.min(H - 1, Math.floor(((90 - lat) / 180) * H)) * W + (Math.floor(((lon + 180) / 360) * W) % W);
const grid = {
  w: W,
  h: H,
  land,
  river: new Uint8Array(W * H),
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
} as unknown as SimGrid;

// Towns (one per realm): id = realm id = slot + 1.
const TOWNS = [
  { name: "Aram", lon: 0, lat: 0.5, pop: 200000 },
  { name: "Bel", lon: 7, lat: 0.5, pop: 3000 },
  { name: "Cur", lon: 14, lat: 0.5, pop: 150000 },
  { name: "Dor", lon: 7, lat: 4, pop: 3000 },
  { name: "Eno", lon: 0, lat: -4.6, pop: 60000 },
];
coastKm[cellOf(TOWNS[0].lon, TOWNS[0].lat)] = 5;
coastKm[cellOf(TOWNS[4].lon, TOWNS[4].lat)] = 5;

const GOODS_A = [GOOD.madeira, GOOD.pedra, GOOD.ferramentas];

function makeWorld() {
  const n = TOWNS.length;
  const stock = new Float32Array(n * G);
  const produced = new Float32Array(n * G);
  const used = new Float32Array(n * G);
  const realms: NetRealm[] = TOWNS.map((t, i) => ({
    id: i + 1,
    price: Float32Array.from(BASE_PRICE),
    sup: new Float32Array(G),
    dem: new Float32Array(G),
    cons: new Float32Array(G),
    tariff: 5,
    pop: t.pop,
    feira: 0,
    comCur: 0,
  }));
  // A: rich in wood, stone, tools; C and E: hungry for them.
  for (const g of GOODS_A) {
    stock[0 * G + g] = 50000;
    produced[0 * G + g] = 3000;
    used[2 * G + g] = 3000;
    used[4 * G + g] = 1500;
  }
  const wars = new Set<number>();
  const key = (a: number, b: number) => (a < b ? a * 1000 + b : b * 1000 + a);
  const tolls = new Map<number, number>();
  const transit = new Map<number, number>();
  const host: FeiraNetHost = {
    realms: () => realms,
    capital: (p) => {
      const t = TOWNS[p - 1];
      return t ? { id: p, lon: t.lon, lat: t.lat } : null;
    },
    settlementName: (id) => TOWNS[id - 1]?.name ?? "?",
    atWar: (a, b) => a !== b && wars.has(key(a, b)),
    available: (p, g) => Math.max(0, stock[(p - 1) * G + g]),
    move: (p, g, dq) => {
      const i = (p - 1) * G + g;
      stock[i] = Math.max(0, stock[i] + dq);
    },
    storeRef(p, out: StoreRef) {
      out.arr = stock;
      out.off = (p - 1) * G;
      out.core = true;
    },
    tierOf: () => 1,
    isBand: () => false,
    forEachTown(p, fn) {
      const t = TOWNS[p - 1];
      if (t) fn(p - 1, p, t.lon, t.lat, t.pop, 2, cellOf(t.lon, t.lat));
    },
    slotOf: (sid) => (sid >= 1 && sid <= n ? sid - 1 : -1),
    slotStoreRef(slot, out) {
      out.arr = stock;
      out.off = slot * G;
      out.core = true;
    },
    slotProduced: (slot, g) => produced[slot * G + g],
    slotUsed: (slot, g) => used[slot * G + g],
    slotHasPort: (slot) => slot === 0 || slot === 4,
    grid: () => grid,
    ideasMask: () => 0,
    bookToll(p, v) {
      tolls.set(p, (tolls.get(p) ?? 0) + v);
    },
    bookTransitTax(p, _g, value) {
      transit.set(p, (transit.get(p) ?? 0) + value * 0.05);
    },
    transitTaxRate: () => 0.05,
  };
  const events: EconEvent[] = [];
  const net = createFeiraNet(host, events);
  return { net, host, stock, realms, wars, key, tolls, transit, events };
}

function run(w: ReturnType<typeof makeWorld>, from: number, days: number): number {
  for (let d = from; d < from + days; d++) w.net.daily(d);
  return from + days;
}

console.log("Teia de Comércio (SIM-WEB)");
const A = makeWorld();
let day = run(A, 0, 90);
const nodeOf = (sid: number) => A.net.nodeBySeat(sid);
const [fa, fb, fc, fd, fe] = [1, 2, 3, 4, 5].map(nodeOf);
const lm = A.net.lastMonth();
console.log(`  teia: ${lm.nodes} feiras · ${lm.edges} ligações · fluxos ${lm.flows} (vários saltos ${lm.multiHop}) · trânsito ${lm.transit.toFixed(1)} · pedágios ${lm.tolls.toFixed(2)} · centros ${lm.hubs}`);
check(lm.nodes === 5 && fa > 0 && fb > 0 && fc > 0 && fd > 0 && fe > 0, "cada reino de detalhe tem a sua feira (sede = capital)");
const tv = A.net.teiaView(1)!;
const edge = (a: number, b: number) => tv.edges.find((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
check(!!edge(fa, fb) && !!edge(fb, fc) && !edge(fa, fc), "A–B e B–C por terra; A–C longe demais para uma ligação direta");
check(edge(fa, fe)?.mode === "mar" && !edge(fb, fe), "a ilha E só se liga por mar (porto de A)");
check(A.net.pathKm(fa, fc) > 0 && A.net.pathNodes(fa, fc, []).length === 3 && A.net.pathNodes(fa, fc, [])[1] === fb, "caminho mais barato A → B → C");
const vb = A.net.view(fb)!;
const vd = A.net.view(fd)!;
check(lm.multiHop > 0 && (vb.throughput ?? 0) > 0, `A vende a C passando por B (B: ${vb.throughput?.toFixed(1)} un. em trânsito)`);
check((vb.tollIncome ?? 0) > 0 && (A.tolls.get(2) ?? 0) > 0, `B recebe pedágio (${(A.tolls.get(2) ?? 0).toFixed(2)} moedas) e imposto de trânsito`);
check((vd.throughput ?? 0) > 0, `congestionamento em A–B desvia parte por D (D: ${vd.throughput?.toFixed(1)} un.)`);
check(A.net.flows().some((f) => f.kind === "mar" && f.qty > 0), "E é abastecida por mar");
const va = A.net.view(fa)!;
const base = 9 + TOWNS[0].pop * 0.0016;
check((va.variety ?? 0) >= 3 && Math.abs((va.merchantCap ?? 0) - base * varietyMul(va.variety ?? 0)) < 1e-2 * base, `variedade ${va.variety} → mercadores ${va.merchantCap?.toFixed(0)}/mês`);
{
  const V = makeWorld();
  run(V, 0, 30);
  const before = V.net.view(V.net.nodeBySeat(1))!.merchantCap ?? 0;
  for (let g = 0; g < 12; g++) V.stock[g] = Math.max(V.stock[g], 5000);
  run(V, 30, 30);
  const vv = V.net.view(V.net.nodeBySeat(1))!;
  check((vv.merchantCap ?? 0) > before * 1.2, `mais variedade (${vv.variety} bens) → mais mercadores (${before.toFixed(0)} → ${(vv.merchantCap ?? 0).toFixed(0)})`);
}
check(varietyMul(6) === 1 && Math.abs(varietyMul(12) - 1.42) < 1e-9 && varietyMul(40) === 2.2, "variedade: +7 % por bem além de 6, até ×2,2");
check(tv.ownIds.length === 1 && tv.ownIds[0] === fa && tv.ownKm.length === tv.nodes.length && tv.ownKm[fc - 1] > 0, "teiaView: feiras próprias e km pela teia");
check(A.net.teiaView(1) === null && A.net.teiaView(2) !== null, "teiaView só reenvia quando muda (versão ou observador)");
const hubs = A.net.teiaView(1, true)!.nodes.filter((x) => x.hubTier > 0);
check(hubs.length > 0 && A.events.some((e) => e.type === "feiraHub"), `centros comerciais surgem (${hubs.map((h) => h.name).join(", ")})`);

// ---- codec: save → load reproduces the checksum and the following months ----
let magicAt = -1;
class TailSpy extends BufferWriter {
  i32(v: number): void {
    if (v === TEIA_TAIL_MAGIC && magicAt < 0) magicAt = this.length;
    super.i32(v);
  }
}
const w = new TailSpy();
A.net.save(w);
const buf = w.finish();
const B = makeWorld();
B.stock.set(A.stock);
for (let i = 0; i < A.realms.length; i++) {
  B.realms[i].price.set(A.realms[i].price);
  B.realms[i].comCur = A.realms[i].comCur;
}
B.net.load(new BufferReader(buf), B.realms);
check(B.net.checksum(7) === A.net.checksum(7), "save/load mantém o checksum da teia");
const w2 = new BufferWriter();
B.net.save(w2);
const buf2 = w2.finish();
check(buf2.byteLength === buf.byteLength && new Uint8Array(buf2).every((v, i) => v === new Uint8Array(buf)[i]), "save → load → save é idêntico byte a byte");

// ---- war A–B: the edge closes, trade reroutes through D ----
A.wars.add(A.key(1, 2));
B.wars.add(B.key(1, 2));
const ev0 = A.events.length;
const dayW = day;
day = run(A, day, 60);
run(B, dayW, 60);
check(B.net.checksum(11) === A.net.checksum(11), "a cópia carregada segue idêntica por mais 2 meses");
const tv2 = A.net.teiaView(1, true)!;
check(edge(fa, fb) !== undefined && tv2.edges.find((e) => (e.a === fa && e.b === fb) || (e.a === fb && e.b === fa))?.open === false, "guerra A–B fecha a ligação");
check(A.events.slice(ev0).some((e) => e.type === "routeClosed"), "evento de rota fechada");
const p2 = A.net.pathNodes(fa, fc, []);
check(p2.length >= 3 && p2.indexOf(fb) < 0, `o caminho A → C desvia (${p2.map((f) => A.net.nameOf(f)).join(" → ")})`);
check((A.net.view(fd)!.throughput ?? 0) > 4 * (A.net.view(fb)!.throughput ?? 0), `o comércio de A passa por D (D ${(A.net.view(fd)!.throughput ?? 0).toFixed(1)} un., B ${(A.net.view(fb)!.throughput ?? 0).toFixed(1)} un. só de desvios)`);

// ---- a save without the TEIA tail (pre-Teia) rebuilds the web on the next slot 0 ----
const legacy = buf.slice(0, magicAt);
const L = makeWorld();
L.net.load(new BufferReader(legacy), L.realms);
check(L.net.lastMonth().edges === 0, "save sem cauda: teia vazia até a reconstrução");
let d0 = dayW;
while (d0 % 30 !== 0) L.net.daily(d0++);
L.net.daily(d0);
check(L.net.lastMonth().edges > 0 && L.net.count === 5, "…e refeita no próximo dia de slot 0");

// ---- perf: one year of daily steps ----
{
  const P = makeWorld();
  const t0 = performance.now();
  run(P, 0, 360);
  const ms = (performance.now() - t0) / 360;
  console.log(`  custo: ${ms.toFixed(4)} ms/dia (5 feiras)`);
}

console.log(fails === 0 ? "selftest-teia: OK" : `selftest-teia: ${fails} FALHA(S)`);
if (fails > 0) process.exit(1);
