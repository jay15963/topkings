/** Water module entry (owner: water). Registered by src/game/render/layers.ts. */
import type { LayerFactory } from "../core/contract";
import { WaterLayer } from "./WaterLayer";

export const createWaterLayer: LayerFactory = (ctx) => new WaterLayer(ctx);
