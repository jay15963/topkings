/** navy-core unit probe: fake host, two hostile fleets meet; red upkeep sinks ships. */
import { NavyEngine, type NavyHost } from "../../src/game/sim/war/naval";

const alerts: string[] = [];
const host: NavyHost = {
  seed: 1234,
  coastKmAt: (lon, lat) => (lat < 0 ? -120 : -20),
  isWater: () => true,
  hostile: (a, b) => a !== b,
  budgetTier: (p) => (p === 3 ? "red" : "green"),
  budgetLevel: () => 0.6,
  unitUnlocked: () => true,
  spendRiqueza: () => true,
  spendManpower: () => true,
  book: () => {},
  town: (sid) => ({ id: sid, polity: sid, lon: sid * 2 - 2, lat: sid * 10, cell: 0, stage: 3, name: `T${sid}` }),
  townsOf: (p) => [p],
  townNear: () => 0,
  shortName: (p) => `R${p}`,
  takeFromHost: () => null,
  hostBoardable: () => null,
  landHost: () => true,
  mayLand: () => true,
  forHostsNear: () => {},
  alert: (p, t) => alerts.push(`${p}: ${t}`),
  revealAround: () => {},
};
const n = new NavyEngine(host);
for (const [p, k] of [[1, "gale"], [1, "gale"], [2, "barcoRemo"], [2, "galeGrande"], [3, "barcaCarga"], [3, "barcaCarga"]] as const) n.applyOrder({ kind: "buildShip", polityId: p, settlementId: p, shipKind: k }, 0);
for (let d = 0; d < 130; d++) n.daily(d);
console.log("fleets", n.S.fleets.map((f) => `${f.id}:${f.polity}:${f.ships.length}`).join(" "));
const [a, b, c] = n.S.fleets;
a.lon = 2; a.lat = 2; b.lon = 2.1; b.lat = 2; b.port = 0; a.port = 0;
c.lon = 10; c.lat = -5;
c.cargo.push({ units: [{ id: 1, k: 0, men: 1000, wounded: 0, maxMen: 1000, home: 3 }], quality: 1, name: "Hoste", kind: 0 });
for (let d = 130; d < 400; d++) {
  n.daily(d);
  if (d % 30 === 0) n.monthly(d);
}
for (const f of n.S.fleets) console.log(n.fleetInfo(f, 400));
console.log(alerts.slice(-12).join("\n"));
