/**
 * M5 Teia de Comércio (docs/M5-TEIA-SPEC.md §7, §13): pure helpers the UI uses to read the web of
 * Feiras from the snapshot — own Feiras, web km between Feiras (from `teia.ownKm`), the treaty Feira
 * suggestions ("Sua feira" / "Feira deles"), the build-goods sourcing preview and the pt-BR reasons of
 * the Rotas da Coroa. No React, no window: safe anywhere.
 */
import { freightCost, planSourcing, type SourcingPlan, type SourcingTown } from "@/game/sim/economy/freight";
import type { CityEconView, CrownRouteReason, EconSnapshot, FeiraView, GoodId, TeiaNodeView, TeiaView } from "@/game/sim/economy/types";
import type { PolityId } from "@/game/sim/types";

/** One Feira as the pickers list it: web node id, seat settlement (orders), name, place. */
export interface FeiraOption {
  id: number;
  seat: number;
  name: string;
  lon: number;
  lat: number;
  view: FeiraView | null;
}

/** pt-BR reason of a Rota da Coroa's state. */
export const ROUTE_REASON_TEXT: Readonly<Record<CrownRouteReason, string>> = {
  ok: "Em curso",
  paused: "Pausada",
  noSurplus: "Sem sobra na origem",
  noPath: "Sem caminho pela teia",
  noWealth: "Tesouro sem dinheiro para o frete",
  war: "Guerra no caminho",
  gone: "Feira desfeita",
};

/** Longer tooltip of each reason. */
export const ROUTE_REASON_TIP: Readonly<Record<CrownRouteReason, string>> = {
  ok: "A rota move o bem todo mês e o frete sai do Tesouro.",
  paused: "Você pausou a rota. Retome quando quiser: nada se perde.",
  noSurplus: "A feira de origem não tem sobra do bem (ela guarda um mês do próprio uso). A rota volta sozinha quando sobrar.",
  noPath: "Nenhum caminho aberto pela teia entre as duas feiras (guerra ou ligação perdida). A rota volta sozinha quando a teia reabrir.",
  noWealth: "O Tesouro não tem moedas para o frete deste mês. A rota volta sozinha quando houver dinheiro.",
  war: "Uma das feiras está em guerra no caminho. A rota volta com a paz.",
  gone: "Uma das feiras deixou de existir (cidade perdida ou a teia se refez). Cancele e crie outra rota.",
};

/** The viewer's own Feiras (capital first): from the web when it exists, else from `feiras`. */
export function ownFeiras(s: EconSnapshot, teia: TeiaView | null): FeiraOption[] {
  const out: FeiraOption[] = [];
  const seen = new Set<number>();
  if (teia && teia.ownIds.length) {
    for (const id of teia.ownIds) {
      const n = teia.nodes.find((x) => x.id === id);
      if (!n || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, seat: n.seatSettlementId, name: n.name, lon: n.lon, lat: n.lat, view: s.feiras.find((f) => f.id === id) ?? null });
    }
    return out;
  }
  for (const f of s.feiras) {
    if (f.polityId !== s.polityId || f.seat === "regiao" || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ id: f.id, seat: f.hubSettlementId, name: f.name, lon: f.lon, lat: f.lat, view: f });
  }
  return out;
}

/** Feiras a realm owns or trades in (web nodes; the realm's own seats first), for the "Feira deles" picker. */
export function feirasOfPolity(s: EconSnapshot, teia: TeiaView | null, pid: PolityId): FeiraOption[] {
  const out: FeiraOption[] = [];
  const add = (n: TeiaNodeView) => out.push({ id: n.id, seat: n.seatSettlementId, name: n.name, lon: n.lon, lat: n.lat, view: s.feiras.find((f) => f.id === n.id) ?? null });
  if (teia) {
    for (const n of teia.nodes) if (n.polityId === pid && n.seat !== "regiao") add(n);
    if (!out.length) for (const n of teia.nodes) if (n.memberPolities.includes(pid)) add(n);
  }
  if (!out.length) {
    for (const f of s.feiras) {
      if (f.polityId === pid || f.memberPolities?.includes(pid)) out.push({ id: f.id, seat: f.hubSettlementId, name: f.name, lon: f.lon, lat: f.lat, view: f });
    }
  }
  return out;
}

