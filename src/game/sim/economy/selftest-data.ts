/**
 * econ-data selftest (docs/M4-SPEC.md §2–3):
 *   node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-data.ts [seed]
 * Checks the catalog (30 goods, every good has a source and a sink, every method's Idea exists,
 * baskets resolve), generates the deposits on the real grid twice (determinism), prints counts per
 * good, sample area potentials of real places, reveal/Saara/depletion behaviour and codec round trip.
 * Node-only (imports the fs data source); never bundled.
 */
import { fsDataSource } from "../../../../scripts/sim/fsSource";
import { mixSeed } from "../../core/names";
import { IDEAS } from "../ideas/catalog";
import { loadSimGrid } from "../world";
import {
  BUILDINGS, GOODS, NEEDS, NEED_INDEX, STRATA, ARMY_RATION, RECRUIT_COST, IDEA_BOOSTS, SURVIVAL_COST_BASE,
  bestMethod, buildingByKey, ideaBit, ideaBonusFor, methodsMaskFor, UNLOCKS_BY_IDEA,
} from "./catalog";
import {
  areaPotentials, cellAt, createDepositState, DEPOSIT_GOODS, DEPOSIT_REGIONS, depositRegion, depositActive, depositRevealed, depositStateChecksum, depositsNear,
  extractDeposit, generateDeposits, loadDepositState, saveDepositState,
} from "./deposits";
import { AREA_POTENTIAL, GOOD, GOOD_COUNT } from "./types";

let fails = 0;
const check = (ok: boolean, msg: string) => {
  if (!ok) {
    fails++;
    console.log(`  FALHA: ${msg}`);
  }
};

// ---- Catalog ---------------------------------------------------------------------------------
console.log("== Catálogo");
check(GOODS.length === GOOD_COUNT, `GOODS = ${GOODS.length}`);
GOODS.forEach((g, k) => check(g.id === k && GOOD[g.key] === k, `good id ${g.key}`));
const ideaKeys = new Set(IDEAS.map((d) => d.key));
const produced = new Set<number>();
const consumed = new Set<number>();
const DEP_GOODS = new Set<number>();
let methods = 0;
for (const b of BUILDINGS) {
  check(b.idea == null || ideaKeys.has(b.idea), `${b.key}: Ideia ${b.idea}`);
  check(b.methods.length >= 1 && b.methods.length <= 4, `${b.key}: ${b.methods.length} métodos`);
  if (b.source?.type === "deposit") b.source.goods.forEach((g) => DEP_GOODS.add(g));
  for (const g of b.cost.goods) consumed.add(g.good);
  b.methods.forEach((m) => {
    methods++;
    check(m.idea == null || ideaKeys.has(m.idea), `${b.key}.${m.key}: Ideia ${m.idea}`);
    check(m.workers.some((w) => w > 0), `${b.key}.${m.key}: sem trabalhadores`);
    for (const x of m.inputs) {
      consumed.add(x.good);
      x.alt?.forEach((a) => consumed.add(a));
    }
    if (m.tools > 0) consumed.add(GOOD.ferramentas);
    for (const y of m.outputs) {
      if (y.good === -1) {
        check(b.source?.type === "deposit", `${b.key}.${m.key}: saída −1 sem jazida`);
        b.source?.type === "deposit" && b.source.goods.forEach((g) => produced.add(g));
      } else produced.add(y.good);
    }
    if (b.kind === "instituicao") check(!!m.institution, `${b.key}.${m.key}: instituição sem efeito`);
    else check(m.outputs.length > 0, `${b.key}.${m.key}: sem saída`);
  });
}
for (const s of STRATA) for (const tier of Object.values(s.baskets)) for (const l of tier) {
  check(NEED_INDEX[l.need] !== undefined, `cesta ${s.key}: necessidade ${l.need}`);
  NEEDS[NEED_INDEX[l.need]]?.goods.forEach((o) => consumed.add(o.good));
}
ARMY_RATION.forEach((r) => consumed.add(r.good));
RECRUIT_COST.forEach((r) => consumed.add(r.good));
consumed.add(GOOD.ouro); // Tesouro/cunhagem (Mercado), also an input
for (const g of GOODS) {
  check(produced.has(g.id), `${g.name}: ninguém produz`);
  check(consumed.has(g.id), `${g.name}: sem destino (sink)`);
  check(g.sinks.length > 0, `${g.name}: sinks vazio`);
}
for (const bo of IDEA_BOOSTS) check(ideaKeys.has(bo.idea) && (!bo.building || !!buildingByKey(bo.building)), `boost ${bo.idea}/${bo.building}`);
const kinds = { extracao: 0, oficina: 0, instituicao: 0 };
BUILDINGS.forEach((b) => kinds[b.kind]++);
console.log(`  ${GOODS.length} bens · ${BUILDINGS.length} construções (${kinds.extracao} extração, ${kinds.oficina} oficinas, ${kinds.instituicao} instituições) · ${methods} métodos · ${IDEA_BOOSTS.length} bônus de Ideia`);
console.log(`  cesta de sobrevivência a preço base (moedas/1000/mês): ${SURVIVAL_COST_BASE.map((v) => v.toFixed(2)).join(" / ")}`);
// Ideas → methods: a realm with nothing vs. with Metalurgia+Ferro+Bronze+Cobre.
const bits = (...keys: string[]) => keys.reduce((m, k) => m | (1 << ideaBit(k)), 0);
const ferraria = buildingByKey("ferraria")!.id;
const mina = buildingByKey("mina")!.id;
console.log(`  ferraria sem Ideias: máscara ${methodsMaskFor(ferraria, 0).toString(2)} melhor=${bestMethod(ferraria, 0)}`);
const late = bits("cobre", "bronze", "metalurgia", "ferro", "geomancia");
console.log(`  ferraria c/ cobre+bronze+metalurgia+ferro: máscara ${methodsMaskFor(ferraria, late).toString(2)} melhor=${BUILDINGS[ferraria].methods[bestMethod(ferraria, late)].name} bônus +${(ideaBonusFor(ferraria, late) * 100).toFixed(0)}%`);
console.log(`  mina bônus antes/depois do Silêncio: +${(ideaBonusFor(mina, late) * 100).toFixed(0)}% / +${(ideaBonusFor(mina, late, true) * 100).toFixed(0)}%`);
check(methodsMaskFor(ferraria, 0) === 1 && methodsMaskFor(ferraria, late) === 0b1111, "máscara da ferraria");
const pedreira = buildingByKey("pedreira")!.id;
check(methodsMaskFor(pedreira, late, true) === 0b001, "Pedra talhada some depois do Silêncio");
const metalBit = ideaBit("metalurgia");
console.log(`  Metalurgia libera: ${UNLOCKS_BY_IDEA[metalBit].map((u) => `${BUILDINGS[u.building].name}/${BUILDINGS[u.building].methods[u.method].name}`).join(", ")}`);

