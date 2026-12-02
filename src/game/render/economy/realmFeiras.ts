/**
 * Real-data Feira view while the sim still runs one virtual Feira per realm (econ-market not wired):
 * every realm is its own Feira, its hub is the capital, members are the realm's settlements. The
 * map flows are the towns' supply runs to their realm's hub (volume ∝ town population) plus the hub
 * links between neighbouring realms. Goods follow the town: coast → peixe/sal, river → grão/linho,
 * inland → grão/madeira/gado/lã/argila; the viewer's realm uses its real `produced` totals.
 * Everything is rebuilt rarely (economic month change / every few seconds), never per frame.
 */
import type { PolityInfo, SettlementBlock } from "../../sim/types";
import { SETTLEMENT_FLAG } from "../../sim/types";
import type { TradeFlowView } from "../../sim/economy/types";
import { GOOD, GOOD_COUNT } from "../../sim/economy/types";

export interface RealmFeiraHub {
  polityId: number;
  lon: number;
  lat: number;
  color: number;
  name: string;
  members: number;
}

const INLAND = [GOOD.grao, GOOD.madeira, GOOD.gado, GOOD.la, GOOD.argila, GOOD.grao, GOOD.pedra];
const COAST = [GOOD.peixe, GOOD.sal, GOOD.peixe, GOOD.grao];
const RIVER = [GOOD.grao, GOOD.linho, GOOD.grao, GOOD.argila];
const MAX_SUPPLY = 220;
const MAX_LINKS = 90;

function h01(n: number): number {
  let h = (n * 0x9e3779b1) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca77) >>> 0;
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Polity colour softened toward a warm pigment so the wash reads as a market, not the border map. */
export function feiraTint(rgb: readonly number[], polityId: number): number {
  const j = 0.88 + 0.24 * h01(polityId * 7 + 3);
  const r = Math.min(255, (rgb[0] * 0.72 + 214 * 0.28) * j);
  const g = Math.min(255, (rgb[1] * 0.72 + 176 * 0.28) * j);
  const b = Math.min(255, (rgb[2] * 0.72 + 112 * 0.28) * j);
  return ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
}

export function realmHubs(polities: PolityInfo[], names: Map<number, string>, s: SettlementBlock): RealmFeiraHub[] {
  const members = new Map<number, number>();
  for (let i = 0; i < s.count; i++) {
    const p = s.polityId[i];
    if (p) members.set(p, (members.get(p) ?? 0) + 1);
  }
  const out: RealmFeiraHub[] = [];
  for (const p of polities) {
    const m = members.get(p.id) ?? 0;
    if (m < 2 || !p.capitalId) continue;
    const cap = names.get(p.capitalId) ?? p.shortName;
    out.push({ polityId: p.id, lon: p.capitalLon, lat: p.capitalLat, color: feiraTint(p.color, p.id), name: `Feira de ${cap}`, members: m });
  }
  // biggest markets first (the label atlas keeps the first 256)
  out.sort((a, b) => b.members - a.members || a.polityId - b.polityId);
  return out;
}

/** Weighted good pick from the viewer realm's real production. */
function pickProduced(produced: Float32Array | null, r: number): number {
  if (!produced) return -1;
  let tot = 0;
  for (let g = 0; g < GOOD_COUNT; g++) tot += Math.max(0, produced[g]);
  if (tot <= 0) return -1;
  let x = r * tot;
  for (let g = 0; g < GOOD_COUNT; g++) {
    x -= Math.max(0, produced[g]);
    if (x <= 0) return g;
  }
  return -1;
}

export function realmFlows(
  s: SettlementBlock,
  hubs: RealmFeiraHub[],
  viewer: number,
  produced: Float32Array | null,
  out: TradeFlowView[],
): TradeFlowView[] {
  out.length = 0;
  const hubOf = new Map<number, RealmFeiraHub>();
  for (const h of hubs) hubOf.set(h.polityId, h);
  // supply runs: the biggest towns first (stable: pop, then id)
  const order: number[] = [];
  for (let i = 0; i < s.count; i++) if (s.stage[i] >= 1 && hubOf.has(s.polityId[i]) && (s.flags[i] & SETTLEMENT_FLAG.capital) === 0) order.push(i);
  order.sort((a, b) => s.pop[b] - s.pop[a] || s.id[a] - s.id[b]);
  let maxPop = 1;
  for (const i of order) maxPop = Math.max(maxPop, s.pop[i]);
  for (let k = 0; k < order.length && out.length < MAX_SUPPLY; k++) {
    const i = order[k];
    const h = hubOf.get(s.polityId[i])!;
    let dl = h.lon - s.lon[i];
    if (dl > 180) dl -= 360;
    if (dl < -180) dl += 360;
    const dx = dl * 111 * Math.cos((s.lat[i] * Math.PI) / 180);
    const dz = (h.lat - s.lat[i]) * 111;
    const d = Math.hypot(dx, dz);
    if (d < 25 || d > 1400) continue;
    const f = s.flags[i];
    const r = h01(s.id[i] * 13 + 5);
    const coast = (f & SETTLEMENT_FLAG.coastal) !== 0;
    const river = (f & SETTLEMENT_FLAG.river) !== 0;
    let good = s.polityId[i] === viewer ? pickProduced(produced, r) : -1;
    if (good < 0) {
      const pool = coast ? COAST : river ? RIVER : INLAND;
      good = pool[Math.floor(r * pool.length)];
    }
    const kind: TradeFlowView["kind"] = coast && d > 300 ? "mar" : river && d < 700 ? "rio" : "terra";
    out.push({ fromLon: s.lon[i], fromLat: s.lat[i], toLon: s.lon[i] + dl, toLat: h.lat, good, qty: 6 + 110 * Math.sqrt(s.pop[i] / maxPop), kind, blocked: false });
  }
  // hub links: each hub to its nearest foreign hub (≤ 1500 km), goods of the richer side
  let links = 0;
  for (let a = 0; a < hubs.length && links < MAX_LINKS; a++) {
    const A = hubs[a];
    let best = -1;
    let bd = 1500;
    let bdl = 0;
    for (let b = 0; b < hubs.length; b++) {
      if (b === a) continue;
      const B = hubs[b];
      let dl = B.lon - A.lon;
      if (dl > 180) dl -= 360;
      if (dl < -180) dl += 360;
      const d = Math.hypot(dl * 111 * Math.cos((A.lat * Math.PI) / 180), (B.lat - A.lat) * 111);
      if (d < bd && d > 60) {
        bd = d;
        best = b;
        bdl = dl;
      }
    }
    if (best < 0 || best < a) continue; // each pair once
    const B = hubs[best];
    const r = h01(A.polityId * 977 + B.polityId);
    const pool = r < 0.5 ? INLAND : COAST;
    out.push({
      fromLon: A.lon,
      fromLat: A.lat,
      toLon: A.lon + bdl,
      toLat: B.lat,
      good: [GOOD.tecidos, GOOD.ceramica, GOOD.vinho, GOOD.ferramentas, GOOD.sal, pool[0]][Math.floor(r * 6)],
      qty: 30 + 40 * Math.sqrt(Math.min(A.members, B.members)),
      kind: bd > 700 ? "mar" : "terra",
      blocked: false,
    });
    links++;
  }
  return out;
}
