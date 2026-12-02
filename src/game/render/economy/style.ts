/**
 * render-econ: per-good look (colour, miniature kit, Atlas glyph) and the map-mode ramps.
 * Kept local to the renderer (econ-data's catalog colours are for the UI; these are tuned to read on
 * the painted relief at miniature scale).
 */
import { GOOD, GOOD_COUNT } from "../../sim/economy/types";

/** Miniature kit families. */
export const KIT = {
  mine: 0,
  pans: 1,
  herd: 2,
  grove: 3,
  kiln: 4,
  quarry: 5,
  fields: 6,
  boats: 7,
  tent: 8,
  caravan: 9,
  barge: 10,
  ship: 11,
} as const;
export type KitId = (typeof KIT)[keyof typeof KIT];
export const KIT_COUNT = 12;

/** Accent colour per good, sRGB 0..255. */
export const GOOD_RGB: [number, number, number][] = (() => {
  const c: [number, number, number][] = Array.from({ length: GOOD_COUNT }, () => [200, 180, 140] as [number, number, number]);
  const set = (k: keyof typeof GOOD, r: number, g: number, b: number) => (c[GOOD[k]] = [r, g, b]);
  set("grao", 232, 196, 96);
  set("peixe", 120, 176, 210);
  set("gado", 168, 104, 72);
  set("frutas", 226, 92, 70);
  set("sal", 246, 244, 236);
  set("madeira", 132, 96, 58);
  set("pedra", 176, 172, 164);
  set("argila", 196, 112, 72);
  set("la", 236, 228, 206);
  set("linho", 214, 206, 150);
  set("cobre", 222, 120, 64);
  set("estanho", 190, 204, 214);
  set("ferro", 120, 108, 112);
  set("ouro", 255, 206, 72);
  set("cavalos", 150, 96, 60);
  set("piche", 54, 48, 52);
  set("bronze", 205, 140, 70);
  set("ferramentas", 150, 150, 160);
  set("armas", 170, 176, 190);
  set("moveis", 150, 100, 60);
  set("tecidos", 200, 90, 120);
  set("ceramica", 206, 120, 80);
  set("pao", 222, 170, 100);
  set("vinho", 150, 40, 80);
  set("papel", 240, 232, 210);
  set("incenso", 236, 210, 160);
  set("seda", 250, 170, 200);
  set("tinturas", 140, 60, 200);
  set("joias", 90, 220, 200);
  set("especiarias", 214, 110, 40);
  return c;
})();

/** Miniature kit of a point deposit's good. */
export function kitOfGood(good: number): KitId {
  switch (good) {
    case GOOD.cobre:
    case GOOD.estanho:
    case GOOD.ferro:
    case GOOD.ouro:
      return KIT.mine;
    case GOOD.sal:
      return KIT.pans;
    case GOOD.cavalos:
    case GOOD.gado:
    case GOOD.la:
      return KIT.herd;
    case GOOD.incenso:
    case GOOD.seda:
    case GOOD.especiarias:
    case GOOD.tinturas:
    case GOOD.frutas:
      return KIT.grove;
    case GOOD.piche:
      return KIT.kiln;
    case GOOD.pedra:
    case GOOD.argila:
      return KIT.quarry;
    case GOOD.peixe:
      return KIT.boats;
    default:
      return KIT.fields;
  }
}

/** Footprint (km) of a deposit miniature by kit (fixed world size; never scaled by zoom). */
export const KIT_FOOTPRINT_KM: number[] = [4.2, 4.6, 5.0, 4.8, 3.6, 4.0, 5.0, 4.0, 2.6, 1.6, 1.4, 2.0];

/** Glyph shape used in the Atlas icon for a good. */
export type Glyph = "ore" | "crystal" | "horse" | "tree" | "flame" | "wave" | "grain" | "smoke" | "gem" | "block";
export function glyphOf(good: number): Glyph {
  switch (good) {
    case GOOD.cobre:
    case GOOD.estanho:
    case GOOD.ferro:
      return "ore";
    case GOOD.ouro:
      return "gem";
    case GOOD.sal:
      return "crystal";
    case GOOD.cavalos:
    case GOOD.gado:
    case GOOD.la:
      return "horse";
    case GOOD.piche:
      return "flame";
    case GOOD.peixe:
      return "wave";
    case GOOD.incenso:
      return "smoke";
    case GOOD.pedra:
    case GOOD.argila:
      return "block";
    case GOOD.grao:
    case GOOD.linho:
      return "grain";
    default:
      return "tree";
  }
}

/** Standard-of-living ramp (0..10): red ochre → amber → green gold. sRGB 0..255. */
export function solColor(v: number, out: number[]): void {
  const t = Math.max(0, Math.min(1, v / 10));
  const a = [168, 52, 34];
  const b = [232, 168, 62];
  const c = [150, 206, 84];
  const [p, q, k] = t < 0.5 ? [a, b, t * 2] : [b, c, (t - 0.5) * 2];
  out[0] = p[0] + (q[0] - p[0]) * k;
  out[1] = p[1] + (q[1] - p[1]) * k;
  out[2] = p[2] + (q[2] - p[2]) * k;
}

