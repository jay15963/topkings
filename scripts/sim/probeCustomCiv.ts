/**
 * "Criar civilização" probe (M5 Passada B, create-civ): founds a dynasty, sends `customCiv`, names
 * the house and checks names, colour, flag and culture after a few years.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeCustomCiv.ts --seed A7F3
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { fsDataSource } from "./fsSource";

const args = process.argv.slice(2);
const i = args.indexOf("--seed");
const seed = i >= 0 ? args[i + 1] : "A7F3";
const sim = await Simulation.create({ seed, source: fsDataSource(), bot: false });
const c = sim.staticInfo().followCandidates[0];
const flag = { v: 2, division: "perBend" as const, tinctures: [3, 0], charge: { glyph: "espiga" as const, sym: 10, tincture: 2, position: "center" as const, count: 1 as const }, totemic: false };
const before = sim.society.polities().find((p) => p.id === c.polityId)!;
console.log("before:", before.name, before.root, before.color);
sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: c.polityId } });
sim.submitOrder({ seq: 2, order: { kind: "customCiv", polityId: 0, civ: { realmName: "Valdora", houseName: "Ardena", cultureName: "Toruma", hue: 200, flag } } });
sim.advance(2, 1e9, () => performance.now());
sim.submitOrder({ seq: 3, order: { kind: "nameHouse", polityId: c.polityId, index: 0 } });
sim.advance(5 * 365, 1e9, () => performance.now());
const p = sim.society.polities().find((x) => x.lineageId === before.lineageId && x.id === c.polityId) ?? sim.society.polities().find((x) => x.lineageId === before.lineageId)!;
const cult = (sim.society as unknown as { cultures?: () => { id: number; name: string; adjective: string }[] }).cultures?.().find((x) => x.id === p.cultureId);
console.log("after:", p.name, "|", p.root, "|", p.color, "| flag sym", p.flag.charge?.sym, p.flag.division, "totemic", p.flag.totemic, "| culture", cult?.name, cult?.adjective);
const snap = (sim as unknown as { crown?: { snapshot?: () => unknown } }).crown;
void snap;
const cr = (sim as unknown as Record<string, unknown>); for (const k of Object.keys(cr)) if (/crown/i.test(k)) { const v = cr[k] as { dynasty?: () => { houseName: string } | null }; if (v && typeof v.dynasty === "function") console.log("house:", v.dynasty()?.houseName); }
