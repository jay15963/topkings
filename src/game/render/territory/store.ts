/**
 * GDD §6f view state shared between the HUD and the territory layer (no three.js, no window at module
 * top level). The HUD writes it (city card "Ver área", the selected colonist's founding preview); the
 * territory layer (./index.ts) reads it every frame and redraws when `overlaySerial()` changes.
 */

/** A resource node to ring on the map (lon/lat of the deposit). */
export interface AreaNode {
  lon: number;
  lat: number;
  good: number;
  /** "mine" = gold ring (serves the town); "lost" = red ring (a founding would take it away). */
  tone: "mine" | "lost";
}

/** City card "Ver área": the town's territory (outline + soft fill) and its 100 km safety circle. */
export interface CityAreaFocus {
  id: number;
  polityId: number;
  lon: number;
  lat: number;
  name: string;
  /** Safety radius, km (100). */
  km: number;
  /** Territory cells from the query (fallback while the map's city layer has not arrived). */
  cells: number[];
  nodes: AreaNode[];
}

/** Founding preview at the selected colonist (worker query foundPreview). */
export interface FoundOverlay {
  armyId: number;
  lon: number;
  lat: number;
  ok: boolean;
  text: string;
  /** Cells the new town would own at once. */
  cells: number[];
  /** Own towns that would lose cells. */
  losers: number[];
  /** Nodes that would change hands. */
  nodes: AreaNode[];
  safeKm: number;
}

let area: CityAreaFocus | null = null;
let found: FoundOverlay | null = null;
let serial = 1;
const listeners = new Set<() => void>();

function bump(): void {
  serial++;
  listeners.forEach((f) => f());
}

export function setCityArea(a: CityAreaFocus | null): void {
  area = a;
  bump();
}
export function getCityArea(): CityAreaFocus | null {
  return area;
}
export function setFoundOverlay(f: FoundOverlay | null): void {
  if (f === found) return;
  found = f;
  bump();
}
export function getFoundOverlay(): FoundOverlay | null {
  return found;
}
/** Changes whenever the area focus or the founding preview changes. */
export function overlaySerial(): number {
  return serial;
}
/** Subscribe to changes; returns the unsubscribe function. */
export function onTerritoryOverlay(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
