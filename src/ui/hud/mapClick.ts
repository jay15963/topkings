/**
 * The map-click router (ui-hud). One place decides what a plain map tap opens, so that a single
 * card answers it:
 *  - a tap on (or within a small screen radius of) one of OUR settlements opens that city's window
 *    (econ `setCity`) and folds the realm card;
 *  - a tap on a FOREIGN settlement, or anywhere on a realm's territory (owner or band camp), opens
 *    that realm: our own realm card (CivCard), or the diplomacy card for a foreign one (civSelect →
 *    EconHud → DiploCard);
 *  - a tap on empty land or sea closes the cards.
 *  - in the map mode Teia (M5), a tap on a Feira medallion opens that Feira's window;
 *  - in the map mode Feiras, a tap on land inside a Feira's tinted region (no town under it) opens
 *    that Feira's card on its Estoque page (lowest priority: towns and units win).
 * Taps on units and taps while an order flow is armed (selected host, camp, colonists, fleet pick)
 * belong to those flows and are ignored here. CivCard owns the bus subscription.
 */
import type { Bus } from "@/game/core/bus";
import { SIM_CELL_KM_Y, type PolityId, type SettlementBlock, type SimHit } from "@/game/sim/types";
import type { CrownStore } from "./crown/crownStore";
import { attachEcon, cityFeira } from "./economy/econStore";
import { ownFeiras } from "./economy/teiaPick";
import { attachNavy } from "./navy/navyView";
import { attachM5 } from "./diplo/m5View";
import { attachSimHud } from "./simHud";

/** Medallion hit radius in the Teia mode (screen px; the medallions keep a fixed pixel size). */
const TEIA_TAP_PX = 18;
/**
 * M5 Teia: in the Teia map mode, the Feira medallion nearest the tap (screen radius), or 0. Only Feiras
 * of known realms (or our own) answer, like the map draws them.
 */
export function teiaTap(bus: Bus, lon: number, lat: number): number {
  const econ = attachEcon(bus);
  const teia = econ.teia;
  if (!teia || attachSimHud(bus).mapMode !== "teia") return 0;
  const vw = typeof window !== "undefined" ? Math.max(1, window.innerWidth) : 1600;
  const r = Math.max(30, (econ.viewKm / vw) * TEIA_TAP_PX);
  const k = Math.cos((lat * Math.PI) / 180);
  const m5 = attachM5(bus);
  const me = econ.player;
  let best = 0;
  let bestD = r * r;
  for (const n of teia.nodes) {
    if (n.polityId !== me && !m5.knows(n.polityId) && !teia.ownIds.includes(n.id) && !n.memberPolities.some((p) => m5.knows(p))) continue;
    let dLon = n.lon - lon;
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    const dx = dLon * 111.2 * k;
    const dy = (n.lat - lat) * 111.2;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = n.id;
    }
  }
  return best;
}

/**
 * Weight of a town's tint at which the Feiras map region still counts as "inside" (the wash splats each
 * town with exp(−d² / (r² / 2)), r = 110 + 45 × stage km; 0.25 ≈ 0.83 r, where the colour reads well).
 */
const FEIRA_REGION_MIN_W = 0.25;

function sortedHas(ids: Uint32Array, id: number): boolean {
  let lo = 0;
  let hi = ids.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (ids[m] === id) return true;
    if (ids[m] < id) lo = m + 1;
    else hi = m - 1;
  }
  return false;
}

/**
 * The Feira whose tinted region (map mode Feiras) covers a tap, or −1. The region is drawn per town
 * (the strongest splat wins), so the town whose tint is strongest at the tap decides: one of ours →
 * the Feira it trades in; a known foreign realm's → that realm's Feira nearest the town (web node or
 * listed Feira). Feira ids are web node ids (the capital fallback may be 0).
 */
export function feiraRegionAt(bus: Bus, lon: number, lat: number): number {
  const econ = attachEcon(bus);
  const s = econ.snap;
  const b = attachSimHud(bus).settlements;
  if (!s || !b || !b.count) return -1;
  const map = econ.map;
  const k = Math.cos((lat * Math.PI) / 180);
  let best = -1;
  let bestW = FEIRA_REGION_MIN_W;
  const n = Math.min(b.count, b.id.length, b.lon.length);
  for (let i = 0; i < n; i++) {
    if (!b.polityId[i]) continue;
    let dLon = b.lon[i] - lon;
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    const dx = dLon * 111.2 * k;
    const dy = (b.lat[i] - lat) * 111.2;
    const r = 110 + 45 * b.stage[i];
    const w = Math.exp(-(dx * dx + dy * dy) / (r * r * 0.5));
    if (w <= bestW) continue;
    // only towns the map tints (settled peoples the economy tracks)
    if (map && map.ids.length && !sortedHas(map.ids, b.id[i])) continue;
    bestW = w;
    best = i;
  }
  if (best < 0) return -1;
  const sid = b.id[best];
  const pol = b.polityId[best];
  const me = s.polityId;
  if (me && pol === me) {
    const c = econ.cities.find((x) => x.settlementId === sid);
    if (c) return cityFeira(c);
    const cap = ownFeiras(s, econ.teia)[0];
    return cap ? cap.id : s.feiras.length ? s.feiras[0].id : -1;
  }
  if (me && !attachM5(bus).knows(pol)) return -1;
  // a foreign realm: its Feira nearest the town (the web when it exists, else the listed Feiras)
  const tLon = b.lon[best];
  const tLat = b.lat[best];
  const kt = Math.cos((tLat * Math.PI) / 180);
  const d2 = (fLon: number, fLat: number) => {
    let dl = fLon - tLon;
    if (dl > 180) dl -= 360;
    else if (dl < -180) dl += 360;
    return (dl * kt) ** 2 + (fLat - tLat) ** 2;
  };
  let id = -1;
  let bestD = Infinity;
  for (const nd of econ.teia?.nodes ?? []) {
    if (nd.polityId !== pol && !nd.memberPolities.includes(pol)) continue;
    const d = d2(nd.lon, nd.lat);
    if (d < bestD) {
      bestD = d;
      id = nd.id;
    }
  }
  if (id >= 0) return id;
  for (const f of s.feiras) {
    if (f.polityId !== pol && !(f.memberPolities ?? []).includes(pol)) continue;
    const d = d2(f.lon, f.lat);
    if (d < bestD) {
      bestD = d;
      id = f.id;
    }
  }
  return id;
}

