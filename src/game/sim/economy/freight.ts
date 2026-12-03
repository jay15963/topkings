/**
 * M5 Teia de Comércio — the ONE freight formula (GDD §6d "Um só frete"; docs/M5-TEIA-SPEC.md §3).
 * Shared by national-stock builds, Rotas da Coroa and trade treaties, in the worker AND in the UI
 * (previews): pure functions, no state, no window / three.js, deterministic (no Math.pow).
 *
 * Distance is the EFFECTIVE web km of the cheapest path between two Feiras: Σ edge km × MODE_FREIGHT_MUL
 * (rivers and the sea carry bulk cheaper per km than caravans). Freight per unit grows faster than the
 * distance: perUnit(ekm) = FREIGHT_BASE × (ekm / 100) × (1 + ekm / FREIGHT_K).
 *   100 km ≈ 0.05 · 300 km ≈ 0.18 · 1000 km ≈ 1.07 · 2000 km ≈ 3.5 · 4000 km ≈ 12.3 moedas per unit.
 * National-stock builds pay NATIONAL_FREIGHT_MUL × that, at least NATIONAL_MIN_PER_LINE per good line.
 *
 * Also hosts `planSourcing`, the build-goods sourcing order (own celeiro → towns of the same Feira (free)
 * → own towns of other Feiras with national freight), used by construction.ts (exact) and by the
 * CityCard preview (from the snapshot's city stocks, approximate).
 */
import { GOOD_COUNT, type GoodId } from "./types";

/** Moedas per unit per 100 effective km (before the superlinear factor). */
export const FREIGHT_BASE = 0.04;
/** Effective km at which the per-km cost has doubled. */
export const FREIGHT_K = 600;
/** Effective-km multiplier per edge mode: terra, rio, mar (TeiaEdgeView.mode order). */
export const MODE_FREIGHT_MUL: readonly number[] = [1, 0.7, 0.6];
/** National-stock builds: "frete enorme" (GDD §6d). */
export const NATIONAL_FREIGHT_MUL = 4;
export const NATIONAL_MIN_PER_LINE = 5;
/** Treaties between Feiras with no web path (bands' camps, cut webs): straight km × this. */
export const STRAIGHT_KM_MUL = 1.5;
/** Share of a donor town's stock a build may take (the donor keeps the rest). */
export const DONOR_SHARE = 0.75;

/** Effective km of one edge (mode 0 terra, 1 rio, 2 mar). */
export function effectiveKm(km: number, mode: number): number {
  const m = MODE_FREIGHT_MUL[mode] ?? 1;
  return km > 0 ? km * m : 0;
}

/** Moedas per unit carried over `ekm` effective km (0 for ekm ≤ 0). */
export function freightPerUnit(ekm: number): number {
  if (!(ekm > 0)) return 0;
  return FREIGHT_BASE * (ekm / 100) * (1 + ekm / FREIGHT_K);
}

/** Freight of `qty` units over `ekm` (Rotas da Coroa, treaties). */
export function freightCost(qty: number, ekm: number): number {
  return qty > 0 ? qty * freightPerUnit(ekm) : 0;
}

/** Freight of one national-stock build line (`qty` units from a town `ekm` away). */
export function nationalFreight(qty: number, ekm: number): number {
  if (!(qty > 0)) return 0;
  const f = qty * freightPerUnit(ekm) * NATIONAL_FREIGHT_MUL;
  return f > NATIONAL_MIN_PER_LINE ? f : NATIONAL_MIN_PER_LINE;
}

// ---------------------------------------------------------------------------------------------
// Build-goods sourcing (GDD §6d "Estoque nacional nas obras")
// ---------------------------------------------------------------------------------------------

/** A town as the sourcing sees it: its Feira (web node id) and its celeiro (GOOD_COUNT). */
export interface SourcingTown {
  sid: number;
  feira: number;
  stock: ArrayLike<number>;
}

