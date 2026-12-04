/**
 * The map-click router (ui-hud). One place decides what a plain map tap opens, so that a single
 * card answers it:
 *  - a tap on (or within a small screen radius of) one of OUR settlements opens that city's window
 *    (econ `setCity`) and folds the realm card;
 *  - a tap on a FOREIGN settlement, or anywhere on a realm's territory (owner or band camp), opens
 *    that realm: our own realm card (CivCard), or the diplomacy card for a foreign one (civSelect →
 *    EconHud → DiploCard);
 *  - a tap on empty land or sea closes the cards.
 *  - in the map mode Teia (M5), a tap on a Feira medallion opens that Feira's window.
 * Taps on units and taps while an order flow is armed (selected host, camp, colonists, fleet pick)
 * belong to those flows and are ignored here. CivCard owns the bus subscription.
 */
import type { Bus } from "@/game/core/bus";
import { SIM_CELL_KM_Y, type PolityId, type SettlementBlock, type SimHit } from "@/game/sim/types";
import type { CrownStore } from "./crown/crownStore";
import { attachEcon } from "./economy/econStore";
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