/** In the map mode Feiras, the Feira region under a tap opens its card (Estoque page); true if it did. */
export function feiraRegionTap(bus: Bus, lon: number, lat: number): boolean {
  if (attachSimHud(bus).mapMode !== "feiras") return false;
  const id = feiraRegionAt(bus, lon, lat);
  if (id < 0) return false;
  attachEcon(bus).openWindow({ kind: "feira", id, view: "estoque" });
  return true;
}

/** Settlements are only picked up to this camera width (city plates still read on screen). */
export const CITY_TAP_MAX_KM = 8000;
/** Click radius around a settlement, in screen pixels. */
export const CITY_TAP_PX = 26;
/** Floor of that radius in km: the settlement's own cell (structures keep a fixed world size). */
const CITY_TAP_MIN_KM = SIM_CELL_KM_Y * 0.6;

/** True while another flow owns map taps (selected host, Seguir pick, camp, colonists, fleet pick). */
export function mapTapBusy(bus: Bus, crown: CrownStore): boolean {
  if (crown.selected || crown.camp || crown.colonistFrom || crown.followPick) return true;
  const navy = attachNavy(bus);
  // a selected fleet owns taps like a selected host (destination, then confirm)
  return !!navy.selected;
}

/** Nearest settlement of any realm within `radiusKm` of the tap (at least the settlement's cell), or 0. */
export function nearestSettlement(b: SettlementBlock | null | undefined, lon: number, lat: number, radiusKm: number): number {
  if (!b || !b.count) return 0;
  const r = Math.max(radiusKm, CITY_TAP_MIN_KM);
  const k = Math.cos((lat * Math.PI) / 180);
  let best = 0;
  let bestD = r * r;
  const n = Math.min(b.count, b.id.length, b.lon.length);
  for (let i = 0; i < n; i++) {
    let dLon = b.lon[i] - lon;
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    const dx = dLon * 111.2 * k;
    const dy = (b.lat[i] - lat) * 111.2;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = b.id[i];
    }
  }
  return best;
}

function settlementOwner(b: SettlementBlock | null | undefined, id: number): PolityId {
  if (!b) return 0;
  const n = Math.min(b.count, b.id.length);
  for (let i = 0; i < n; i++) if (b.id[i] === id) return b.polityId[i];
  return 0;
}

/**
 * Route a plain tap while the player rules a realm. `sid` is the settlement under the click radius
 * (0 = none / too far out). `cardOpen`: our realm card is showing (so an empty tap must close it).
 */
export function routeRealmTap(bus: Bus, player: PolityId, hit: SimHit, sid: number, cardOpen: boolean, settlements: SettlementBlock | null): void {
  const econ = attachEcon(bus);
  // M5 Teia: in the Teia mode a Feira medallion wins over the town under it.
  const feira = teiaTap(bus, hit.lon, hit.lat);
  if (feira) {
    econ.openWindow({ kind: "feira", id: feira });
    return;
  }
  if (sid) {
    const owner = settlementOwner(settlements, sid) || (sid === hit.settlementId ? hit.owner || hit.bandId : 0);
    if (owner === player && econ.cities.some((c) => c.settlementId === sid)) {
      if (cardOpen || attachM5(bus).diploId) bus.emit("civSelect", { polityId: 0 });
      econ.setCity(sid);
      return;
    }
    if (owner) {
      if (econ.cityId && !econ.open) econ.setCity(0);
      bus.emit("civSelect", { polityId: owner });
      return;
    }
  }
  // Map mode Feiras: land inside a Feira's region (no town under the tap) opens that Feira's card.
  const region = attachSimHud(bus).mapMode === "feiras" ? feiraRegionAt(bus, hit.lon, hit.lat) : -1;
  if (region >= 0) {
    if (econ.cityId && !econ.open) econ.setCity(0);
    if (cardOpen || attachM5(bus).diploId) bus.emit("civSelect", { polityId: 0 });
    econ.openWindow({ kind: "feira", id: region, view: "estoque" });
    return;
  }
  const owner = hit.owner || hit.bandId;
  if (owner) {
    if (econ.cityId && !econ.open) econ.setCity(0);
    bus.emit("civSelect", { polityId: owner });
    return;
  }
  // Empty land or sea: close what this router opened.
  if (econ.cityId && !econ.open) econ.setCity(0);
  if (cardOpen || attachM5(bus).diploId) bus.emit("civSelect", { polityId: 0 });
}