export interface SourcingDraw {
  sid: number;
  good: GoodId;
  qty: number;
  /** Effective web km from the donor's Feira to the target's (0 = same town / same Feira). */
  km: number;
  /** Freight of this draw before the per-line minimum (0 for own / same Feira). */
  freight: number;
  national: boolean;
}

export interface SourcingLine {
  good: GoodId;
  need: number;
  own: number;
  sameFeira: number;
  /** Units taken from other Feiras (0 when `national` is off). */
  national: number;
  /** Units other Feiras could give (reachable), whether or not `national` is on. */
  nationalAvail: number;
  /** Freight of the national part (with the per-line minimum); with `national` off: what it WOULD cost. */
  freight: number;
  /** Still missing after the allowed sources. */
  missing: number;
}

export interface SourcingPlan {
  ok: boolean;
  lines: SourcingLine[];
  /** Freight actually due (0 when `national` is off). */
  freightTotal: number;
  /** Freight the national stock would cost for what is missing now (refusal text with `national` off). */
  freightIfNational: number;
  /** Donor draws to apply, in order (own town first). Only the allowed sources. */
  draws: SourcingDraw[];
}

/**
 * Plan where a build's goods come from. Deterministic: own celeiro, then the other towns of the same
 * Feira (largest stock first, then lower sid), then — only with `national` — own towns of other Feiras
 * by web km (nearest first, then lower sid; unreachable `webKm < 0` skipped). Donors give at most
 * DONOR_SHARE of their stock. Pure: moves nothing.
 *
 * `webKm(a, b)` = effective web km between Feira ids a and b (0 when a === b, −1 = no path).
 */
export function planSourcing(
  target: SourcingTown,
  goods: readonly { good: GoodId; qty: number }[],
  towns: readonly SourcingTown[],
  webKm: (fromFeira: number, toFeira: number) => number,
  national: boolean,
): SourcingPlan {
  const lines: SourcingLine[] = [];
  const draws: SourcingDraw[] = [];
  let freightTotal = 0;
  let freightIf = 0;
  let ok = true;
  const same: SourcingTown[] = [];
  const other: { t: SourcingTown; km: number }[] = [];
  for (const t of towns) {
    if (t.sid === target.sid) continue;
    if (t.feira === target.feira && target.feira > 0) same.push(t);
    else {
      const km = webKm(t.feira, target.feira);
      if (km >= 0) other.push({ t, km });
    }
  }
  other.sort((x, y) => x.km - y.km || x.t.sid - y.t.sid);
  for (const ln of goods) {
    const g = ln.good;
    if (!(g >= 0 && g < GOOD_COUNT) || !(ln.qty > 0)) continue;
    let left = ln.qty;
    const ownHas = Math.max(0, target.stock[g] ?? 0);
    const own = ownHas < left ? ownHas : left;
    if (own > 0) draws.push({ sid: target.sid, good: g, qty: own, km: 0, freight: 0, national: false });
    left -= own;
    let sf = 0;
    if (left > 1e-9) {
      const order = same.slice().sort((x, y) => (y.stock[g] ?? 0) - (x.stock[g] ?? 0) || x.sid - y.sid);
      for (const t of order) {
        if (left <= 1e-9) break;
        const can = Math.max(0, t.stock[g] ?? 0) * DONOR_SHARE;
        const q = can < left ? can : left;
        if (q <= 1e-9) continue;
        draws.push({ sid: t.sid, good: g, qty: q, km: 0, freight: 0, national: false });
        sf += q;
        left -= q;
      }
    }
    let nat = 0;
    let natAvail = 0;
    let fr = 0;
    let frIf = 0;
    let wantIf = left;
    for (const o of other) {
      const can = Math.max(0, o.t.stock[g] ?? 0) * DONOR_SHARE;
      if (can <= 1e-9) continue;
      natAvail += can;
      if (wantIf > 1e-9) {
        const q = can < wantIf ? can : wantIf;
        const f = q * freightPerUnit(o.km) * NATIONAL_FREIGHT_MUL;
        frIf += f;
        wantIf -= q;
        if (national) {
          draws.push({ sid: o.t.sid, good: g, qty: q, km: o.km, freight: f, national: true });
          nat += q;
          fr += f;
        }
      }
    }
    if (national) left -= nat;
    if (frIf > 0 && frIf < NATIONAL_MIN_PER_LINE) frIf = NATIONAL_MIN_PER_LINE;
    if (fr > 0 && fr < NATIONAL_MIN_PER_LINE) fr = NATIONAL_MIN_PER_LINE;
    const missing = left > 1e-6 ? left : 0;
    if (missing > 0) ok = false;
    freightTotal += fr;
    freightIf += frIf;
    lines.push({ good: g, need: ln.qty, own, sameFeira: sf, national: nat, nationalAvail: natAvail, freight: national ? fr : frIf, missing });
  }
  return { ok, lines, freightTotal, freightIfNational: freightIf, draws };
}

