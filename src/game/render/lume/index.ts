/**
 * Lume layer (M0-SPEC "Look requirements → Lume", GDD §8/§9): the living gold of the Era do Lume.
 *  - Veios: slim flowing gold threads (fixed km width) draped on the terrain with travelling motes (veios.ts)
 *  - Nascentes: six procedural monument types at FIXED world size, particles, Atlas medallions (monuments.ts, fx.ts)
 *  - Véu aurora: open crossing curtains of additive sky light over each Véu (aurora.ts)
 *  - M2b crown marks: prophecy brush, Semideus tombs, Relicários, Rascunho hunt fx (crownMarks.ts)
 *  - lumeFootprints(): CPU list of monument footprints for other layers to keep clear (footprints.ts)
 * All motion runs on uAnimTime (freezes on pause, slows under reduced motion); emissive values exceed 1 for bloom.
 */
import * as THREE from "three";
import type { FrameInfo, LayerContext, LayerFactory, RenderLayer } from "../core/contract";
import { VeuAurora } from "./aurora";
import { LumeCrownMarks } from "./crownMarks";
import { LumeFx } from "./fx";
import { Monuments } from "./monuments";
import { VeiosMesh } from "./veios";

class LumeLayer implements RenderLayer {
  readonly name = "lume";
  readonly object = new THREE.Group();
  private parts: { mesh: THREE.Object3D; dispose(): void }[] = [];

  constructor(ctx: LayerContext) {
    this.object.name = "lume";
    const uniforms = { ...ctx.uniforms } as unknown as Record<string, THREE.IUniform>;
    const veios = new VeiosMesh(ctx.assets.veios, ctx.assets.nascentes, uniforms, ctx.quality);
    this.add(veios);
    this.add(new Monuments(ctx.assets, uniforms));
    this.add(new VeuAurora(ctx.assets.nascentes, uniforms));
    this.add(new LumeFx(ctx.assets.nascentes, uniforms));
    // M2b: prophecy brush, Semideus tombs, Relicários, Rascunho hunt fx
    this.crown = new LumeCrownMarks(ctx);
    this.add(this.crown);
  }

  private crown: LumeCrownMarks;

  private add(p: { mesh: THREE.Object3D; dispose(): void }): void {
    this.parts.push(p);
    this.object.add(p.mesh);
  }

  update(f: FrameInfo): void {
    this.crown.update(f);
  }

  dispose(): void {
    for (const p of this.parts) p.dispose();
    this.parts = [];
  }
}

export const createLumeLayer: LayerFactory = (ctx) => new LumeLayer(ctx);

export { lumeFootprints } from "./footprints";
export type { LumeFootprint } from "./footprints";
