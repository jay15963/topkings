/**
 * render-econ fakes: plausible economy data derived from the settlements, used until the sim sends
 * SimSnapshot.economy (or always with ?econfake=1). Deterministic (hashes of settlement ids), render-only.
 */
import type { DepositView, TradeFlowView } from "../../sim/economy/types";
import { GOOD } from "../../sim/economy/types";
import type { SettlementBlock } from "../../sim/types";
import { SETTLEMENT_FLAG } from "../../sim/types";
import { feiraFallbackColor } from "./style";

export function hash01(n: number): number {
  let h = (n | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function fakeWanted(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("econfake") === "1";
  } catch {
    return false;
  }
}

function pickGood(lat: number, h: number): number {
  const a = Math.abs(lat);
  const pool =
    a > 42
      ? [GOOD.ferro, GOOD.piche, GOOD.cobre, GOOD.ferro, GOOD.cavalos, GOOD.estanho]
      : a > 22
        ? [GOOD.sal, GOOD.cavalos, GOOD.cobre, GOOD.ouro, GOOD.ferro, GOOD.tinturas, GOOD.seda]
        : [GOOD.especiarias, GOOD.tinturas, GOOD.incenso, GOOD.ouro, GOOD.sal, GOOD.cobre];
  return pool[Math.floor(h * pool.length) % pool.length];
}

export function fakeDeposits(s: SettlementBlock): DepositView[] {
  const out: DepositView[] = [];
  for (let i = 0; i < s.count; i++) {
    const id = s.id[i];
    const h = hash01(id * 7 + 1);
    if (h > 0.3) continue;
    const ang = hash01(id * 13 + 5) * Math.PI * 2;
    const dist = 22 + hash01(id * 17 + 3) * 34;
    const lat = s.lat[i] + (Math.sin(ang) * dist) / 111;
    const lon = s.lon[i] + (Math.cos(ang) * dist) / (111 * Math.max(0.2, Math.cos((s.lat[i] * Math.PI) / 180)));
    const good = pickGood(lat, hash01(id * 31 + 11));
    const left = hash01(id * 37 + 2);
    out.push({
      id: out.length,
      good,
      lon,
      lat,
      richness: 0.5 + 1.5 * hash01(id * 3 + 9) ** 2,
      left: left < 0.08 ? 0 : 1,
      exploited: hash01(id * 41) < 0.6,
      exhausted: left < 0.08,
    });
  }
  return out;
}

export interface FakeScalars {
  ids: Uint32Array;
  sol: Float32Array;
  instrucao: Float32Array;
  feira: Uint16Array;
  feiraColor: Uint32Array;
  hubs: number[];
}

/** Feiras: towns ≥ vila are hubs; everyone joins the nearest hub of its realm within 900 km. */
export function fakeScalars(s: SettlementBlock): FakeScalars {
  const n = s.count;
  const hubs: number[] = [];
  for (let i = 0; i < n; i++) if (s.stage[i] >= 3 || (s.flags[i] & SETTLEMENT_FLAG.capital) !== 0) hubs.push(i);
  const ids = new Uint32Array(n);
  const sol = new Float32Array(n);
  const ins = new Float32Array(n);
  const feira = new Uint16Array(n).fill(0xffff);
  const colors = new Uint32Array(Math.max(1, hubs.length));
  for (let k = 0; k < hubs.length; k++) colors[k] = feiraFallbackColor(s.id[hubs[k]]);
  for (let i = 0; i < n; i++) {
    ids[i] = s.id[i];
    const h = hash01(s.id[i] * 19 + 7);
    sol[i] = Math.min(10, 1.5 + h * 5 + s.stage[i] * 0.9);
    ins[i] = Math.min(1, s.stage[i] * 0.13 + hash01(s.id[i] * 23) * 0.35);
    let best = -1;
    let bd = 900 * 900;
    const cl = Math.cos((s.lat[i] * Math.PI) / 180);
    for (let k = 0; k < hubs.length; k++) {
      const j = hubs[k];
      if (s.polityId[j] !== s.polityId[i]) continue;
      let dl = Math.abs(s.lon[j] - s.lon[i]);
      if (dl > 180) dl = 360 - dl;
      const dx = dl * 111 * cl;
      const dz = (s.lat[j] - s.lat[i]) * 111;
      const d = dx * dx + dz * dz;
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    if (best >= 0) feira[i] = best;
  }
  return { ids, sol, instrucao: ins, feira, feiraColor: colors, hubs };
}

/** Flows between neighbouring hubs (≤ 1600 km): sea when both are coastal and far apart. */
export function fakeFlows(s: SettlementBlock, hubs: number[]): TradeFlowView[] {
  const out: TradeFlowView[] = [];
  for (let a = 0; a < hubs.length && out.length < 120; a++) {
    const i = hubs[a];
    let links = 0;
    for (let b = a + 1; b < hubs.length && links < 2; b++) {
      const j = hubs[b];
      let dl = s.lon[j] - s.lon[i];
      if (dl > 180) dl -= 360;
      if (dl < -180) dl += 360;
      const dx = dl * 111 * Math.cos((s.lat[i] * Math.PI) / 180);
      const dz = (s.lat[j] - s.lat[i]) * 111;
      const d = Math.hypot(dx, dz);
      if (d > 1600 || d < 80) continue;
      links++;
      const coast = (s.flags[i] & s.flags[j] & SETTLEMENT_FLAG.coastal) !== 0;
      const river = (s.flags[i] & SETTLEMENT_FLAG.river) !== 0 && d < 500;
      const h = hash01(s.id[i] * 1000 + s.id[j]);
      const kind: TradeFlowView["kind"] = h < 0.1 ? "tratado" : coast && d > 500 ? "mar" : river ? "rio" : "terra";
      out.push({
        fromLon: s.lon[i],
        fromLat: s.lat[i],
        toLon: s.lon[i] + dl,
        toLat: s.lat[j],
        good: Math.floor(hash01(s.id[j] * 5 + 1) * 30),
        qty: 10 + h * 120,
        kind,
        blocked: s.polityId[i] !== s.polityId[j] && h > 0.85,
      });
    }
  }
  return out;
}
