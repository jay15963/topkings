/**
 * A deliberately simple, deterministic stand-in society for exercising the sim-world foundation
 * (grid, influence CA, transfers, fog, labels, snapshots, checksums) in the harness while the real
 * sim-society is being built: `node scripts/sim/run.ts --society probe`.
 * Not game logic — no names, no Chronicle prose. Uses only the seeded RNG.
 */
import { createRng } from "../../src/game/core/names";
import {
  SILENCE_DAY,
  SIM_CELLS,
  SIM_W,
  simLatOf,
  simLonOf,
  type ChronicleEvent,
  type PolityInfo,
  type PolityStage,
  type SettlementBlock,
  type SimWorldApi,
  type SocietyApi,
  type TransferFx,
} from "../../src/game/sim/types";

interface Town {
  id: number;
  cell: number;
  polity: number;
  pop: number;
  founded: number;
}
interface Pol {
  id: number;
  parent: number;
  lineage: number;
  capital: number;
  born: number;
  alive: boolean;
  birth: PolityInfo["birth"];
}

const EMIT = [25, 45, 80, 130, 130];

function stageOfPop(pop: number): number {
  return pop >= 80000 ? 4 : pop >= 20000 ? 3 : pop >= 5000 ? 2 : pop >= 1000 ? 1 : 0;
}

