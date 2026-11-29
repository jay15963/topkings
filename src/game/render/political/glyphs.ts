/**
 * Signed-distance glyph atlas for the curved civ labels, baked at runtime from the game's display face
 * (Cinzel: Roman inscriptional capitals = serif small caps) so every pt-BR letter works (Á Â Ã À Ç É Ê Í
 * Ó Ô Õ Ú Ü …). Glyphs are added on demand. Atlas: R8 1024×512, 16×8 cells of 64 px, 0.5 = glyph edge,
 * values above = inside, spread SPREAD px each way. Built in the constructor (never at module top level).
 */
import * as THREE from "three";

export const CELL = 64;
export const COLS = 16;
export const ROWS = 8;
const FONT_PX = 38;
const SPREAD = 7;

export interface Glyph {
  col: number;
  row: number;
  /** Advance width in em. */
  adv: number;
}

/** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher). */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

function edt2d(grid: Float64Array, w: number, h: number): void {
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }
}

export class GlyphAtlas {
  readonly data = new Uint8Array(COLS * CELL * ROWS * CELL);
  readonly texture: THREE.DataTexture;
  /** Cap height / em of the face (measured). */
  capRatio = 0.7;
  ready = false;
  private glyphs = new Map<string, Glyph>();
  private next = 0;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private font = `600 ${FONT_PX}px Georgia, serif`;

  constructor(onReady: () => void) {
    this.texture = new THREE.DataTexture(this.data, COLS * CELL, ROWS * CELL, THREE.RedFormat, THREE.UnsignedByteType);
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
    this.texture.needsUpdate = true;
    this.canvas = document.createElement("canvas");
    this.canvas.width = CELL;
    this.canvas.height = CELL;
    this.g = this.canvas.getContext("2d", { willReadFrequently: true })!;
    const fam = getComputedStyle(document.documentElement).getPropertyValue("--font-display").trim();
    const family = fam ? `${fam}, Georgia, serif` : "Georgia, serif";
    this.font = `600 ${FONT_PX}px ${family}`;
    const done = () => {
      this.g.font = this.font;
      const m = this.g.measureText("H");
      if (m.actualBoundingBoxAscent > 0) this.capRatio = m.actualBoundingBoxAscent / FONT_PX;
      this.ready = true;
      onReady();
    };
    if (document.fonts?.load) {
      document.fonts.load(this.font, "ÁÇÃ").then(done, done);
    } else done();
  }

  get(ch: string): Glyph | null {
    const hit = this.glyphs.get(ch);
    if (hit) return hit;
    if (!this.ready) return null;
    if (ch === " ") {
      const sp: Glyph = { col: -1, row: -1, adv: 0.32 };
      this.glyphs.set(ch, sp);
      return sp;
    }
    if (this.next >= COLS * ROWS) return this.glyphs.get("?") ?? null;
    const slot = this.next++;
    const col = slot % COLS;
    const row = (slot / COLS) | 0;
    const g = this.g;
    g.clearRect(0, 0, CELL, CELL);
    g.font = this.font;
    g.fillStyle = "#fff";
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    const cap = this.capRatio * FONT_PX;
    g.fillText(ch, CELL / 2, CELL / 2 + cap / 2);
    const adv = g.measureText(ch).width / FONT_PX;
    const img = g.getImageData(0, 0, CELL, CELL).data;
    const N = CELL * CELL;
    const inside = new Float64Array(N);
    const outside = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const a = img[i * 4 + 3] / 255;
      // squared distance seeds with sub-pixel edge offset from the coverage
      inside[i] = a >= 0.5 ? 0 : 1e20;
      outside[i] = a < 0.5 ? 0 : 1e20;
      if (a > 0 && a < 1) {
        const o = Math.max(0, 0.5 - a);
        const p = Math.max(0, a - 0.5);
        inside[i] = a >= 0.5 ? 0 : o * o;
        outside[i] = a < 0.5 ? 0 : p * p;
      }
    }
    edt2d(inside, CELL, CELL);
    edt2d(outside, CELL, CELL);
    const W = COLS * CELL;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const i = y * CELL + x;
        const sd = Math.sqrt(outside[i]) - Math.sqrt(inside[i]); // + inside
        const v = 0.5 + sd / (2 * SPREAD);
        this.data[(row * CELL + y) * W + col * CELL + x] = Math.max(0, Math.min(255, Math.round(v * 255)));
      }
    }
    this.texture.needsUpdate = true;
    const gl: Glyph = { col, row, adv };
    this.glyphs.set(ch, gl);
    return gl;
  }

  /** Cell size in em (the quad a glyph is drawn on). */
  get cellEm(): number {
    return CELL / FONT_PX;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
