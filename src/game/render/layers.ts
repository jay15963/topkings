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
// M1 (docs/M1-SPEC.md §6) — stubs by the architect, owners replace the bodies:
import { createPoliticalLayer } from "./political";
import { createCitiesLayer } from "./cities";
import { createFogLayer } from "./fog";
import { createSkyLayer, createRascunhosLayer } from "./sky";
// M2a (docs/M2-SPEC.md §7) — stub by the architect, render-armies replaces the body:
import { createArmiesLayer } from "./armies";
// M3 (render-faith): the Fé map mode
import { createFaithLayer } from "./faith";
// M4 (render-econ): deposits, trade flows and the Recursos / Feiras / Prosperidade / Instrução modes
import { createEconomyLayer } from "./economy";
// M5 GDD §6f: city territories, "Ver área", the colonist's founding preview
import { createTerritoryLayer } from "./territory";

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
  // ---- M1 ----
  { name: "political", factory: createPoliticalLayer },
  { name: "cities", factory: createCitiesLayer },
  { name: "fog", factory: createFogLayer },
  { name: "rascunhos", factory: createRascunhosLayer },
  { name: "sky", factory: createSkyLayer },
  // ---- M2a ----
  { name: "armies", factory: createArmiesLayer },
  { name: "faith", factory: createFaithLayer },
  { name: "economy", factory: createEconomyLayer },
  { name: "territory", factory: createTerritoryLayer },
];

/** Post-processing factory (name "post" in ?layers=). */
export const POST_FACTORY: PostFactory = createPost;