/**
 * Effective web km between two Feiras from the snapshot's `ownKm` rows (own → every node). A pair with
 * neither end ours falls back to the reverse row; −1 = no path or unknown. 0 for the same Feira.
 */
export function teiaKm(teia: TeiaView | null, a: number, b: number): number {
  if (a === b) return 0;
  if (!teia || !teia.nodes.length) return -1;
  const N = teia.nodes.length;
  const col = (id: number) => {
    for (let j = 0; j < N; j++) if (teia.nodes[j].id === id) return j;
    return -1;
  };
  const ia = teia.ownIds.indexOf(a);
  if (ia >= 0) {
    const j = col(b);
    const v = j >= 0 ? teia.ownKm[ia * N + j] : -1;
    if (v !== undefined && v >= 0) return v;
  }
  const ib = teia.ownIds.indexOf(b);
  if (ib >= 0) {
    const j = col(a);
    const v = j >= 0 ? teia.ownKm[ib * N + j] : -1;
    if (v !== undefined && v >= 0) return v;
  }
  return -1;
}

/** Monthly balance of a good in a Feira (supply − demand), and its surplus (store − keep) when sent. */
function balance(f: FeiraView | null, g: GoodId): { net: number; surplus: number } {
  if (!f) return { net: 0, surplus: 0 };
  const net = (f.supply[g] ?? 0) - (f.demand[g] ?? 0);
  const surplus = f.surplus ? (f.surplus[g] ?? 0) : Math.max(0, net);
  return { net, surplus };
}

/**
 * Treaty Feira suggestions (GDD §6d): importing → our Feira that most lacks the good and theirs with the
 * most surplus; exporting → our Feira with the most surplus and theirs that most lacks it. Ties: the
 * first (capital) Feira. Unknown partner data → their first Feira.
 */
export function pickTreatyFeiras(mine: FeiraOption[], theirs: FeiraOption[], good: GoodId, importing: boolean): { own: number; their: number } {
  const best = (list: FeiraOption[], score: (o: FeiraOption) => number) => {
    let id = list[0]?.seat ?? 0;
    let b = -Infinity;
    for (const o of list) {
      const v = score(o);
      if (v > b + 1e-6) {
        b = v;
        id = o.seat;
      }
    }
    return id;
  };
  const lack = (o: FeiraOption) => -balance(o.view, good).net;
  const spare = (o: FeiraOption) => (o.view ? balance(o.view, good).surplus : -Infinity);
  return importing ? { own: best(mine, lack), their: best(theirs, spare) } : { own: best(mine, spare), their: best(theirs, (o) => (o.view ? lack(o) : -Infinity)) };
}

/** Monthly freight of a treaty or route preview (same formula as the sim). */
export function previewFreight(qty: number, km: number, straightKm = 0): number {
  return freightCost(qty, km >= 0 ? km : straightKm * 1.5);
}

/** Straight-line km between two points (great circle, for the no-path fallback). */
export function straightKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((dLon * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Sourcing preview of a crown build in city `c` (approximate: city stocks arrive every ~10 days).
 * Same order as the sim: celeiro → towns of the same Feira (free) → other Feiras with national freight.
 */
export function previewSourcing(
  c: CityEconView,
  cities: readonly CityEconView[],
  goods: readonly { good: GoodId; qty: number }[],
  teia: TeiaView | null,
  capitalFeira: number,
  national: boolean,
): SourcingPlan {
  const town = (x: CityEconView): SourcingTown => ({ sid: x.settlementId, feira: x.feiraNode || capitalFeira, stock: x.stock });
  return planSourcing(town(c), goods, cities.map(town), (a, b) => teiaKm(teia, a, b), national);
}
