/**
 * CPU list of Nascente monument footprints (lon, lat, radius in km) so other layers (vegetation,
 * cities, roads) can keep the ground under a monument clear. Radii are FIXED km (GDD §3/§9 rule 1),
 * from the same lumeFootprintKm() twin the shaders use, plus a small clearing margin.
 * Pure data (no GPU / window access): safe to call anywhere on the CPU.
 */
import type { Nascente, NascenteType } from "../../core/types";
import { lumeFootprintKm } from "./glsl";

export interface LumeFootprint {
  id: number;
  type: NascenteType;
  lon: number;
  lat: number;
  /** Clearing radius in km (monument footprint radius × margin). */
  radiusKm: number;
}

/** Type index order of lumeTypeKm() in glsl.ts (mirror of TYPE_INDEX in monuments.ts). */
const TYPE_ORDER: Record<NascenteType, number> = { fornalha: 0, encontro: 1, agulha: 2, fenda: 3, veu: 4, cicatriz: 5 };

/** Extra clearing around each monument, as a factor of its footprint radius. */
const MARGIN = 1.2;

/** Monument footprints for every Nascente in the world assets (or a bare list of Nascentes). */
export function lumeFootprints(src: { nascentes: readonly Nascente[] } | readonly Nascente[]): LumeFootprint[] {
  const list: readonly Nascente[] = Array.isArray(src) ? (src as readonly Nascente[]) : (src as { nascentes: readonly Nascente[] }).nascentes;
  return list.map((n) => ({
    id: n.id,
    type: n.type,
    lon: n.lon,
    lat: n.lat,
    radiusKm: lumeFootprintKm(TYPE_ORDER[n.type]) * 0.5 * MARGIN,
  }));
}