/** Instruction ramp (0..1): pale paper blue → deep ink blue with a lapis glow. */
export function instrColor(v: number, out: number[]): void {
  const t = Math.max(0, Math.min(1, v));
  out[0] = 170 + (36 - 170) * t;
  out[1] = 190 + (92 - 190) * t;
  out[2] = 214 + (230 - 214) * t;
}

/** Distinct Feira colour from an id (used by fakes or when the sim sends no colour). */
export function feiraFallbackColor(id: number): number {
  let h = (id * 0x9e3779b1) >>> 0;
  h ^= h >>> 15;
  const hue = (h % 360) / 360;
  const s = 0.55;
  const l = 0.58;
  const f = (n: number) => {
    const k = (n + hue * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}

/** Draw the 32-cell Atlas icon sheet (8 × 4 cells of 64 px): cell = good id. */
export function buildIconAtlas(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = 512;
  cv.height = 256;
  const g = cv.getContext("2d")!;
  for (let id = 0; id < GOOD_COUNT; id++) {
    const cx = (id % 8) * 64 + 32;
    const cy = Math.floor(id / 8) * 64 + 32;
    const [r, gg, b] = GOOD_RGB[id];
    // soft drop shadow
    g.fillStyle = "rgba(20,14,8,0.45)";
    g.beginPath();
    g.arc(cx + 1.5, cy + 2.5, 25, 0, Math.PI * 2);
    g.fill();
    // enamel disc with a gold bezel
    const grad = g.createRadialGradient(cx - 8, cy - 10, 4, cx, cy, 26);
    grad.addColorStop(0, `rgb(${Math.min(255, r + 70)},${Math.min(255, gg + 70)},${Math.min(255, b + 70)})`);
    grad.addColorStop(1, `rgb(${r * 0.55},${gg * 0.55},${b * 0.55})`);
    g.fillStyle = grad;
    g.beginPath();
    g.arc(cx, cy, 24, 0, Math.PI * 2);
    g.fill();
    g.lineWidth = 3.5;
    g.strokeStyle = "#e9c46a";
    g.stroke();
    g.lineWidth = 1;
    g.strokeStyle = "rgba(90,60,20,0.9)";
    g.beginPath();
    g.arc(cx, cy, 26, 0, Math.PI * 2);
    g.stroke();
    // glyph in ivory with a dark outline
    g.save();
    g.translate(cx, cy);
    g.fillStyle = "#fff7e4";
    g.strokeStyle = "rgba(40,24,10,0.85)";
    g.lineWidth = 2;
    g.lineJoin = "round";
    drawGlyph(g, glyphOf(id));
    g.restore();
  }
  return cv;
}

function drawGlyph(g: CanvasRenderingContext2D, k: Glyph): void {
  const path = (pts: number[]) => {
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.closePath();
    g.fill();
    g.stroke();
  };
  switch (k) {
    case "ore":
      path([-12, 8, -6, -6, 2, -10, 12, -2, 10, 9]);
      g.fillStyle = "rgba(40,24,10,0.5)";
      path([-2, 2, 3, -3, 6, 3]);
      break;
    case "gem":
      path([-12, -4, -6, -11, 6, -11, 12, -4, 0, 12]);
      break;
    case "crystal":
      path([-10, 10, -7, -6, -3, 10]);
      path([-3, 10, 1, -12, 5, 10]);
      path([5, 10, 8, -4, 11, 10]);
      break;
    case "horse":
      path([-10, 12, -8, 0, -2, -6, 2, -12, 6, -8, 12, -3, 10, 0, 5, -2, 4, 4, 6, 12]);
      break;
    case "flame":
      g.beginPath();
      g.moveTo(0, -13);
      g.bezierCurveTo(10, -3, 11, 4, 0, 12);
      g.bezierCurveTo(-11, 4, -10, -3, 0, -13);
      g.fill();
      g.stroke();
      break;
    case "wave":
      g.lineWidth = 3.5;
      g.strokeStyle = "#fff7e4";
      for (const y of [-5, 4]) {
        g.beginPath();
        g.moveTo(-13, y);
        g.bezierCurveTo(-7, y - 6, -3, y + 6, 3, y);
        g.bezierCurveTo(7, y - 6, 10, y + 4, 13, y);
        g.stroke();
      }
      break;
    case "smoke":
      g.beginPath();
      g.arc(-4, 4, 6, 0, Math.PI * 2);
      g.arc(3, -2, 6, 0, Math.PI * 2);
      g.arc(-1, -9, 4.5, 0, Math.PI * 2);
      g.fill();
      break;
    case "block":
      path([-11, 10, -11, -2, 0, -8, 11, -2, 11, 10]);
      break;
    case "grain":
      g.lineWidth = 2.5;
      g.strokeStyle = "#fff7e4";
      g.beginPath();
      g.moveTo(0, 13);
      g.lineTo(0, -12);
      g.stroke();
      for (let i = 0; i < 4; i++) {
        const y = -9 + i * 5;
        path([0, y + 4, -7, y - 1, -2, y + 1]);
        path([0, y + 4, 7, y - 1, 2, y + 1]);
      }
      break;
    default:
      g.beginPath();
      g.arc(0, -3, 9, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillRect(-2, 4, 4, 9);
      break;
  }
}
