/**
 * Sim events → notices and sounds (lead; docs/M1-SPEC.md §5 "Event routing"). Replaces the M0 demo
 * omens: with the worker running, every notice comes from a real Chronicle event. Pure functions:
 * GameRoot calls them.
 */
import type { NoticeInput, SfxName } from "../core/types";
import type { ExtraSfxName } from "../audio/AudioEngine";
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

/** True when the event touches the followed lineage (always visible to the player). */
export function isFollowedEvent(e: ChronicleEvent, f: FollowContext): boolean {
  return isOurs(e, f);
}

function nearUs(e: ChronicleEvent, f: FollowContext): boolean {
  for (const c of f.capitals) if (greatCircleKm(c.lon, c.lat, e.place.lon, e.place.lat) <= NEAR_BIRTH_KM) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------
// GDD §4 "Povos que chegam": arrival events. The sim owner adds the event types; until their exact
// names settle, recognise them by type name (several spellings) and by the Chronicle templates
// ("Chegam os X às margens de Y" / "Os X se assentam na fronteira de Y" / "Os X fundam um povo novo").
// ---------------------------------------------------------------------------------------------

/** arrive = a band reached the land · settle = it joined a civ as a border minority · found = a new people. */
export type ArrivalPhase = "arrive" | "settle" | "found";
/** Pseudo-kinds used by notices / glyphs / fly widths for arrival events. */
export const ARRIVAL_KIND: Record<ArrivalPhase, string> = { arrive: "arrivalComing", settle: "arrivalSettled", found: "arrivalFounded" };
const ARRIVAL_KINDS = new Set(Object.values(ARRIVAL_KIND));

const TYPE_PHASE: Record<string, ArrivalPhase> = {
  arrivalComing: "arrive",
  arrival: "arrive",
  arrive: "arrive",
  bandArrived: "arrive",
  bandArrives: "arrive",
  bandArrival: "arrive",
  peopleArrived: "arrive",
  migrantsArrived: "arrive",
  migration: "arrive",
  arrivalSettled: "settle",
  bandSettled: "settle",
  settled: "settle",
  settle: "settle",
  minoritySettled: "settle",
  arrivalJoined: "settle",
  bandJoined: "settle",
  arrivalFounded: "found",
  bandFounded: "found",
  newPeople: "found",
  arrivalFounds: "found",
};

export function arrivalPhase(e: Pick<ChronicleEvent, "type" | "title" | "text">): ArrivalPhase | null {
  const t = e.type as string;
  const byType = TYPE_PHASE[t];
  if (byType) return byType;
  const s = `${e.title} ${e.text}`;
  if (/fundam um povo novo/i.test(s) && !/^(exodus|secession|collapse|colony|tribalUnion)$/.test(t)) return "found";
  if (/se assentam/i.test(s)) return "settle";
  if (/^chegam|chegam os/i.test(s)) return "arrive";
  if (/arriv|migra/i.test(t)) return "arrive";
  if (/settl/i.test(t)) return "settle";
  return null;
}

/** True for the notice/glyph pseudo-kinds of arrival events. */
export function isArrivalKind(kind: string | undefined): boolean {
  return !!kind && ARRIVAL_KINDS.has(kind);
}

/** Arrival sound (throttled inside the audio engine: one hoof run per ~6 s, one settling per ~4 s). */
export function arrivalSfx(e: ChronicleEvent, follow: FollowContext): ExtraSfxName | null {
  const ph = arrivalPhase(e);
  if (!ph) return null;
  // Far away and minor: the notice/Chronicle carries it silently, unless it touches the followed lineage.
  if (!isOurs(e, follow) && e.importance < 1) return null;
  return ph === "arrive" ? "arrive" : "settle";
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
  const arrival = arrivalPhase(e);
  const birth = BIRTH_EVENT_TYPES.includes(e.type) || arrival === "found";
  // M2a (docs/M2-SPEC.md §9.11): far-away wars and peaces of importance ≥ 2 and battles ≥ 20k men
  // (importance ≥ 2) are distant news too.
  const farWar = WAR_NEWS.has(e.type) && e.importance >= 2;
  // Arrivals are news even when minor (importance ≥ 1): the world filling up is the point (GDD §4).
  const show = ours ? e.importance >= 1 : e.importance >= 3 || farWar || (birth && e.importance >= 2) || (arrival !== null && e.importance >= 1);
  if (!show) return null;
  const category = ours ? e.category : birth && nearUs(e, follow) ? "civBirth" : "distant";
  const kind = arrival ? ARRIVAL_KIND[arrival] : e.type;
  return {
    category,
    title: e.title,
    body: e.text,
    lon: e.place.lon,
    lat: e.place.lat,
    sourceKey: `sim:${kind}:${e.actors[0] ?? 0}`,
    eventId: e.id,
    kind,
    polityId: e.actors[0],
  };
}

/** M2a event types that make distant news at importance ≥ 2 (§9.11). */
const WAR_NEWS: ReadonlySet<string> = new Set(["warDeclared", "peace", "battle", "siegeFell"]);

/** One-shot sound for an event (null = silent; the notice chime or the Crônica ink covers it). */
export function sfxForEvent(e: ChronicleEvent, follow: FollowContext): SfxName | null {
  const ours = isOurs(e, follow);
  switch (e.type) {
    // ---- M2a "A Coroa" (docs/M2-SPEC.md §10). The player's battle outcomes are voiced by the
    // battle card (it knows the side); unit alerts by the crown HUD (bus warAlert). ----
    case "dynastyFounded":
      return ours ? "dynasty" : null;
    case "rulerDied":
    case "lineageExtinct":
      return ours ? "rulerDied" : null;
    case "rulerCrowned":
      // The crown lands on the heir a beat after the bell: voiced by the succession sheet (CrownMoments).
      return null;
    case "heirFollowed":
      return ours ? "follow" : null;
    case "warDeclared":
      return ours || e.importance >= 3 ? "warDeclared" : null;
    case "peace":
      return ours || e.importance >= 3 ? "peace" : null;
    case "siegeBegan":
      return ours ? "siegeBegin" : null;
    case "siegeFell":
      return ours || e.importance >= 3 ? "siegeFell" : null;
    case "colonyFounded":
      return ours ? "colony" : null;
    case "prodigy":
      return ours || e.importance >= 2 ? (/tremor/i.test(`${e.title} ${e.text}`) ? "tremor" : "tormenta") : null;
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
