/**
 * March-neighbours of the player's realm (docs/M2-SPEC.md §12, user decision 2026-12-01, option b):
 * two tribe-or-larger realms are neighbours for war when a host from one can reach the other's nearest
 * settlement within WAR_REACH_DAYS days of march. Bands can never be attacked (Decision 4).
 *
 * The sim's own list (route cost from war/path, cached per year) is read from the player's
 * `RealmEconomy.marchNeighbours` when the worker sends it (contract requested from the lead/sim-crown).
 * Until then the HUD estimates it from the settlement block: the nearest pair of settlements (great
 * circle) × a terrain detour factor ÷ the era's march speed, marked as an estimate ("≈") in the UI.
 * Cached per (player, a.S. year), like the sim's.
 */
import { marchKmPerDay, type PolityId, type RealmEconomy } from "@/game/sim/types";
import type { SimHud } from "../simHud";

export interface MarchNeighbour {
  polityId: PolityId;
  /** Days of march from our nearest settlement to theirs. */
  days: number;
  /** True when the number is the sim's route cost; false = HUD estimate. */
  exact: boolean;
}

/** The sim's list, when the worker sends it (optional field; see the module doc). */
type RealmWithReach = RealmEconomy & {
  marchNeighbours?: { polityId: PolityId; days: number }[];
  warReachDays?: number;
};

/** Fallback reach (days) while the sim does not send its WAR_REACH_DAYS. */
export const FALLBACK_REACH_DAYS = 60;
/** Roads are never straight: mean route km ÷ great-circle km over mixed terrain. */
const DETOUR = 1.3;
/** At most this many rows in the realm card. */
export const MAX_LISTED = 6;

function km(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const r = Math.PI / 180;
  let dLon = bLon - aLon;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const x = dLon * Math.cos(((aLat + bLat) / 2) * r);
  return Math.hypot(x, bLat - aLat) * 111.2;
}

let cache: { key: string; list: MarchNeighbour[] } | null = null;

/** The reach in days the list uses (the sim's when it sends one). */
export function reachDays(realm: RealmEconomy | null): number {
  const r = realm as RealmWithReach | null;
  return r?.warReachDays && r.warReachDays > 0 ? r.warReachDays : FALLBACK_REACH_DAYS;
}

/**
 * Tribe-or-larger realms within reach of `player`, nearest first. Realms already at war with us are
 * always included (with their distance, or −1 if unknown) so the list doubles as "who we fight".
 */
export function marchNeighbours(hud: SimHud, realm: RealmEconomy | null, player: PolityId, atWar: readonly PolityId[] = []): MarchNeighbour[] {
  if (!player) return [];
  const r = realm as RealmWithReach | null;
  if (r?.marchNeighbours) {
    const list = r.marchNeighbours
      .filter((n) => n.polityId !== player && hud.polity(n.polityId)?.stage !== "band")
      .map((n) => ({ polityId: n.polityId, days: Math.max(1, Math.round(n.days)), exact: true }));
    // An enemy beyond the sim's list (out of reach, or a band that attacked us): the HUD estimate.
    const missing = atWar.filter((id) => !list.some((n) => n.polityId === id));
    if (missing.length) {
      const year = Math.floor(hud.yearAS);
      const key = `x${player}:${year}:${missing.join(",")}`;
      if (!cache || cache.key !== key) cache = { key, list: estimate(hud, player, year, missing) };
      const est = cache.list;
      for (const id of missing) list.push(est.find((n) => n.polityId === id) ?? { polityId: id, days: -1, exact: false });
    }
    return list.sort((a, b) => (a.days < 0 ? 1e9 : a.days) - (b.days < 0 ? 1e9 : b.days) || a.polityId - b.polityId);
  }
  const year = Math.floor(hud.yearAS);
  const key = `${player}:${year}:${atWar.join(",")}`;
  if (cache && cache.key === key) return cache.list;
  const list = estimate(hud, player, year, atWar);
  cache = { key, list };
  return list;
}

function estimate(hud: SimHud, player: PolityId, yearAS: number, atWar: readonly PolityId[]): MarchNeighbour[] {
  const s = hud.settlements;
  if (!s || !s.count) return [];
  const mineLon: number[] = [];
  const mineLat: number[] = [];
  for (let i = 0; i < s.count; i++)
    if (s.polityId[i] === player) {
      mineLon.push(s.lon[i]);
      mineLat.push(s.lat[i]);
    }
  if (!mineLon.length) {
    const me = hud.polity(player);
    if (!me) return [];
    mineLon.push(me.capitalLon);
    mineLat.push(me.capitalLat);
  }
  const best = new Map<PolityId, number>();
  for (let i = 0; i < s.count; i++) {
    const pid = s.polityId[i];
    if (!pid || pid === player) continue;
    let d = best.get(pid) ?? Infinity;
    const lon = s.lon[i];
    const lat = s.lat[i];
    for (let j = 0; j < mineLon.length; j++) {
      // Cheap reject before the trig: 1° of latitude ≈ 111 km.
      if (Math.abs(lat - mineLat[j]) * 111.2 >= d) continue;
      const k = km(mineLon[j], mineLat[j], lon, lat);
      if (k < d) d = k;
    }
    best.set(pid, d);
  }
  const speed = marchKmPerDay(yearAS);
  const out: MarchNeighbour[] = [];
  for (const [pid, d] of best) {
    const p = hud.polity(pid);
    if (!p || (p.stage === "band" && !atWar.includes(pid))) continue;
    const days = Math.max(1, Math.ceil((d * DETOUR) / speed));
    if (days <= FALLBACK_REACH_DAYS || atWar.includes(pid)) out.push({ polityId: pid, days, exact: false });
  }
  for (const id of atWar) if (!out.some((n) => n.polityId === id)) out.push({ polityId: id, days: -1, exact: false });
  return out.sort((a, b) => (a.days < 0 ? 1e9 : a.days) - (b.days < 0 ? 1e9 : b.days) || a.polityId - b.polityId);
}

/** "a 12 dias de marcha" / "a ≈ 12 dias de marcha" / "a 1 dia de marcha". */
export function marchText(n: MarchNeighbour): string {
  if (n.days < 0) return "distância desconhecida";
  return `a ${n.exact ? "" : "≈ "}${n.days} ${n.days === 1 ? "dia" : "dias"} de marcha`;
}
