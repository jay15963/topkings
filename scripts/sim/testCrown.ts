/**
 * Crown unit test with a fake world (docs/M2-SPEC.md §2.8, §2.11, §3.1): dynasty founding + house
 * name, succession, "Seguir o herdeiro", heir followed on the realm's death, "Fim da linhagem",
 * order validation (actor, neighbours, truce, bands), peace offers both ways, AI answers, forced
 * capitulation, truces, codec round trip (save → load → save = same bytes, same checksum).
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/testCrown.ts
 */
import { createCrown } from "../../src/game/sim/crown";
import { BufferReader, BufferWriter } from "../../src/game/sim/save/codec";
import {
  SIM_CELLS,
  SIM_W,
  type ArmyInfo,
  type ChronicleEvent,
  type CrownContext,
  type Order,
  type PolityInfo,
  type PolityStage,
  type SettlementView,
  type SocietyBridge,
  type WarApi,
} from "../../src/game/sim/types";

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) failures++;
};

// ---- a tiny fake world: polities on a strip of cells ----
interface FakePol {
  id: number;
  lineage: number;
  parent: number;
  stage: PolityStage;
  pop: number;
  alive: boolean;
  born: number;
  birth: PolityInfo["birth"];
  culture: number;
  legitimacy: number;
}
const pols = new Map<number, FakePol>();
const addPol = (p: Partial<FakePol> & { id: number }) =>
  pols.set(p.id, { lineage: p.id, parent: 0, stage: "kingdom", pop: 50000, alive: true, born: -40000, birth: "tribalUnion", culture: p.id, legitimacy: 60, ...p });
const owner = new Uint16Array(SIM_CELLS);
/** Polity p owns columns [x0, x1) of row 200. */
const paint = (p: number, x0: number, x1: number) => {
  for (let x = x0; x < x1; x++) owner[200 * SIM_W + x] = p;
};
const events: Omit<ChronicleEvent, "id">[] = [];
let endWarCalls: { war: number; terms: string; winners: readonly number[] }[] = [];
let score = 0;

const info = (p: FakePol): PolityInfo =>
  ({
    id: p.id,
    parentId: p.parent,
    lineageId: p.lineage,
    cultureId: p.culture,
    stage: p.stage,
    birth: p.birth,
    bornDay: p.born,
    name: `Reino de P${p.id}`,
    shortName: `P${p.id}`,
    capitalId: p.id * 10,
    capitalLon: p.id,
    capitalLat: 10,
    pop: p.pop,
    settlements: 3,
    legitimacy: p.legitimacy,
  }) as unknown as PolityInfo;

const bridge: SocietyBridge = {
  settlement: (id): SettlementView | null => {
    const p = pols.get(Math.floor(id / 10));
    return p && p.alive ? { id, cell: 200 * SIM_W + p.id * 4, lon: p.id, lat: 10, stage: 1, pop: 1000, polityId: p.id, cultureId: p.culture, flags: 0, name: `S${id}`, loyalty: 50, capacity: 2000 } : null;
  },
  settlementsOf: (p) => (pols.get(p)?.alive ? [p * 10] : []),
  settlementAt: () => 0,
  capitalOf: (p) => (pols.get(p)?.alive ? p * 10 : 0),
  isAlive: (p) => !!pols.get(p)?.alive,
  stageOf: (p) => (pols.get(p)?.alive ? (pols.get(p) as FakePol).stage : null),
  transferSettlement: () => {},
  addPop: () => {},
  addLoyalty: () => {},
  addLegitimacy: () => {},
  spendLume: () => true,
  foundSettlement: () => 0,
  setCampTarget: () => {},
  setPlayerControlled: () => {},
  setWarsEnabled: () => {},
  abstractConquest: () => false,
  emitEvent: (e) => {
    events.push(e);
    return events.length;
  },
  pushTransfer: () => {},
  placeName: () => "Vau Cinzento",
  word: (p, seed) => ["Ithra", "Venn", "Karu", "Toma", "Sel"][(p + (seed >>> 0)) % 5],
};
const noRoute = { ok: false, points: [], pointKm: [], segments: [], totalKm: 0, etaDays: -1, arriveDay: -1 };
const war: WarApi = {
  init() {},
  daily() {},
  afterInfluence() {},
  monthly() {},
  yearly() {},
  applyOrder: (o: Order) => (o.kind === "declareWar" ? { ok: true } : { ok: false, reason: "notImplemented" }),
  plan: () => noRoute,
  endWar: (w, terms, winners) => {
    endWarCalls.push({ war: w, terms, winners });
  },
  warScore: () => score,
  armies: (): ArmyInfo[] => [],
  drainRoutes: () => [],
  battles: () => [],
  sieges: () => [],
  occupation: new Uint16Array(SIM_CELLS),
  occupationRev: 0,
  economy: () => null,
  drainAlerts: () => [],
  checksum: (h) => h,
};
let worldDay = 0;
const ctx = {
  world: { seed: 1234, seedText: "TEST", grid: { h: 512, fertility: new Float32Array(SIM_CELLS), playable: new Uint8Array(SIM_CELLS), land: new Uint8Array(SIM_CELLS) }, get day() { return worldDay; } },
  field: { owner },
  society: {
    polities: () => [...pols.values()].filter((p) => p.alive).map(info),
    polityDetail: (id: number) => (pols.get(id) ? { polity: info(pols.get(id) as FakePol) } : null),
    lineageOf: (id: number) => pols.get(id)?.lineage ?? 0,
  },
  bridge,
  war,
} as unknown as CrownContext;

