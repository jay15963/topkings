/**
 * Node self-test of the lume module (sim-lume). Run:
 *   node --import ./scripts/sim/register.mjs src/game/sim/lume/selftest.ts
 * Proves: same seed + same orders ⇒ same checksums/results; codec round-trip (save → load → save gives
 * identical bytes and checksum, and the resumed run continues identically); different seed ⇒ differs.
 */
import { BufferReader, BufferWriter } from "../save/codec";
import { FNV_OFFSET } from "../world/math";
import type { RascunhoKind } from "../../core/names";
import { createLume, type LumeApi, type LumeDeps, type LumeArmyView, type KnownIntent, type LumeOrder } from "./index";

interface World {
  lume: Map<number, number>;
  riqueza: Map<number, number>;
  armies: Map<number, LumeArmyView>;
  live: number[];
  log: string[];
}

function makeWorld(): World {
  return {
    lume: new Map([
      [1, 500],
      [2, 50],
    ]),
    riqueza: new Map([
      [1, 1000],
      [2, 100],
    ]),
    armies: new Map([
      [10, { id: 10, polityId: 1, men: 20000, quality: 1.2, morale: 0.9, lon: 30, lat: 40, busy: false }],
      [11, { id: 11, polityId: 1, men: 8000, quality: 1, morale: 0.8, lon: 31, lat: 41, busy: false }],
      [20, { id: 20, polityId: 2, men: 3000, quality: 1, morale: 0.7, lon: 50, lat: 10, busy: false }],
    ]),
    live: [1, 1, 1],
    log: [],
  };
}

const RASC: { id: number; kind: RascunhoKind; lon: number; lat: number }[] = [
  { id: 1, kind: "lobos", lon: 30.2, lat: 40.1 },
  { id: 2, kind: "colosso", lon: 31.1, lat: 41.2 },
  { id: 3, kind: "serpe", lon: 30.4, lat: 40.3 },
];

function makeDeps(seed: number, w: World): LumeDeps {
  return {
    seed,
    lume: (p) => w.lume.get(p) ?? 0,
    spendLume: (p, a) => {
      const v = w.lume.get(p) ?? 0;
      if (v < a) return false;
      w.lume.set(p, v - a);
      return true;
    },
    riqueza: (p) => w.riqueza.get(p) ?? 0,
    spendRiqueza: (p, a) => {
      const v = w.riqueza.get(p) ?? 0;
      if (v < a) return false;
      w.riqueza.set(p, v - a);
      return true;
    },
    army: (id) => {
      const a = w.armies.get(id);
      return a ? { ...a } : null;
    },
    damageArmy: (id, loss, morale, day) => {
      const a = w.armies.get(id);
      if (!a) return;
      a.men = Math.round(a.men * (1 - loss));
      a.morale = Math.min(a.morale, morale);
      w.log.push(`dmg ${id} ${a.men} d${day}`);
    },
    settlement: (id) => (id === 100 ? { id: 100, polityId: 1, stage: 3, lon: 30, lat: 40, name: "Toruma" } : id === 101 ? { id: 101, polityId: 1, stage: 1, lon: 30, lat: 40, name: "Vessa" } : null),
    rascunho: (id) => {
      const r = RASC.find((x) => x.id === id);
      return r ? { ...r, name: `Rascunho ${id}`, ermoId: 1 } : null;
    },
    nascentes: () => [
      { id: 0, lon: 29, lat: 39, holder: 1, live: w.live[0] },
      { id: 1, lon: 60, lat: 10, holder: 2, live: w.live[1] },
      { id: 2, lon: 0, lat: 0, holder: 0, live: w.live[2] },
    ],
    dimNascente: (id, d) => {
      w.live[id] = Math.max(0, w.live[id] - d);
    },
    knownIntents: (p, day): KnownIntent[] =>
      p === 1
        ? [
            { kind: "rulerDeath", day: day + 900, lon: 30, lat: 40, actor: "", target: "Ithra II" },
            { kind: "war", day: day + 400, lon: 32, lat: 41, actor: "Karum", target: "Toruma" },
          ]
        : [],
  };
}

