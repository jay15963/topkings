/**
 * Fly-to widths for the HUD (GDD §2 zoom bands; decision 2026-11-29: the closest zoom is ~50 km, so
 * a city can be shown up close). The renderer clamps to its own MIN_WIDTH_KM, so asking for less is
 * harmless while that limit is still higher.
 */

/** A city, capital or camp: close enough to see the miniature and its fields (~100 km across). */
export const CITY_FLY_WIDTH_KM = 110;
/** A Nascente / Lume site: the spring and the land around it. */
export const SITE_FLY_WIDTH_KM = 600;
/** A realm-sized event (births, unions, secessions, colonies…): the region around it. */
export const REGION_FLY_WIDTH_KM = 2400;
/** A world-scale event (the Lacuna, the Minguante, the Silêncio). */
export const WORLD_FLY_WIDTH_KM = 9000;

const CITY_KINDS = new Set(["cityFounded", "cityGrew", "capitalMoved"]);
const SITE_KINDS = new Set(["nascenteCaptured", "nascenteDepleted", "nascenteRelit"]);
const WORLD_KINDS = new Set(["lacuna", "minguante", "silence"]);

/** How wide the camera should land for a Chronicle event / notice of this kind (ChronicleEventType or other). */
export function flyWidthFor(kind: string | undefined): number {
  if (kind && CITY_KINDS.has(kind)) return CITY_FLY_WIDTH_KM;
  if (kind && SITE_KINDS.has(kind)) return SITE_FLY_WIDTH_KM;
  if (kind && WORLD_KINDS.has(kind)) return WORLD_FLY_WIDTH_KM;
  return REGION_FLY_WIDTH_KM;
}