// Realms: 1 (the player's, lineage 1), 2 and 3 neighbours, 4 far away; 5 a band.
addPol({ id: 1, stage: "chiefdom", pop: 30000 });
addPol({ id: 2, pop: 80000 });
addPol({ id: 3, pop: 40000 });
addPol({ id: 4 });
addPol({ id: 5, stage: "band", pop: 800 });
paint(1, 10, 20);
paint(2, 20, 30);
paint(3, 30, 40);
for (let x = 10; x < 20; x++) owner[201 * SIM_W + x] = 3; // realm 3 also borders realm 1 (south)
paint(4, 100, 110);
paint(5, 9, 10);

const crown = createCrown(ctx);
const player = (o: Order, beforeDay: number) => crown.submit({ seq: 1, order: o }, beforeDay);

console.log("dynasty");
check(player({ kind: "nameHouse", polityId: 1, index: 0 }, 0).reason === "noDynasty", "orders before a dynasty → noDynasty");
check(player({ kind: "foundDynasty", polityId: 1 }, 0).ok, "foundDynasty");
check(player({ kind: "foundDynasty", polityId: 2 }, 0).reason === "invalid", "a second foundDynasty is refused");
const d0 = crown.dynasty();
check(d0?.status === "choosing" && d0.houseCandidates.length === 3, `choosing, 3 house candidates (${d0?.houseCandidates.join(", ")})`);
check(player({ kind: "nameHouse", polityId: 2, index: 0 }, 1).reason === "notYours", "another realm's order → notYours");
check(player({ kind: "nameHouse", polityId: 1, index: 7 }, 1).reason === "invalid", "bad house index → invalid");
check(player({ kind: "nameHouse", polityId: 1, index: 1 }, 1).ok, "nameHouse");
const d1 = crown.dynasty();
check(d1?.status === "ruling" && !!d1.ruler && d1.houseName === d0?.houseCandidates[1], `ruling: ${d1?.houseName}, ruler ${d1?.ruler?.name}, heir ${d1?.heirName}`);
check(events.some((e) => e.type === "dynastyFounded"), "Chronicle dynastyFounded");

console.log("succession");
let rulers = d1?.rulers ?? 0;
for (let y = 1; y <= 200 && (crown.dynasty()?.rulers ?? 0) < rulers + 3; y++) {
  worldDay = y * 365;
  crown.yearly(worldDay);
}
const d2 = crown.dynasty();
check((d2?.rulers ?? 0) >= rulers + 3, `rulers die and heirs are crowned (${d2?.rulers} rulers, now ${d2?.ruler?.name})`);
check(events.filter((e) => e.type === "rulerDied").length >= 3 && events.some((e) => e.type === "rulerCrowned" && e.category === "succession"), "rulerDied / rulerCrowned events (succession)");
rulers = d2?.rulers ?? 0;

console.log("diplomacy validation");
const day = worldDay + 10;
check(player({ kind: "declareWar", polityId: 1, targetId: 4 }, day).reason === "notNeighbour", "far realm → notNeighbour");
check(player({ kind: "declareWar", polityId: 1, targetId: 5 }, day).reason === "invalid", "a band → invalid (bands do not make war)");
const dw = player({ kind: "declareWar", polityId: 1, targetId: 2 }, day);
check(dw.ok && !!dw.createdId, "declareWar on a neighbour");
const warId = dw.createdId as number;
check(crown.atWar(1, 2) && crown.warBetween(2, 1) === warId && crown.warsOf(1) === 1 && crown.warMode(warId) === "real", "atWar / warBetween / warsOf / real mode (player belligerent)");
check(player({ kind: "declareWar", polityId: 1, targetId: 2 }, day).reason === "alreadyAtWar", "again → alreadyAtWar");
check(events.some((e) => e.type === "warDeclared" && e.importance === 3), "warDeclared importance 3");

console.log("peace");
const op = player({ kind: "offerPeace", polityId: 1, warId, terms: "white" }, day);
check(op.ok, "player offers white peace");
check(player({ kind: "offerPeace", polityId: 1, warId, terms: "white" }, day).reason === "busy", "a second pending offer → busy");
score = 10;
worldDay = day + 40;
crown.monthly(worldDay);
check(!crown.atWar(1, 2) && endWarCalls.length === 1 && endWarCalls[0].terms === "white", "AI accepted white peace (|score| < 25) next month; war.endWar called");
check(player({ kind: "declareWar", polityId: 1, targetId: 2 }, worldDay + 1).reason === "cooldown", "truce → cooldown");
check(crown.weariness(1) > 0, `weariness tracked (${crown.weariness(1).toFixed(2)})`);

