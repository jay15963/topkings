/**
 * render-armies (docs/M2-SPEC.md §7.2, GDD §7 / §9 "Exércitos"): army miniatures on round bases with a
 * procedural heraldic standard and a strength plate, colonist wagons, march sway + dust + footprints,
 * committed routes and the route preview as Catmull-Rom ribbons (segments coloured by kind), the
 * selection ring + ZOC disc, the battle bubble, siege tent rings. Owned by render-armies.
 *
 * ARCHITECT STUB: draws nothing (no ugly placeholder ever reaches the screen). Replace the body, keep
 * the export. Contract: read ctx.sim (snapshot.armies / armyRoutes / battles / sieges, selectedArmy,
 * routePreview, clockDay); FIXED km size via unitScale() (contract.ts); register every drawn unit in
 * ctx.picks each update (begin() + add()); renderOrder RENDER_ORDER.routes / armies / battleFx.
 */
import type { LayerContext, RenderLayer } from "../core/contract";

export function createArmiesLayer(ctx: LayerContext): RenderLayer | null {
  void ctx;
  return null;
}
