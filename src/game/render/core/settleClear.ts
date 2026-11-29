/**
 * Settlement clearance mask (lead, M1 integration): trees and their shadows never grow inside a
 * town or its fields. A 2048×1024 RGBA8 equirect grid (~19.5 km cells); every cell overlapped by a
 * settlement's clearing disc stores that settlement (the largest disc wins):
 *   R, G = settlement position relative to the cell origin, in cells, mapped [-2, 3) → 0..255
 *   B    = clearing radius in km × 4 (≤ 63 km)
 *   A    = 255 when a settlement touches the cell.
 * GLSL reader: `settlementClearAt(ll)` in WORLD_DATA_GLSL (one texelFetch, vertex-safe).
 * Rebuilt from SimSnapshot.settlements when the set or a stage changes, at most once per second,
 * touching only the cells written last time.
 */
import * as THREE from "three";
import type { SettlementBlock } from "../../sim/types";

export const CLEAR_W = 2048;
export const CLEAR_H = 1024;
/** Clearing radius per stage, km: footprint (camp 3 … grande cidade 18 km) plus the field ring. */
export const CLEAR_RADIUS_KM = [2.2, 4.2, 6.5, 9.5, 14];

const KM_PER_DEG = 111.195;
const CELL_DEG_X = 360 / CLEAR_W;
const CELL_DEG_Y = 180 / CLEAR_H;
const MIN_REBUILD_S = 1;

export class SettlementClearance {
  readonly texture: THREE.DataTexture;
  private readonly data = new Uint8Array(CLEAR_W * CLEAR_H * 4);
  private written: number[] = [];
  private signature = -1;
  private lastBuild = -Infinity;
  private dirty = false;

  constructor() {
    this.texture = new THREE.DataTexture(this.data, CLEAR_W, CLEAR_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  /**
   * Note a new settlement block (call while the snapshot's buffers are still valid). Returns true
   * when the texture was rebuilt this call.
   */
  update(s: SettlementBlock, nowS: number): boolean {
    let sig = s.count * 2654435761;
    for (let i = 0; i < s.count; i++) sig = (Math.imul(sig ^ s.id[i], 16777619) + s.stage[i] * 131) | 0;
    if (sig !== this.signature) this.dirty = true;
    if (!this.dirty || nowS - this.lastBuild < MIN_REBUILD_S) return false;
    this.signature = sig;
    this.dirty = false;
    this.lastBuild = nowS;
    this.build(s);
    return true;
  }

  private build(s: SettlementBlock): void {
    const d = this.data;
    for (const o of this.written) d[o] = d[o + 1] = d[o + 2] = d[o + 3] = 0;
    this.written = [];
    for (let i = 0; i < s.count; i++) {
      const r = CLEAR_RADIUS_KM[Math.min(4, s.stage[i])] ?? 3;
      const lon = s.lon[i];
      const lat = s.lat[i];
      const gx = (lon + 180) / CELL_DEG_X;
      const gy = (90 - lat) / CELL_DEG_Y;
      const kmX = Math.max(0.05, Math.cos((lat * Math.PI) / 180)) * KM_PER_DEG * CELL_DEG_X;
      const kmY = KM_PER_DEG * CELL_DEG_Y;
      const rx = Math.min(2, Math.ceil(r / kmX));
      const ry = Math.min(2, Math.ceil(r / kmY));
      const cx = Math.floor(gx);
      const cy = Math.floor(gy);
      for (let y = cy - ry; y <= cy + ry; y++) {
        if (y < 0 || y >= CLEAR_H) continue;
        for (let x = cx - rx; x <= cx + rx; x++) {
          const col = ((x % CLEAR_W) + CLEAR_W) % CLEAR_W;
          const o = (y * CLEAR_W + col) * 4;
          const rb = Math.min(255, Math.round(r * 4));
          if (d[o + 3] && d[o + 2] >= rb) continue;
          const ox = gx - x;
          const oy = gy - y;
          if (ox < -2 || ox >= 3 || oy < -2 || oy >= 3) continue;
          if (!d[o + 3]) this.written.push(o);
          d[o] = Math.round(((ox + 2) / 5) * 255);
          d[o + 1] = Math.round(((oy + 2) / 5) * 255);
          d[o + 2] = rb;
          d[o + 3] = 255;
        }
      }
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
