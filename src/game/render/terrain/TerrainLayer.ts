/** Terrain layer (render-core): one instanced draw call for the whole relief, crack-free LOD. */
import * as THREE from "three";
import type { FrameInfo, LayerContext, Quality, RenderLayer } from "../core/contract";
import { RENDER_ORDER } from "../core/contract";
import { GRID_N, MAX_LEVEL, MAX_NODES, TerrainLod } from "./lod";
import { TERRAIN_FRAG, TERRAIN_VERT } from "./shaders";

/** Target triangle size on screen (CSS px) per quality tier. */
const TARGET_PX: Record<Quality, number> = { low: 10, mid: 7, high: 4.5 };

/** Iomar ink colour beyond the crop (sRGB), shared with the clear colour. */
export const IOMAR_SRGB = 0x15203d;

function makeGrid(n: number): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  const verts = new Float32Array((n + 1) * (n + 1) * 3);
  let o = 0;
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      verts[o++] = i / n;
      verts[o++] = 0;
      verts[o++] = j / n;
    }
  }
  const idx = new Uint16Array(n * n * 6);
  o = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = c + 1;
      // consistent diagonal (required by the morph collapse)
      idx[o++] = a;
      idx[o++] = c;
      idx[o++] = b;
      idx[o++] = b;
      idx[o++] = c;
      idx[o++] = d;
    }
  }
  g.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

export class TerrainLayer implements RenderLayer {
  readonly name = "terrain";
  readonly object: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;
  private nodeAttr: THREE.InstancedBufferAttribute;
  private lod = new TerrainLod();
  private frustum = new THREE.Frustum();
  private box = new THREE.Box3();
  private pv = new THREE.Matrix4();
  private quality: Quality;
  private uLodBase = { value: 100 };
  private uShadeExag = { value: 30 };
  /** Last frame's triangle count (for stats). */
  triangles = 0;
  nodes = 0;

  constructor(ctx: LayerContext) {
    this.quality = ctx.quality;
    this.geo = makeGrid(GRID_N);
    this.nodeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 4), 4);
    this.nodeAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute("iNode", this.nodeAttr);
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        ...ctx.uniforms,
        uLodBase: this.uLodBase,
        uGridN: { value: GRID_N },
        uShadeExag: this.uShadeExag,
        uIomar: { value: new THREE.Color(IOMAR_SRGB) },
      },
      vertexShader: TERRAIN_VERT,
      fragmentShader: TERRAIN_FRAG,
    });
    this.object = new THREE.Mesh(this.geo, this.mat);
    this.object.frustumCulled = false;
    this.object.renderOrder = RENDER_ORDER.terrain;
    this.object.name = "terrain";
  }

  update(f: FrameInfo): void {
    const cam = f.camera3;
    this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const leafCell = (2 * Math.PI * 6371) / 2 / 2 ** MAX_LEVEL / GRID_N;
    const k = 1 / (2 * TARGET_PX[this.quality] * Math.max(f.uniforms.uPxAngle.value, 1e-6));
    const base = leafCell * k;
    this.uLodBase.value = base;
    // Shading exaggeration: stronger far away so relief reads at the Atlas.
    const w = f.view.widthKm;
    this.uShadeExag.value = 22 + 20 * Math.min(1, Math.max(0, Math.log(w / 600) / Math.log(40000 / 600)));
    const e = f.uniforms.uExaggeration.value;
    const b = f.view.visibleBoundsXZ;
    const sel = this.lod.select(cam.position, this.frustum, this.box, b.minX, b.maxX, base, -12 * e * 0.2, 9 * e);
    (this.nodeAttr.array as Float32Array).set(sel.nodes.subarray(0, sel.count * 4));
    this.nodeAttr.clearUpdateRanges();
    this.nodeAttr.addUpdateRange(0, sel.count * 4);
    this.nodeAttr.needsUpdate = true;
    this.geo.instanceCount = sel.count;
    this.nodes = sel.count;
    this.triangles = sel.count * GRID_N * GRID_N * 2;
  }

  setQuality(q: Quality): void {
    this.quality = q;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