/** Self-check (selftest-freight.ts and the sim harness): returns failure messages (empty = ok). */
export function freightSelfCheck(): string[] {
  const out: string[] = [];
  const near = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
  if (freightPerUnit(0) !== 0 || freightPerUnit(-5) !== 0) out.push("frete de 0 km deve ser 0");
  if (!near(freightPerUnit(1000), 1.0667)) out.push(`frete/unid 1000 km = ${freightPerUnit(1000)} (esperado ≈ 1,07)`);
  let prev = 0;
  let prevPerKm = 0;
  for (let km = 100; km <= 6000; km += 100) {
    const f = freightPerUnit(km);
    if (!(f > prev)) out.push(`frete não cresce em ${km} km`);
    const perKm = f / km;
    if (!(perKm > prevPerKm)) out.push(`frete não é superlinear em ${km} km`);
    prev = f;
    prevPerKm = perKm;
  }
  if (!(freightPerUnit(2000) > 3 * freightPerUnit(1000))) out.push("2000 km deve custar mais que 3× 1000 km");
  if (nationalFreight(1, 50) !== NATIONAL_MIN_PER_LINE) out.push("mínimo por linha do estoque nacional");
  if (!near(nationalFreight(10, 1000), 10 * 1.0667 * NATIONAL_FREIGHT_MUL)) out.push("frete nacional = 4× frete");
  if (effectiveKm(1000, 2) !== 600 || effectiveKm(1000, 0) !== 1000) out.push("km efetivo por modo");
  // Sourcing order: own → same Feira (free) → other Feiras only with `national`.
  const S = (sid: number, feira: number, wood: number): SourcingTown => {
    const st = new Float32Array(GOOD_COUNT);
    st[5] = wood;
    return { sid, feira, stock: st };
  };
  const tgt = S(1, 1, 2);
  const towns = [tgt, S(2, 1, 4), S(3, 2, 100), S(4, 3, 100)];
  const km = (a: number, b: number) => (a === b ? 0 : a === 2 ? 300 : a === 3 ? 900 : -1);
  const off = planSourcing(tgt, [{ good: 5, qty: 10 }], towns, km, false);
  if (off.ok || off.lines[0].own !== 2 || !near(off.lines[0].sameFeira, 3) || off.lines[0].national !== 0) out.push("ordem sem estoque nacional");
  if (!(off.freightIfNational > 0) || off.freightTotal !== 0) out.push("prévia do frete com a caixa desmarcada");
  const on = planSourcing(tgt, [{ good: 5, qty: 10 }], towns, km, true);
  if (!on.ok || on.draws[on.draws.length - 1].sid !== 3 || !(on.freightTotal >= NATIONAL_MIN_PER_LINE)) out.push("estoque nacional pega a feira mais perto primeiro");
  return out;
}