export function createProbeSociety(world: SimWorldApi): SocietyApi {
  const { grid, field } = world;
  const rng = createRng(world.seed).fork("probe");
  const towns: Town[] = [];
  const pols = new Map<number, Pol>();
  const cultureField = new Uint16Array(SIM_CELLS);
  const events: ChronicleEvent[] = [];
  const transfers: TransferFx[] = [];
  const births: Record<string, number> = {};
  let nextPolity = 1;
  let nextTown = 1;
  let nextEvent = 1;
  let ended = false;
  const basinBuf = new Int32Array(SIM_CELLS);
  const popOf = new Float64Array(65536);
  const deadCount = () => {
    let n = 0;
    for (const q of pols.values()) if (!q.alive) n++;
    return n;
  };
  const stageOf = (p: number): PolityStage => {
    const pop = popOf[p];
    return pop >= 1_000_000 ? "empire" : pop >= 100_000 ? "kingdom" : pop >= 20_000 ? "chiefdom" : pop >= 2000 ? "tribe" : "band";
  };

  const newPolity = (parent: number, lineage: number, birth: PolityInfo["birth"], day: number): Pol => {
    const p: Pol = { id: nextPolity++, parent, lineage, capital: 0, born: day, alive: true, birth };
    if (!lineage) p.lineage = p.id;
    pols.set(p.id, p);
    births[birth] = (births[birth] ?? 0) + 1;
    return p;
  };
  const event = (type: ChronicleEvent["type"], p: Pol, cell: number, day: number) => {
    events.push({
      id: nextEvent++,
      day,
      yearAS: 4000 - Math.floor(day / 365),
      type,
      actors: [p.id],
      actorNames: [`P${p.id}`],
      lineages: [p.lineage],
      place: { lon: simLonOf(cell), lat: simLatOf(cell), name: "" },
      causes: [],
      title: `${type} ${p.id}`,
      text: "",
      importance: 2,
      category: "distant",
    });
  };

  return {
    init() {
      // Weighted Poisson-disk: ~150 bands at least ~250 km apart, on fertile land.
      const minKm = 250;
      for (let tries = 0; tries < 60000 && towns.length < 150; tries++) {
        const c = rng.int(0, SIM_CELLS - 1);
        if (!grid.playable[c] || grid.ermo[c]) continue;
        if (!rng.chance(grid.fertility[c] * grid.fertility[c])) continue;
        let ok = true;
        for (const t of towns) if (grid.distKm(t.cell, c) < minKm) ok = false;
        if (!ok) continue;
        const p = newPolity(0, 0, "seed", 0);
        births.seed--;
        p.capital = nextTown;
        towns.push({ id: nextTown++, cell: c, polity: p.id, pop: 150 + rng.int(0, 100), founded: 0 });
      }
    },
    daily(day) {
      if (day >= SILENCE_DAY) ended = true;
    },
    fillEmitters(sink) {
      for (const t of towns) {
        const pol = pols.get(t.polity);
        const cap = pol?.capital === t.id ? 30 : 0;
        sink.push(t.cell, t.polity, EMIT[stageOfPop(t.pop)] + cap);
      }
    },
    afterInfluence() {
      field.drainFlips((cell, _from, to) => {
        void cell;
        void to;
      });
    },
    monthly() {},
    yearly(day) {
      // Growth: logistic toward a fertility cap.
      popOf.fill(0);
      for (const t of towns) {
        const cap = 400 + 150000 * grid.fertility[t.cell] * grid.fertility[t.cell] * (1 + Math.min(1, day / (365 * 2500)));
        t.pop += 0.012 * t.pop * (1 - t.pop / cap);
        popOf[t.polity] += t.pop;
      }
      // New towns inside own territory (every polity tries ~every 40 years).
      const n = towns.length;
      for (let i = 0; i < n && towns.length < 6000; i++) {
        const t = towns[i];
        if (t.pop < 900 || !rng.chance(1 / 40)) continue;
        const dx = rng.int(-6, 6);
        const dy = rng.int(-6, 6);
        const x = (((t.cell % SIM_W) + dx) % SIM_W + SIM_W) % SIM_W;
        const y = Math.floor(t.cell / SIM_W) + dy;
        const c = y * SIM_W + x;
        if (c < 0 || c >= SIM_CELLS || !grid.playable[c] || grid.ermo[c] || grid.fertility[c] < 0.25) continue;
        const own = field.owner[c];
        if (own && own !== t.polity) continue;
        let near = false;
        for (const o of towns) if (o.polity === t.polity && grid.distKm(o.cell, c) < 100) near = true;
        if (near) continue;
        const pop = t.pop * 0.15;
        t.pop -= pop;
        let alive = 0;
        for (const q of pols.values()) if (q.alive) alive++;
        if (!own && alive < 380) {
          // Colony far from home becomes its own polity.
          const p = newPolity(t.polity, pols.get(t.polity)?.lineage ?? t.polity, "colony", day);
          p.capital = nextTown;
          towns.push({ id: nextTown++, cell: c, polity: p.id, pop, founded: day });
          event("colony", p, c, day);
        } else towns.push({ id: nextTown++, cell: c, polity: t.polity, pop, founded: day });
      }
      // Rare secession: a big non-capital town takes its basin (crack).
      for (const t of towns) {
        const pol = pols.get(t.polity);
        if (pols.size - deadCount() > 380) break;
        if (!pol || pol.capital === t.id || t.pop < 6000 || day - pol.born < 365 * 30 || !rng.chance(1 / 400)) continue;
        const cnt = field.basin(t.cell, t.polity, 8, basinBuf);
        if (cnt < 3) continue;
        const p = newPolity(t.polity, pol.lineage, "secession", day);
        p.capital = t.id;
        const from = t.polity;
        for (const o of towns) if (o.polity === from && cnt && field.owner[o.cell] === from) {
          // Towns inside the basin follow the rebel.
          for (let k = 0; k < cnt; k++) if (basinBuf[k] === o.cell) o.polity = p.id;
        }
        t.polity = p.id;
        field.assign(basinBuf, cnt, p.id, 40);
        transfers.push({ kind: "crack", day, polityId: p.id, fromIds: [from], lon: simLonOf(t.cell), lat: simLatOf(t.cell), radiusKm: 150, eventId: nextEvent });
        event("secession", p, t.cell, day);
      }
      // Polities without towns die.
      const has = new Uint8Array(65536);
      for (const t of towns) has[t.polity] = 1;
      for (const p of pols.values())
        if (p.alive && !has[p.id]) {
          p.alive = false;
          field.release(p.id);
        }
      for (let c = 0; c < SIM_CELLS; c += 1) cultureField[c] = field.owner[c] ? pols.get(field.owner[c])?.lineage ?? 0 : 0;
    },
    checksum(h) {
      for (const t of towns) {
        h = Math.imul(h ^ t.id, 0x01000193) >>> 0;
        h = Math.imul(h ^ Math.floor(t.pop), 0x01000193) >>> 0;
        h = Math.imul(h ^ t.polity, 0x01000193) >>> 0;
      }
      return h >>> 0;
    },
    get ended() {
      return ended;
    },
    polities() {
      const out: PolityInfo[] = [];
      const byId = new Map<number, Town>();
      const anyOf = new Map<number, Town>();
      for (const t of towns) {
        byId.set(t.id, t);
        if (!anyOf.has(t.polity)) anyOf.set(t.polity, t);
      }
      for (const p of pols.values()) {
        if (!p.alive) continue;
        const cap = byId.get(p.capital) ?? anyOf.get(p.id);
        const cell = cap?.cell ?? 0;
        out.push({
          id: p.id,
          parentId: p.parent,
          lineageId: p.lineage,
          cultureId: p.lineage,
          languageId: p.lineage,
          numeId: 0,
          stage: stageOf(p.id),
          birth: p.birth,
          bornDay: p.born,
          root: `P${p.id}`,
          name: `Polity ${p.id}`,
          shortName: `Probe${p.id}`,
          color: [(p.lineage * 67) % 255, (p.lineage * 131) % 255, (p.lineage * 29) % 255],
          colorOklch: { l: 0.6, c: 0.1, h: (p.lineage * 47) % 360 },
          flag: { division: "plain", tinctures: [0, 1], charge: null, totemic: true },
          capitalId: cap?.id ?? 0,
          capitalLon: simLonOf(cell),
          capitalLat: simLatOf(cell),
          pop: popOf[p.id],
          area: field.area[p.id],
          settlements: 0,
          lume: 0,
          lumeIncome: 0,
          legitimacy: 50,
          cohesion: 50,
          unrest: 0,
          label: null,
        });
      }
      return out;
    },
    writeSettlements(into) {
      const n = towns.length;
      const b: SettlementBlock =
        into && into.id.length >= n
          ? into
          : {
              count: 0,
              id: new Uint32Array(n + 64),
              lon: new Float32Array(n + 64),
              lat: new Float32Array(n + 64),
              stage: new Uint8Array(n + 64),
              pop: new Float32Array(n + 64),
              polityId: new Uint16Array(n + 64),
              cultureId: new Uint16Array(n + 64),
              style: new Uint8Array(n + 64),
              flags: new Uint8Array(n + 64),
              foundedDay: new Float64Array(n + 64),
            };
      b.count = n;
      towns.forEach((t, i) => {
        b.id[i] = t.id;
        b.lon[i] = simLonOf(t.cell);
        b.lat[i] = simLatOf(t.cell);
        b.stage[i] = stageOfPop(t.pop);
        b.pop[i] = t.pop;
        b.polityId[i] = t.polity;
        b.cultureId[i] = 0;
        b.style[i] = 0;
        b.flags[i] = 0;
        b.foundedDay[i] = t.founded;
      });
      return b;
    },
    settlementNamesSince: () => [],
    cultureField,
    culturesRev: 0,
    cultures: () => [],
    languages: () => [],
    numes: () => [],
    nascentes: () => grid.nascentes.map((n) => ({ id: n.id, live: 1, holder: 0, state: "plena" as const, relightDay: 0 })),
    clock: () => ({ lacuna: 0, lumeTotal: 1, silenced: ended ? 1 : 0 }),
    drainEvents: () => events.splice(0),
    drainTransfers: () => transfers.splice(0),
    lineageOf: (p) => pols.get(p)?.lineage ?? p,
    staticInfo: () => ({ bands: 150, cultures: 0, ermos: [], rascunhos: [], followCandidates: [] }),
    polityDetail: () => null,
    lineageDetail: () => null,
    legacy: () => null,
    stats: () => {
      const polities = { band: 0, tribe: 0, chiefdom: 0, kingdom: 0, empire: 0 };
      for (const p of pols.values()) if (p.alive) polities[stageOf(p.id)]++;
      const settlements = [0, 0, 0, 0, 0];
      let pop = 0;
      for (const t of towns) {
        settlements[stageOfPop(t.pop)]++;
        pop += t.pop;
      }
      return { day: world.day, polities, births: { ...births }, settlements, pop };
    },
  };
}
