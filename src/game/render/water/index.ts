/** Water module entry (owner: water). Registered by src/game/render/layers.ts. */
import type { LayerFactory } from "../core/contract";
import { WaterLayer } from "./WaterLayer";

export const createWaterLayer: LayerFactory = (ctx) => new WaterLayer(ctx);
export {
  riverBedHalfKm,
  riverHalfWidthKm,
  riverMinPx,
  riverRankKm,
  smoothRiverPath,
  RIVER_CANAL_HALF_KM,
  RIVER_QUAY_KM,
  RIVER_EASE_MIN_KM,
  RIVER_TOWN_MARGIN_KM,
  riverTownHalfKm,
  RIVER_SMOOTH_MAX_SUB,
  RIVER_SMOOTH_STEP_KM,
  riverSmoothing,
} from "./riverWidth";
export { townCoreKm } from "./town";
