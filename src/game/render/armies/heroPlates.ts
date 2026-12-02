/**
 * render-armies M2b (docs/M2-SPEC.md §13.3): the hero's name plate — a small parchment scroll with a
 * gold filet floating above the hero standard ("Ithra Venn" / "a Lança do Vau"), in screen px (a UI
 * label, like the strength plate), fading in with the miniature. One canvas texture per hero (≤ 3
 * per realm; created when a hero appears, kept until it leaves). Sprites share one parent object.
 */
import * as THREE from "three";
import { RENDER_ORDER } from "../core/contract";

const PLATE_W = 512;
const PLATE_H = 128;
/** On-screen plate height (CSS px). */
export const HERO_PLATE_PX = 42;

interface Plate {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  tex: THREE.CanvasTexture;
  key: string;
  used: boolean;
  alpha: number;
}

function draw(canvas: HTMLCanvasElement, name: string, epithet: string, col: readonly number[]): void {
  const g = canvas.getContext("2d");
  if (!g) return;
  const fam = typeof document !== "undefined" ? getComputedStyle(document.body).getPropertyValue("--font-display").trim() : "";
  const font = (w: number, px: number) => `${w} ${px}px ${fam ? `${fam}, ` : ""}Georgia, serif`;
  g.clearRect(0, 0, PLATE_W, PLATE_H);
  g.font = font(700, 46);
  const nw = g.measureText(name).width;
  g.font = font(600, 32);
  const ew = epithet ? g.measureText(epithet).width : 0;
  const w = Math.min(PLATE_W - 8, Math.max(nw, ew) + 76);
  const x0 = (PLATE_W - w) / 2;
  const y0 = 8;
  const h = PLATE_H - 16;
  // the scroll: parchment body, rolled ends, gold filet
  const grad = g.createLinearGradient(0, y0, 0, y0 + h);
  grad.addColorStop(0, "#f6ead0");
  grad.addColorStop(1, "#e2cfa6");
  g.shadowColor = "rgba(30,20,10,0.45)";
  g.shadowBlur = 8;
  g.shadowOffsetY = 3;
  g.fillStyle = grad;
  g.beginPath();
  g.roundRect(x0, y0, w, h, 14);
  g.fill();
  g.shadowColor = "transparent";
  g.strokeStyle = "#c9962e";
  g.lineWidth = 4;
  g.beginPath();
  g.roundRect(x0 + 5, y0 + 5, w - 10, h - 10, 10);
  g.stroke();
  for (const ex of [x0 + 2, x0 + w - 2]) {
    const rg = g.createLinearGradient(ex - 10, 0, ex + 10, 0);
    rg.addColorStop(0, "#b07d2a");
    rg.addColorStop(0.5, "#f2cf73");
    rg.addColorStop(1, "#a06d22");
    g.fillStyle = rg;
    g.beginPath();
    g.roundRect(ex - 10, y0 - 4, 20, h + 8, 9);
    g.fill();
  }
  // the realm's colour as a small lozenge before the name
  g.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
  g.beginPath();
  const lx = x0 + 30;
  const ly = y0 + (epithet ? 38 : h / 2);
  g.moveTo(lx, ly - 10);
  g.lineTo(lx + 8, ly);
  g.lineTo(lx, ly + 10);
  g.lineTo(lx - 8, ly);
  g.closePath();
  g.fill();
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#3a2612";
  g.font = font(700, 46);
  g.fillText(name, PLATE_W / 2 + 6, epithet ? y0 + 38 : y0 + h / 2 + 2);
  if (epithet) {
    g.fillStyle = "#5c3a12";
    g.font = font(600, 32);
    g.fillText(epithet, PLATE_W / 2 + 6, y0 + 80);
  }
}

export class HeroPlates {
  readonly object = new THREE.Group();
  private plates = new Map<number, Plate>();

  constructor() {
    this.object.name = "armies.heroPlates";
    this.object.renderOrder = RENDER_ORDER.labels - 1;
  }

  begin(): void {
    for (const p of this.plates.values()) p.used = false;
  }

  /**
   * Place (or create) the plate of army `id` at scene (x, y, z); `kmPerPx` sizes it in screen px,
   * `want` 0..1 is the target opacity.
   */
  place(id: number, name: string, epithet: string, col: readonly number[], x: number, y: number, z: number, kmPerPx: number, want: number, dt: number): void {
    if (typeof document === "undefined") return;
    const key = `${name}|${epithet}|${col.join(",")}`;
    let p = this.plates.get(id);
    if (!p || p.key !== key) {
      if (p) this.drop(id, p);
      const canvas = document.createElement("canvas");
      canvas.width = PLATE_W;
      canvas.height = PLATE_H;
      draw(canvas, name, epithet, col);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, opacity: 0 });
      const sprite = new THREE.Sprite(mat);
      sprite.center.set(0.5, 0);
      sprite.renderOrder = RENDER_ORDER.labels - 1;
      sprite.frustumCulled = false;
      p = { sprite, mat, tex, key, used: true, alpha: 0 };
      this.plates.set(id, p);
      this.object.add(sprite);
    }
    p.used = true;
    p.alpha += (want - p.alpha) * Math.min(1, dt / 0.25);
    const hKm = HERO_PLATE_PX * kmPerPx;
    p.sprite.scale.set(hKm * (PLATE_W / PLATE_H), hKm, 1);
    p.sprite.position.set(x, y, z);
    p.mat.opacity = p.alpha;
    p.sprite.visible = p.alpha > 0.01;
  }

  /** Hide plates not placed this frame; drop them once faded. */
  end(dt: number): void {
    for (const [id, p] of this.plates) {
      if (p.used) continue;
      p.alpha -= p.alpha * Math.min(1, dt / 0.25);
      p.mat.opacity = p.alpha;
      p.sprite.visible = p.alpha > 0.01;
      if (p.alpha < 0.01) this.drop(id, p);
    }
  }

  private drop(id: number, p: Plate): void {
    this.object.remove(p.sprite);
    p.mat.dispose();
    p.tex.dispose();
    this.plates.delete(id);
  }

  dispose(): void {
    for (const [id, p] of this.plates) this.drop(id, p);
  }
}
