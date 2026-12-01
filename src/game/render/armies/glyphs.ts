/**
 * Numerals for the strength plates ("12k", "4,2k", "850") and the ETA pennant ("12d"): a tiny canvas
 * atlas, 16 cells in one row, drawn in the HUD's display face once it has loaded (Georgia until then).
 * Cell order: 0–9, ",", "k", "d"; 15 = blank.
 */
import * as THREE from "three";

export const GLYPH_CHARS = "0123456789,kd";
const CELL_W = 32;
const CELL_H = 48;

export class PlateGlyphs {
  readonly texture: THREE.CanvasTexture;
  private canvas: HTMLCanvasElement;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = CELL_W * 16;
    this.canvas.height = CELL_H;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
    const fam = getComputedStyle(document.documentElement).getPropertyValue("--font-display").trim();
    const font = `700 38px ${fam ? `${fam}, ` : ""}Georgia, serif`;
    this.draw(font);
    if (document.fonts?.load) document.fonts.load(font, "0123456789k").then(() => this.draw(font), () => undefined);
  }

  private draw(font: string): void {
    const g = this.canvas.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.font = font;
    g.fillStyle = "#fff";
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    for (let i = 0; i < GLYPH_CHARS.length; i++) g.fillText(GLYPH_CHARS[i], i * CELL_W + CELL_W / 2, CELL_H * 0.8);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** pt-BR compact strength: 850 · 4,2k · 12k · 120k. Returns char codes (≤ 4) in `out`, the count. */
export function strengthCodes(men: number, out: number[]): number {
  out.length = 0;
  const push = (s: string) => {
    for (const ch of s) {
      const i = GLYPH_CHARS.indexOf(ch);
      if (i >= 0 && out.length < 4) out.push(i);
    }
  };
  const m = Math.max(0, Math.round(men));
  if (m < 1000) push(String(m));
  else if (m < 9950) {
    const k = Math.round(m / 100) / 10;
    push(Number.isInteger(k) ? `${k}k` : `${Math.floor(k)},${Math.round((k % 1) * 10)}k`);
  } else push(`${Math.min(999, Math.round(m / 1000))}k`);
  return out.length;
}

/** "12d" (days, ≤ 999). */
export function daysCodes(days: number, out: number[]): number {
  out.length = 0;
  const s = `${Math.max(0, Math.min(999, Math.ceil(days)))}d`;
  for (const ch of s) out.push(GLYPH_CHARS.indexOf(ch));
  return out.length;
}

/** Pack up to 4 codes into one float (4 bits each; 15 = blank). */
export function packCodes(codes: number[]): number {
  let v = 0;
  for (let i = 0; i < 4; i++) v += (i < codes.length ? codes[i] : 15) * Math.pow(16, i);
  return v;
}