// ---- Deposits --------------------------------------------------------------------------------
// Numeric seed, or a world seed text ("A7F3" → same master seed as the Simulation's worldSeedOf).
const seedArg = process.argv[2] ?? "1337";
const seed = /^\d+$/.test(seedArg) ? Number(seedArg) : mixSeed("topkings-mundo", seedArg.trim().toUpperCase());
console.log(`\n== Jazidas (seed ${seed})`);
const grid = await loadSimGrid(fsDataSource());
const t0 = performance.now();
const deps = generateDeposits(grid, seed);
const ms = performance.now() - t0;
const deps2 = generateDeposits(grid, seed);
const other = generateDeposits(grid, seed + 1);
const sig = (d: typeof deps) => JSON.stringify(d.map((x) => [x.good, x.cell, x.richness, x.reserve]));
check(sig(deps) === sig(deps2), "determinismo: mesma seed → mesmas jazidas");
check(sig(deps) !== sig(other), "seed diferente → jazidas diferentes");
console.log(`  ${deps.length} jazidas em ${ms.toFixed(0)} ms · determinismo ${sig(deps) === sig(deps2) ? "OK" : "FALHOU"} · seed+1 difere: ${sig(deps) !== sig(other)}`);
const byGood = new Map<number, typeof deps>();
for (const d of deps) {
  if (!byGood.has(d.good)) byGood.set(d.good, []);
  byGood.get(d.good)!.push(d);
}
for (const [g, list] of [...byGood].sort((a, b) => a[0] - b[0])) {
  const meanR = list.reduce((s, d) => s + d.richness, 0) / list.length;
  const lats = list.map((d) => d.lat);
  const sample = list.slice(0, 3).map((d) => `(${d.lat.toFixed(1)},${d.lon.toFixed(1)})`).join(" ");
  console.log(`  ${GOODS[g].name.padEnd(14)} ${String(list.length).padStart(4)}  riqueza média ${meanR.toFixed(2)}  lat ${Math.min(...lats).toFixed(0)}..${Math.max(...lats).toFixed(0)}  revela: ${list[0].revealIdea ?? "—"}  ex. ${sample}`);
  check(DEP_GOODS.has(g), `${GOODS[g].name}: jazida sem construção`);
}
{
  // Per-region table (rows = regions, columns = goods with deposits).
  const cols = DEPOSIT_GOODS;
  const tab = DEPOSIT_REGIONS.map(() => new Array<number>(cols.length + 1).fill(0));
  for (const d of deps) {
    const row = tab[depositRegion(d.lon, d.lat)];
    row[cols.indexOf(d.good)]++;
    row[cols.length]++;
  }
  console.log(`\n  ${"região".padEnd(19)}${cols.map((g) => GOODS[g].name.slice(0, 6).padStart(7)).join("")}  total`);
  DEPOSIT_REGIONS.forEach((name, k) => console.log(`  ${name.padEnd(19)}${tab[k].slice(0, cols.length).map((v) => String(v).padStart(7)).join("")}  ${String(tab[k][cols.length]).padStart(5)}`));
}
for (const g of DEP_GOODS) check((byGood.get(g)?.length ?? 0) > 0, `${GOODS[g].name}: nenhuma jazida`);
check(new Set(deps.map((d) => d.cell)).size === deps.length, "uma jazida por célula");
const tin = byGood.get(GOOD.estanho) ?? [];
check(tin.length === 8, `estanho = ${tin.length} (esperado 8)`);
const sahara = deps.filter((d) => d.needsGreen > 0);
console.log(`  Saara Verde: ${sahara.length} manadas · ativas com verde 0.8: ${sahara.filter((d) => depositActive(d, 0.8)).length} · com verde 0.2: ${sahara.filter((d) => depositActive(d, 0.2)).length}`);
check(sahara.length === 6, "6 jazidas do Saara Verde");
// Reveal: iron hidden without Metalurgia.
const iron = byGood.get(GOOD.ferro) ?? [];
check(!depositRevealed(iron[0], 0, metalBit) && depositRevealed(iron[0], 1 << metalBit, metalBit), "ferro só com Metalurgia");
// Near real places.
const near = new Int32Array(64);
const places: [string, number, number][] = [
  ["Cornualha", -5.0, 50.3], ["Chipre", 33.0, 35.0], ["Sinai", 33.8, 29.5], ["Iêmen", 47.5, 15.5], ["Bengala", 89.5, 23.5],
  ["Nilo (Mênfis)", 31.2, 29.9], ["Mesopotâmia", 44.4, 33.0], ["Estepe pôntica", 35.0, 47.5], ["Yangtzé", 114, 30.6], ["Andes", -66, -18],
];
const areaOut = new Uint8Array(7);
const AP = Object.keys(AREA_POTENTIAL);
console.log("\n== Lugares reais (jazidas a ≤ 150 km e potenciais de área de uma Cidade)");
for (const [name, lon, lat] of places) {
  const n = depositsNear(deps, lon, lat, 150, near);
  const goods = [...near.slice(0, Math.min(n, near.length))].map((id) => GOODS[deps[id].good].name);
  areaPotentials(grid, cellAt(lon, lat), 3, 0, areaOut, 0);
  console.log(`  ${name.padEnd(15)} jazidas: ${goods.join(", ") || "—"} | ${AP.map((k, i) => `${k} ${areaOut[i]}`).join(" ")}`);
}
const s0 = new Uint8Array(7);
const s1 = new Uint8Array(7);
areaPotentials(grid, cellAt(10, 25), 2, 0, s0, 0);
areaPotentials(grid, cellAt(10, 25), 2, 1, s1, 0);
console.log(`  Saara (25N,10E) seco vs. verde: pasto ${s0[1]}→${s1[1]} campos ${s0[0]}→${s1[0]}`);
check(s1[1] >= s0[1] && s1[0] > s0[0], "Saara Verde aumenta pasto/campos");

