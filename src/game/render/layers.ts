/**
 * Layer registry (owned by render-core). WorldRenderer creates every factory listed here, in order,
 * and tolerates a factory that returns null, throws or rejects (logs, keeps running).
 *
 * Each owner exports its factory from src/game/render/<module>/index.ts (a no-op stub was created
 * by render-core; owners replace the stub file). Nothing else to register.
 */
import type { LayerFactory, PostFactory } from "./core/contract";
import { createWaterLayer } from "./water";
import { createVegetationLayer } from "./vegetation";
import { createLumeLayer } from "./lume";
import { createAtmosphereLayer } from "./atmosphere";
import { createPost } from "./post";

export interface LayerEntry {
  /** Name used by ?layers=terrain,water,… (show only these). */
  name: string;
  factory: LayerFactory;
}

/** Creation order (the terrain layer is built in by core and always first). */
export const LAYER_FACTORIES: LayerEntry[] = [
  { name: "water", factory: createWaterLayer },
  { name: "vegetation", factory: createVegetationLayer },
  { name: "lume", factory: createLumeLayer },
  { name: "atmosphere", factory: createAtmosphereLayer },
];

/** Post-processing factory (name "post" in ?layers=). */
export const POST_FACTORY: PostFactory = createPost;
