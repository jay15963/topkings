/**
 * Continuous-distance LOD for the terrain (CDLOD-style quadtree, allocation-free).
 *
 * Every patch is the same (N+1)² grid scaled to its node. A vertex's continuous LOD is
 * λ = log2(dist / base) where dist = |camera − (x, 0, z)|. Morph steps at level ℓ ramp over
 * λ ∈ [ℓ + 0.6, ℓ + 1]; the vertex shader applies up to three steps (snapping odd vertices onto
 * the coarser grid), so neighbouring patches of different size always meet exactly: no cracks,
 * no popping. Selection: a node of level L is split if it intersects the sphere of radius
 * base·2^L; its children that stay outside that sphere are drawn at their own (fully morphed) level.
 */
import type { Frustum, Box3, Vector3 } from "three";
import { W, Z_DRAW_NORTH, Z_DRAW_SOUTH } from "../core/projection";

/** Root node size: half the world, so two roots span the wrap period exactly. */
export const ROOT_SIZE = W / 2;
export const MAX_LEVEL = 10; // leaf = ROOT_SIZE / 2^10 ≈ 19.5 km (≈ 0.6 km grid cells: holds up at the 50 km floor)
export const GRID_N = 32;
export const MAX_NODES = 1800;

export interface LodSelection {
  /** x0, z0, size, level per node. */
  nodes: Float32Array;
  count: number;
}

export class TerrainLod {
  readonly sel: LodSelection = { nodes: new Float32Array(MAX_NODES * 4), count: 0 };
  /** base range: λ = log2(dist / base). */
  base = 1;
  private cam!: Vector3;
  private frustum!: Frustum;
  private box!: Box3;
  private yMin = -20;
  private yMax = 200;

  /**
   * Select nodes for this frame.
   * @param minX,maxX visible x range (scene, unwrapped) — roots are instanced over it
   * @param base LOD base range (km)
   */
  select(cam: Vector3, frustum: Frustum, box: Box3, minX: number, maxX: number, base: number, yMin: number, yMax: number): LodSelection {
    this.cam = cam;
    this.frustum = frustum;
    this.box = box;
    this.base = base;
    this.yMin = yMin;
    this.yMax = yMax;
    this.sel.count = 0;
    const k0 = Math.floor((minX + W / 2) / ROOT_SIZE) - 1;
    const k1 = Math.floor((maxX + W / 2) / ROOT_SIZE) + 1;
    const rows = Math.ceil((Z_DRAW_SOUTH - Z_DRAW_NORTH) / ROOT_SIZE);
    for (let k = k0; k <= k1; k++) {
      const x0 = -W / 2 + k * ROOT_SIZE;
      if (x0 > maxX + 1 || x0 + ROOT_SIZE < minX - 1) continue;
      for (let r = 0; r < rows; r++) this.visit(x0, Z_DRAW_NORTH + r * ROOT_SIZE, ROOT_SIZE, MAX_LEVEL);
    }
    return this.sel;
  }

  /** Distance² from the camera to the node's rectangle on y = 0. */
  private dist2(x0: number, z0: number, size: number): number {
    const c = this.cam;
    const dx = c.x < x0 ? x0 - c.x : c.x > x0 + size ? c.x - x0 - size : 0;
    const dz = c.z < z0 ? z0 - c.z : c.z > z0 + size ? c.z - z0 - size : 0;
    return dx * dx + dz * dz + c.y * c.y;
  }

  private visible(x0: number, z0: number, size: number): boolean {
    if (z0 > Z_DRAW_SOUTH || z0 + size < Z_DRAW_NORTH) return false;
    this.box.min.set(x0, this.yMin, z0);
    this.box.max.set(x0 + size, this.yMax, z0 + size);
    return this.frustum.intersectsBox(this.box);
  }

  private push(x0: number, z0: number, size: number, level: number): void {
    const s = this.sel;
    if (s.count >= MAX_NODES) return;
    const o = s.count * 4;
    s.nodes[o] = x0;
    s.nodes[o + 1] = z0;
    s.nodes[o + 2] = size;
    s.nodes[o + 3] = level;
    s.count++;
  }

  private visit(x0: number, z0: number, size: number, level: number): void {
    if (!this.visible(x0, z0, size)) return;
    const r = this.base * Math.pow(2, level);
    if (level === 0 || this.dist2(x0, z0, size) > r * r) {
      this.push(x0, z0, size, level);
      return;
    }
    const h = size / 2;
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const cx = x0 + i * h;
        const cz = z0 + j * h;
        this.visit(cx, cz, h, level - 1);
      }
    }
  }
}