// ---- Depletion + codec -----------------------------------------------------------------------
const st = createDepositState(deps);
const mineDep = (byGood.get(GOOD.cobre) ?? [])[0];
let got = 0;
for (let k = 0; k < 10000 && !st.exhausted[mineDep.id]; k++) got += extractDeposit(st, mineDep.id, 7);
check(st.exhausted[mineDep.id] === 1 && Math.abs(got - mineDep.reserve) < 1e-3, "mina se esgota");
check(extractDeposit(st, (byGood.get(GOOD.sal) ?? [])[0].id, 5) === 5, "salina é renovável");
console.log(`\n== Esgotamento: mina de cobre (${mineDep.reserve} un.) esgotou após extrair ${got.toFixed(0)}`);
const bytes: number[] = [];
const arrs: unknown[] = [];
const w = { u8: (v: number) => bytes.push(v), u16: (v: number) => bytes.push(v), i32: (v: number) => bytes.push(v), f32: (v: number) => bytes.push(v), f64: (v: number) => bytes.push(v), str: () => {}, array: (a: Float32Array | Uint8Array) => arrs.push(a.slice()) };
saveDepositState(st, w as never);
const st2 = createDepositState(deps);
let bi = 0;
let ai = 0;
const r = { i32: () => bytes[bi++], arrayInto: (into: Float32Array | Uint8Array) => into.set(arrs[ai++] as never) };
loadDepositState(st2, r as never);
check(depositStateChecksum(st) === depositStateChecksum(st2) && depositStateChecksum(st) !== depositStateChecksum(createDepositState(deps)), "codec das reservas");
console.log(`  checksum reservas ${depositStateChecksum(st).toString(16)} = após load ${depositStateChecksum(st2).toString(16)}`);

console.log(fails === 0 ? "\nSELFTEST econ-data OK" : `\nSELFTEST econ-data: ${fails} falha(s)`);
process.exit(fails === 0 ? 0 : 1);