function script(l: LumeApi, w: World): string[] {
  const out: string[] = [];
  const order = (o: LumeOrder, day: number) => {
    const r = l.applyOrder(o, day);
    out.push(`${o.kind}@${day}:${r.ok ? "ok" : r.reason}:${r.createdId ?? ""}`);
  };
  let day = 1000;
  order({ kind: "prophecy", polityId: 1 }, day);
  order({ kind: "prophecy", polityId: 1 }, day + 10); // cooldown
  order({ kind: "prophecy", polityId: 2 }, day); // noLume? (50 ≥ 40) → ok but reach ok (holds nascente 1)
  l.recordBattleWon(10, 1, 20000, 25000, day + 20, 30, 40, "Vau Cinzento"); // odds 1.25: no deed
  const h = l.recordBattleWon(11, 1, 8000, 16000, day + 30, 31, 41, "Passo de Ithra"); // odds 2: hero
  out.push(`hero:${h ? `${h.name}|${h.epithet}|${h.traits.join(",")}` : "none"}`);
  order({ kind: "hunt", polityId: 1, armyId: 10, rascunhoId: 1 }, day + 40);
  order({ kind: "tame", polityId: 1, armyId: 10, rascunhoId: 3 }, day + 41); // no hero → invalid
  order({ kind: "tame", polityId: 1, armyId: 11, rascunhoId: 2 }, day + 42);
  order({ kind: "tame", polityId: 1, armyId: 11, rascunhoId: 3 }, day + 43);
  order({ kind: "buildReliquary", polityId: 1, settlementId: 101 }, day + 50); // too small
  order({ kind: "buildReliquary", polityId: 1, settlementId: 100 }, day + 51);
  order({ kind: "storeLume", polityId: 1, settlementId: 100, amount: 70 }, day + 52);
  order({ kind: "storeLume", polityId: 1, settlementId: 100, amount: 70 }, day + 53); // capped at 100
  order({ kind: "storeLume", polityId: 1, settlementId: 100, amount: 5 }, day + 54); // full → limit
  order({ kind: "hunt", polityId: 2, armyId: 20, rascunhoId: 2 }, day + 60); // unreachable
  day += 70;
  for (let y = 0; y < 80; y++) l.yearly(day + y * 365);
  for (const e of l.drainEvents()) out.push(`ev:${e.type}`);
  out.push(`lume:${w.lume.get(1)} riq:${w.riqueza.get(1)} live:${w.live.join(",")} ${w.log.join(";")}`);
  out.push(`weight:${l.aiWarWeight(1, 1100)}/${l.aiWarWeight(1, 1000 + 3650 + 1)}`);
  return out;
}

function run(seed: number): { lines: string[]; sum: number; lume: LumeApi; world: World } {
  const world = makeWorld();
  const lume = createLume(makeDeps(seed, world));
  const lines = script(lume, world);
  return { lines, sum: lume.checksum(FNV_OFFSET), lume, world };
}

function bytesOf(l: LumeApi): Uint8Array {
  const w = new BufferWriter(1024);
  l.codec.save(w);
  return new Uint8Array(w.finish());
}

let fail = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "OK  " : "FAIL"} ${msg}`);
  if (!ok) fail++;
};

const a = run(0xa7f3);
const b = run(0xa7f3);
const c = run(0xbeef);
for (const line of a.lines) console.log("   ", line);
check(a.sum === b.sum && a.lines.join("\n") === b.lines.join("\n"), `same seed ⇒ same results (checksum ${a.sum.toString(16)})`);
check(a.sum !== c.sum || a.lines.join() !== c.lines.join(), `different seed ⇒ different rolls (${c.sum.toString(16)})`);

// Codec round-trip: save → load into a fresh module → identical checksum and bytes.
const bytes = bytesOf(a.lume);
const fresh = createLume(makeDeps(0xa7f3, a.world));
fresh.codec.load(new BufferReader(bytes.slice().buffer));
check(fresh.checksum(FNV_OFFSET) === a.sum, "codec round-trip keeps the checksum");
const bytes2 = bytesOf(fresh);
check(bytes.length === bytes2.length && bytes.every((v, i) => v === bytes2[i]), `save → load → save gives identical bytes (${bytes.length} B)`);

// Resume continues identically: one more prophecy + deed on both.
const cont = (l: LumeApi) => {
  const r = l.applyOrder({ kind: "prophecy", polityId: 1 }, 1000 + 5 * 365 + 1);
  l.recordDeed(10, 1, "siege", 4000, 30, 40, "Karum");
  l.yearly(4100);
  return `${r.ok}:${r.createdId}:${l.checksum(FNV_OFFSET)}`;
};
const worldCopy = (w: World) => w; // deps state is shared by design in this probe
void worldCopy;
const s1 = cont(a.lume);
// Rebuild a second original run so both start from identical deps state.
const a2 = run(0xa7f3);
const resumed = createLume(makeDeps(0xa7f3, a2.world));
resumed.codec.load(new BufferReader(bytesOf(a2.lume).slice().buffer));
const s2 = cont(resumed);
check(s1 === s2, `resumed run continues identically (${s1})`);

const snap = a.lume.snapshot(1, 5000);
check(snap.reliquaries.length === 1 && snap.reliquaries[0].lume === 100 && snap.reliquaries[0].survivesSilence, "relicário capped at 100 Lume and survives the Silêncio");
check(snap.visions.length >= 1 && snap.visions[0].kind === "war", `prophecy saw the earliest intent: "${snap.visions[0]?.text}"`);
check(!a.lume.rascunhoBlocks(1) || a.lines.some((l) => l.startsWith("hunt@1040:ok")), "slain Rascunho lifts its block (or hunt lost)");

if (fail) {
  console.log(`${fail} check(s) failed`);
  process.exit(1);
}
console.log("lume selftest: all checks passed");
