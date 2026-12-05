/**
 * sim-society public API (docs/M1-SPEC.md §2.6, §4): `createSociety(world)` implements SocietyApi
 * with the SocietyEngine (bands, cultures, settlements, polity stages, births, loyalty, identity,
 * Lume, Numes, Rascunhos, Chronicle, Lacuna/Year-0, Legado). Pure TS: no DOM, no three.js, no
 * Math.random, no Date; only the seeded RNG (core/names createRng).
 *
 * Notes for the snapshot writer (sim-world):
 * - `settlementNamesSince(seq)`: seq ≤ 1 → every alive settlement's name (first snapshot / restart);
 *   otherwise the names added or changed since the previous call.
 * - `afterInfluence` sets FIELD_FLAG.unrest (64) on cells around fermenting settlements and clears
 *   it when they calm down; keep that bit when writing the field texture.
 * - `cultureField` is updated yearly (and when new land is first owned).
 */
import type { SettlementBlock, SimWorldApi, SocietyApi, StateCodec } from "../types";
import { createSocietyBridge, type WarBridge } from "./bridge";
import { createSocietyCodec } from "./codec";
import { SocietyEngine } from "./engine";

export function createSociety(world: SimWorldApi): SocietyApi & { engine: SocietyEngine; bridge: WarBridge; codec: StateCodec; markLineage(lineage: number, out: Uint8Array): void } {
  const e = new SocietyEngine(world);
  return {
    engine: e,
    bridge: createSocietyBridge(e),
    codec: createSocietyCodec(e),
    init: () => e.init(),
    daily: (day) => e.daily(day),
    fillEmitters: (sink) => e.fillEmitters(sink),
    afterInfluence: (day) => e.afterInfluence(day),
    monthly: (day) => e.monthly(day),
    yearly: (day) => e.yearly(day),
    checksum: (h) => e.checksum(h),
    get ended() {
      return e.ended;
    },
    territory: {
      rev: () => e.terrN,
      writeLayer: (out) => e.writeCityLayer(out),
      foundPreview: (polity, lon, lat, pop) => e.foundPreview(polity, lon, lat, pop),
      check: (polity, lon, lat) => e.checkFound(polity, lon, lat),
      cityArea: (id) => e.cityArea(id),
      noFoundMask: () => e.noFoundMask(),
      landFoodMask: () => e.landFoodMask(),
    },
    revolt: {
      rev: () => e.revoltRev,
      write: (day) => e.writeRevolt(day),
      view: (id, day) => e.revoltView(id, day),
    },
    polities: () => e.polities(),
    writeSettlements: (into) => e.writeSettlements(into, emptySettlements),
    settlementNamesSince: (seq) => e.settlementNamesSince(seq),
    cultureField: e.cultureField,
    get culturesRev() {
      return e.culturesRev;
    },
    cultures: () => e.cultureInfos(),
    languages: () => e.languageInfos(),
    numes: () => e.numeInfos(),
    nascentes: () => e.nascenteInfos(),
    clock: () => e.clock(),
    drainEvents: () => e.drainEvents(),
    drainTransfers: () => e.drainTransfers(),
    arrivals: () => e.arrivalInfos(),
    lineageOf: (p) => e.lineageOf(p),
    markLineage: (lineage: number, out: Uint8Array) => e.markLineage(lineage, out),
    staticInfo: () => e.staticInfo(),
    polityDetail: (id) => e.polityDetail(id),
    lineageDetail: (id) => e.lineageDetail(id),
    legacy: (lineage) => e.legacy(lineage),
    stats: () => e.stats(),
  };
}

/** An empty SoA settlements block with room for `capacity` entries (count 0). */
export function emptySettlements(capacity = 0): SettlementBlock {
  return {
    count: 0,
    id: new Uint32Array(capacity),
    lon: new Float32Array(capacity),
    lat: new Float32Array(capacity),
    stage: new Uint8Array(capacity),
    pop: new Float32Array(capacity),
    polityId: new Uint16Array(capacity),
    cultureId: new Uint16Array(capacity),
    style: new Uint8Array(capacity),
    flags: new Uint8Array(capacity),
    foundedDay: new Float64Array(capacity),
  };
}