// AI declares on the player (through the AI path), offers cede when winning; capitulation.
const dw3 = player({ kind: "declareWar", polityId: 1, targetId: 3 }, worldDay + 2);
check(dw3.ok, "declareWar on realm 3");
const w3 = dw3.createdId as number;
score = 95; // attackers (the player) far ahead
endWarCalls = [];
let d = worldDay + 3;
for (let m = 0; m < 26 && crown.atWar(1, 3); m++) {
  d += 30;
  worldDay = d;
  crown.monthly(d);
}
check(!crown.atWar(1, 3) && endWarCalls[0]?.terms === "cede" && endWarCalls[0].winners[0] === 1, `forced capitulation after 2 years ≥ 90 (cede to the winner)`);
void w3;

console.log("heir and extinction");
// A daughter of the player's realm is born by secession → "Seguir o herdeiro?".
addPol({ id: 6, lineage: 1, parent: 1, birth: "secession", born: d, pop: 90000 });
paint(6, 40, 45);
worldDay = d + 365;
crown.yearly(worldDay);
const d3 = crown.dynasty() as unknown as { heirChoices: number[] };
check(d3.heirChoices?.includes(6), `split offers the heir choice (${JSON.stringify(d3.heirChoices)})`);
check(crown.takeDecisionHalt(), "a decision halt is raised");
check(player({ kind: "followHeir", polityId: 1, toPolityId: 4 }, worldDay + 1).reason === "invalid", "followHeir to a realm not offered → invalid");
check(player({ kind: "followHeir", polityId: 1, toPolityId: 6 }, worldDay + 1).ok && crown.playerPolity === 6, "followHeir → the dynasty rules realm 6");
// Realm 6 dies; realm 1 (same lineage) is still alive → the house moves there.
(pols.get(6) as FakePol).alive = false;
crown.daily(worldDay + 2);
check(crown.playerPolity === 1 && events.some((e) => e.type === "heirFollowed"), "realm died → dynasty follows the largest living polity of the lineage");
(pols.get(1) as FakePol).alive = false;
crown.daily(worldDay + 3);
check(crown.dynasty()?.status === "extinct" && crown.playerPolity === 0 && events.some((e) => e.type === "lineageExtinct"), "no polity left → Fim da linhagem (extinct)");

console.log("codec");
const w1 = new BufferWriter();
crown.codec.save(w1);
const bytes1 = new Uint8Array(w1.finish());
const sum1 = crown.checksum(0x811c9dc5);
const crown2 = createCrown(ctx);
crown2.codec.load(new BufferReader(bytes1.slice().buffer));
const w2 = new BufferWriter();
crown2.codec.save(w2);
const bytes2 = new Uint8Array(w2.finish());
check(bytes1.length === bytes2.length && bytes1.every((v, i) => v === bytes2[i]), `save → load → save: identical bytes (${bytes1.length} B)`);
check(crown2.checksum(0x811c9dc5) === sum1, "same checksum after load");

console.log("spectator");
const crown3 = createCrown(ctx);
for (let y = 0; y < 5; y++) {
  crown3.daily(y * 365);
  crown3.monthly(y * 365);
  crown3.yearly(y * 365);
}
check(crown3.checksum(12345) === 12345 && crown3.wars().length === 0, "no dynasty: nothing runs, checksum untouched (M1 bit-identical)");

console.log("band camp (moveCamp goes through sim-war's terrain checks)");
const campOrders: Order[] = [];
war.applyOrder = (o: Order) => {
  if (o.kind !== "moveCamp") return o.kind === "declareWar" ? { ok: true } : { ok: false, reason: "notImplemented" };
  campOrders.push(o);
  return o.toLon > 100 ? { ok: false, reason: "openSea" } : { ok: true };
};
(pols.get(1) as FakePol).alive = true;
const crown4 = createCrown(ctx);
const band = (o: Order) => crown4.submit({ seq: 1, order: o }, 1);
check(band({ kind: "foundDynasty", polityId: 5 }).ok && band({ kind: "nameHouse", polityId: 5, index: 0 }).ok, "a dynasty on the band (realm 5)");
check(band({ kind: "moveCamp", polityId: 5, settlementId: 50, toLon: 5.5, toLat: 10 }).ok && campOrders.length === 1, "moveCamp on land → routed to war.applyOrder, ok");
check(band({ kind: "moveCamp", polityId: 5, settlementId: 50, toLon: 150, toLat: 10 }).reason === "openSea" && campOrders.length === 2, "moveCamp out at sea → war's reason (openSea) comes back");
check(band({ kind: "moveCamp", polityId: 5, settlementId: 50, toLon: NaN, toLat: 10 }).reason === "invalid" && campOrders.length === 2, "non-finite target → invalid before reaching war");
check(band({ kind: "moveCamp", polityId: 5, settlementId: 10, toLon: 5.5, toLat: 10 }).reason === "invalid" && campOrders.length === 2, "another realm's settlement → invalid");

console.log(failures ? `\n${failures} FAILED` : "\nall crown checks passed");
if (failures) process.exitCode = 1;
