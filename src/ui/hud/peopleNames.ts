/**
 * Display-side capitalisation of people names (GDD §4 "Povos que chegam").
 * The sim builds people names as "os <ethnonym>" with a lowercase ethnonym ("os krulbes"); the
 * Chronicle and notices show them as proper names ("os Krulbes", "Os Krulbes fundam um povo novo").
 * Idempotent: running it twice on the same event changes nothing.
 */
import { ARRIVAL_EVENT_TYPES, type ArrivalInfo, type ChronicleEvent } from "@/game/sim/types";

const L = "\\p{L}";
// Where the sim puts "<os> <people>" in arrival titles/texts.
const FINDERS: RegExp[] = [
  new RegExp(`\\bchegam os (${L}[${L}'-]*)`, "giu"),
  new RegExp(`(?:^|[,:;.]\\s*)os (${L}[${L}'-]*) (?:fundam|se assentam|seguiram)`, "giu"),
];

const upper = (w: string): string => w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Ethnonyms seen in the snapshot's arrivals list (kept: the arrival leaves the list once it ends). */
const known = new Set<string>();

export function rememberArrivalPeople(arrivals: readonly ArrivalInfo[] | undefined): void {
  if (!arrivals) return;
  for (const a of arrivals) {
    const m = /^(?:os|as)\s+(.+)$/iu.exec(a.people.trim());
    if (m && known.size < 4096) known.add(m[1].toLocaleLowerCase("pt-BR"));
  }
}

function capitalizeIn(s: string, words: Iterable<string>): string {
  let out = s;
  for (const w of words) {
    const re = new RegExp(`(^|[^${L}])((?:os|as) )${escape(w)}(?![${L}])`, "giu");
    out = out.replace(re, (_m, pre: string, art: string) => `${pre}${art}${upper(w)}`);
  }
  return out;
}

/** Capitalise people names in an event's title and text (in place). Returns the same event. */
export function capitalizePeopleNames(e: ChronicleEvent): ChronicleEvent {
  const words = new Set<string>();
  if (ARRIVAL_EVENT_TYPES.includes(e.type)) {
    for (const src of [e.title, e.text])
      for (const re of FINDERS) for (const m of src.matchAll(re)) words.add(m[1].toLocaleLowerCase("pt-BR"));
  }
  const lower = `${e.title}\n${e.text}`.toLocaleLowerCase("pt-BR");
  for (const w of known) if (lower.includes(`os ${w}`)) words.add(w);
  if (!words.size) return e;
  // Longest first so a name that prefixes another does not split it.
  const list = [...words].sort((a, b) => b.length - a.length);
  e.title = capitalizeIn(e.title, list);
  e.text = capitalizeIn(e.text, list);
  return e;
}
