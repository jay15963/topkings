/**
 * Vegetation module entry (registered by render-core in src/game/render/layers.ts).
 * Procedural tree miniatures scattered by climate; see VegetationLayer.ts.
 */
import type { LayerFactory } from "../core/contract";
import { VegetationLayer } from "./VegetationLayer";

export const createVegetationLayer: LayerFactory = (ctx) => new VegetationLayer(ctx);
