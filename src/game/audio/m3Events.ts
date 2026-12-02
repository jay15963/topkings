/**
 * Chronicle events that get a dedicated M3 voice (audio/engine/m3sounds) instead of the generic one.
 * Same audibility rule as sfxForEvent: our lineage, or an important enough world event.
 */
import type { ChronicleEvent } from "@/game/sim/types";
import type { M3SfxName } from "./engine/m3sounds";

export function m3SfxForEvent(e: ChronicleEvent, lineage: number): M3SfxName | null {
  const ours = lineage !== 0 && e.lineages.includes(lineage);
  switch (e.type) {
    case "numeSplit":
      return /cisma/i.test(e.title) && (ours || e.importance >= 2) ? "cisma" : null;
    case "elipse":
      return "elipse";
    case "seculoCalado":
      return "era";
    case "eraOmen":
      return ours || e.importance >= 3 ? "era" : null;
    case "heroBorn":
      return ours || e.importance >= 3 ? "heroBorn" : null;
    case "prophecy":
      return ours || e.importance >= 3 ? "prophecy" : null;
    case "reiNume":
      return ours || e.importance >= 3 ? "reiNume" : null;
    case "mandato":
      return ours ? "mandato" : null;
    case "marriage":
    case "federation":
    case "personalUnion":
      return ours ? "letter" : null;
    default:
      return null;
  }
}
