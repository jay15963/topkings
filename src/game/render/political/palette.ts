/**
 * Polity palette → tSimPalette (RGBA8 256×256 NEAREST, texel (id % 256, id / 256) = sRGB, A = 255 alive).
 * Colours ease toward their targets (a polity that changes colour, or a map-mode switch, crossfades
 * instead of popping). Map modes: reinos = civ colour, culturas = culture colour, lume = gold heat ramp of
 * the polity's Lume stock.
 */
import * as THREE from "three";
import type { CultureInfo } from "../../sim/types";
import type { PolityLite } from "./input";

interface Entry {
  cur: [number, number, number];
  civ: [number, number, number];
  culture: number;
  lume: number;
  alive: boolean;
}

/** Heat ramp for the Lume mode (sRGB 0..255): pale parchment → amber → bright gold leaf. */
function lumeHeat(t: number): [number, number, number] {
  const a: [number, number, number] = [168, 160, 146];
  const b: [number, number, number] = [214, 150, 58];
  const c: [number, number, number] = [255, 214, 96];
  const lerp = (x: number[], y: number[], k: number) => x.map((v, i) => v + (y[i] - v) * k) as [number, number, number];
  return t < 0.5 ? lerp(a, b, t * 2) : lerp(b, c, (t - 0.5) * 2);
}

export class Palette {
  readonly data = new Uint8Array(256 * 256 * 4);
  readonly texture: THREE.DataTexture;
  private entries = new Map<number, Entry>();
  private cultureColor = new Map<number, [number, number, number]>();
  private maxLume = 1;
  /** Eased weights of the map modes (reinos, culturas, lume). */
  readonly modeW: [number, number, number] = [1, 0, 0];
  private settling = true;

  constructor() {
    this.texture = new THREE.DataTexture(this.data, 256, 256, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  setPolities(list: PolityLite[], cultures: CultureInfo[] | null): void {
    if (cultures) for (const c of cultures) this.cultureColor.set(c.id, [c.color[0], c.color[1], c.color[2]]);
    for (const e of this.entries.values()) e.alive = false;
    let maxL = 1;
    for (const p of list) {
      maxL = Math.max(maxL, p.lume);
      const e = this.entries.get(p.id);
      const civ: [number, number, number] = [p.color[0], p.color[1], p.color[2]];
      if (e) {
        e.civ = civ;
        e.culture = p.cultureId;
        e.lume = p.lume;
        e.alive = true;
      } else {
        // a newborn starts at its own colour (the transfer animation does the bleeding)
        this.entries.set(p.id, { cur: civ.slice() as [number, number, number], civ, culture: p.cultureId, lume: p.lume, alive: true });
      }
    }
    this.maxLume = this.maxLume * 0.8 + maxL * 0.2;
    if (this.maxLume < maxL * 0.5) this.maxLume = maxL;
    // forget long-dead entries (keep their texel so a cell still owned for a frame never turns black)
    for (const [id, e] of this.entries) {
      if (!e.alive && this.entries.size > 2048) this.entries.delete(id);
    }
    this.settling = true;
  }

  /** Ease colours; returns true when the texture changed. */
  update(dt: number, mode: number): boolean {
    const target: [number, number, number] = [mode === 0 ? 1 : 0, mode === 1 ? 1 : 0, mode === 2 ? 1 : 0];
    const km = 1 - Math.exp(-dt * 3.5);
    let modeMoving = false;
    for (let i = 0; i < 3; i++) {
      const d = target[i] - this.modeW[i];
      if (Math.abs(d) > 0.002) {
        this.modeW[i] += d * km;
        modeMoving = true;
      } else this.modeW[i] = target[i];
    }
    if (!this.settling && !modeMoving) return false;
    const k = 1 - Math.exp(-dt * 2.5);
    const [wr, wc, wl] = this.modeW;
    let moving = false;
    const d = this.data;
    for (const [id, e] of this.entries) {
      if (id <= 0 || id > 65535) continue;
      const cc = this.cultureColor.get(e.culture) ?? e.civ;
      const heat = lumeHeat(Math.min(1, Math.sqrt(e.lume / Math.max(1, this.maxLume))));
      const i = id * 4;
      for (let c = 0; c < 3; c++) {
        const t = e.civ[c] * wr + cc[c] * wc + heat[c] * wl;
        const diff = t - e.cur[c];
        if (Math.abs(diff) > 0.6) {
          e.cur[c] += diff * k;
          moving = true;
        } else e.cur[c] = t;
        d[i + c] = Math.round(e.cur[c]);
      }
      d[i + 3] = e.alive ? 255 : 0;
    }
    this.settling = moving;
    this.texture.needsUpdate = true;
    return true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
