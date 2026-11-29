/**
 * Sim events → notices and sounds (lead; docs/M1-SPEC.md §5 "Event routing"). Replaces the M0 demo
 * omens: with the worker running, every notice comes from a real Chronicle event. Pure functions:
 * GameRoot calls them.
 */
import type { NoticeInput, SfxName } from "../core/types";
import { BIRTH_EVENT_TYPES, type ChronicleEvent, type LineageId } from "../sim/types";

/** What the router needs to know about the watched band (refreshed by GameRoot on every snapshot). */
export interface FollowContext {
  lineage: LineageId;
  /** Capitals (lon/lat) of every living polity of the followed lineage. */
  capitals: readonly { lon: number; lat: number }[];
}

/**
 * GDD §2 "Civ nasce a ≤30 dias de viagem da sua fronteira → Frear". The main thread has no travel
 * graph, so 30 days ≈ 30 × 15 km/day on open ground, measured from the lineage's capitals plus a
 * typical realm radius.
 */
export const NEAR_BIRTH_KM = 30 * 15 + 250;

const R_KM = 6371;
const RAD = Math.PI / 180;

function greatCircleKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function isOurs(e: ChronicleEvent, f: FollowContext): boolean {
  return f.lineage !== 0 && e.lineages.includes(f.lineage);
}

function nearUs(e: ChronicleEvent, f: FollowContext): boolean {
  for (const c of f.capitals) if (greatCircleKm(c.lon, c.lat, e.place.lon, e.place.lat) <= NEAR_BIRTH_KM) return true;
  return false;
}

/**
 * Notice for a Chronicle event, or null (Crônica only). Categories follow the Leis do Tempo (GDD §2):
 * - followed lineage involved (importance ≥ 1): the event's own category (revolt pauses, civBirth slows…);
 * - a civ born near the followed lineage (importance ≥ 2): "civBirth" (Frear);
 * - elsewhere: "distant" (Avisar) for importance ≥ 2 births and every importance-3 event; the rest
 *   lives only in the Crônica. Distant news never slows the clock, so speed 5 keeps its pace.
 */
export function noticeForEvent(e: ChronicleEvent, follow: FollowContext): NoticeInput | null {
  const ours = isOurs(e, follow);
  const birth = BIRTH_EVENT_TYPES.includes(e.type);
  if (ours ? e.importance < 1 : !(e.importance >= 3 || (birth && e.importance >= 2))) return null;
  const category = ours ? e.category : birth && nearUs(e, follow) ? "civBirth" : "distant";
  return {
    category,
    title: e.title,
    body: e.text,
    lon: e.place.lon,
    lat: e.place.lat,
    sourceKey: `sim:${e.type}:${e.actors[0] ?? 0}`,
    eventId: e.id,
    kind: e.type,
    polityId: e.actors[0],
  };
}

/** One-shot sound for an event (null = silent; the notice chime or the Crônica ink covers it). */
export function sfxForEvent(e: ChronicleEvent, follow: FollowContext): SfxName | null {
  const ours = isOurs(e, follow);
  switch (e.type) {
    case "tribalUnion":
    case "exodus":
      return e.importance >= 2 || ours ? "stamp" : null;
    case "secession":
    case "collapse":
      return e.importance >= 2 || ours ? "crack" : null;
    case "colony":
      return e.importance >= 2 || ours ? "colony" : null;
    case "cityGrew":
    case "cityFounded":
      return ours ? "cityGrow" : null;
    case "numeBorn":
    case "numeSplit":
      return e.importance >= 2 || ours ? "numeBorn" : null;
    case "nascenteCaptured":
    case "nascenteRelit":
      return ours || e.importance >= 3 ? "lumeGain" : null;
    case "nascenteDepleted":
    case "minguante":
      return e.importance >= 2 || ours ? "lumeFade" : null;
    case "lacuna":
      return "lacuna";
    default:
      return null;
  }
}

/**
 * Sound budget: at speed 5 births arrive every few seconds; never stack more than one event voice
 * per `minGapS` real seconds (followed-lineage and importance-3 sounds always play).
 */
export class SfxGate {
  private last = -Infinity;
  constructor(private readonly minGapS = 1.2) {}
  allow(nowS: number, e: ChronicleEvent, follow: FollowContext): boolean {
    if (e.importance >= 3 || isOurs(e, follow)) {
      this.last = nowS;
      return true;
    }
    if (nowS - this.last < this.minGapS) return false;
    this.last = nowS;
    return true;
  }
}
