/**
 * sim-world public API (docs/M1-SPEC.md §2, §6): static grids from the baked sim pack, the influence
 * field CA ("tinta viva"), fog of the followed lineage and curved labels. Pure TS: no DOM, no
 * three.js, no Math.random, no Date. Same code in the Worker and in the Node harness.
 */
export {
  ERMO_REGIONS,
  FERTILITY_WEIGHTS,
  SIM_GRID_PATH,
  TERRAIN_RULES,
  cellDistKm,
  loadSimGrid,
  makeCellKmX,
  neighbours8,
  type SimDataSource,
} from "./grid";
export { FIELD_TUNING, createInfluenceField, type InfluenceFieldImpl } from "./field";
export { FOG_CLEAR_KM, FOG_SIGHT_KM, createFogKnowledge, createFogTracker, type FogApi, type FogKnowledge, type FogTracker } from "./fog";
export { LABEL_MIN_CELLS, createLabelWriter, type LabelWriter } from "./labels";

import type { SimDataSource } from "./grid";

/** Browser/worker source: fetch(`${basePath}/${path}`). */
export function fetchDataSource(basePath: string): SimDataSource {
  const url = (p: string) => `${basePath}/${p.replace(/^\//, "")}`;
  return {
    async bytes(path) {
      const r = await fetch(url(path));
      if (!r.ok) throw new Error(`sim: ${path} → HTTP ${r.status}`);
      return r.arrayBuffer();
    },
    async json<T>(path: string) {
      const r = await fetch(url(path));
      if (!r.ok) throw new Error(`sim: ${path} → HTTP ${r.status}`);
      return (await r.json()) as T;
    },
  };
}
