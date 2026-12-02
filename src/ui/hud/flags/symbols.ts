/**
 * Procedural heraldic charges (M5 flag generator, GDD §6c): 500+ distinct vector symbols composed
 * from families (beasts, birds, sea creatures, plants, trees, heavenly bodies, tools, weapons,
 * buildings, crowns, geometric shapes, knots, waves, mountains and composed scenes), each with
 * variants and poses. Pure TS (no React/DOM): the sim picks ids and reads metadata in the Worker and
 * in Node, the HUD turns them into SVG paths (memoised).
 *
 * Every symbol id is stable (append-only catalogue): saves store `charge.sym`. Each symbol also maps
 * to a legacy `FlagGlyph` so old code paths (army shader, filter rules) keep working.
 *
 * Excluded by construction (filter.ts adds combination rules on top): crosses of any kind, bent-armed
 * rotational shapes, six-pointed stars, outlined five-pointed stars, double lightning runes, skulls,
 * sickles, tridents, three-armed spirals, interlaced triangles, yin-yang-like halves, 4- and 8-spoked
 * wheels, real religious emblems.
 */
import type { FlagGlyph } from "../../../game/sim/types";
import { around, bez, CAP, D2R, E, fit, hole, L, limb, ngon, PL, R, ring, shape, starPts, thick, tf, toGeo, U, type Shape, type SymbolGeo } from "./geom";

export type SymFamily =
  | "fera"
  | "ave"
  | "mar"
  | "planta"
  | "arvore"
  | "astro"
  | "ferramenta"
  | "arma"
  | "edificio"
  | "coroa"
  | "geometrico"
  | "no"
  | "onda"
  | "montanha"
  | "cena";

export type SymEnv = "coast" | "river" | "mountain" | "forest" | "steppe" | "desert" | "cold" | "lume" | "plain";

export interface SymbolInfo {
  id: number;
  family: SymFamily;
  /** pt-BR name for tooltips ("leão rompante"). */
  name: string;
  legacy: FlagGlyph;
  env: SymEnv[];
  /** Star-like (5+ point star, starfish, comet): never together with a crescent. */
  star?: boolean;
  crescent?: boolean;
  /** Sun / wheel look (never black, never black on red). */
  wheel?: boolean;
  /** Simple emblem (disc, star, sun, leaf, polygon): on a bare striped/plain field it reads as a national flag. */
  simple?: boolean;
}

interface Entry extends SymbolInfo {
  build: () => Shape;
}

const CAT: Entry[] = [];
function add(family: SymFamily, name: string, legacy: FlagGlyph, env: SymEnv[], build: () => Shape, extra?: Partial<SymbolInfo>): void {
  CAT.push({ id: CAT.length, family, name, legacy, env, build, ...extra });
}

// ───────────────────────────── beasts ─────────────────────────────

type Pose = "passante" | "estante" | "rompante" | "saltante" | "deitado";
const POSES: Pose[] = ["passante", "estante", "rompante", "saltante", "deitado"];
const POSE_NAME: Record<Pose, string> = { passante: "passante", estante: "parado", rompante: "rompante", saltante: "saltante", deitado: "deitado" };

interface Beast {
  name: string;
  legacy: FlagGlyph;
  env: SymEnv[];
  body: [number, number];
  leg: number;
  legW: number;
  neckA: number;
  neckL: number;
  neckW: number;
  head: [number, number];
  snout: [number, number];
  ears: "round" | "point" | "long" | "tuft" | "none";
  tail: "tuft" | "bush" | "short" | "horse" | "spike" | "none";
  extra?: ("mane" | "comb" | "horns" | "ram" | "antlers" | "unihorn" | "trunk" | "hump" | "tusk" | "wings" | "bat" | "beak" | "spines" | "bigear")[];
}

const BEASTS: Beast[] = [
  { name: "leão", legacy: "lobo", env: ["steppe", "desert", "plain"], body: [5, 2.4], leg: 4, legW: 0.85, neckA: 40, neckL: 2, neckW: 1.5, head: [1.7, 1.6], snout: [1.4, 0.8], ears: "round", tail: "tuft", extra: ["mane"] },
  { name: "lobo", legacy: "lobo", env: ["forest", "cold", "steppe"], body: [4.8, 1.9], leg: 4, legW: 0.7, neckA: 55, neckL: 2.2, neckW: 1.2, head: [1.4, 1.1], snout: [2, 0.6], ears: "point", tail: "bush" },
  { name: "urso", legacy: "urso", env: ["mountain", "cold", "forest"], body: [5.2, 2.9], leg: 3.2, legW: 1.2, neckA: 70, neckL: 1.6, neckW: 1.8, head: [1.7, 1.5], snout: [1.4, 0.8], ears: "round", tail: "short" },
  { name: "cervo", legacy: "cervo", env: ["forest", "cold"], body: [4.6, 2], leg: 5, legW: 0.5, neckA: 35, neckL: 3, neckW: 1, head: [1.3, 1], snout: [1.6, 0.55], ears: "point", tail: "short", extra: ["antlers"] },
  { name: "touro", legacy: "touro", env: ["plain", "steppe"], body: [5.4, 2.8], leg: 3.6, legW: 0.95, neckA: 75, neckL: 1.4, neckW: 2.2, head: [1.6, 1.5], snout: [1.2, 1], ears: "point", tail: "tuft", extra: ["horns"] },
  { name: "cavalo", legacy: "cavalo", env: ["steppe", "plain"], body: [5, 2.2], leg: 4.8, legW: 0.6, neckA: 30, neckL: 3.4, neckW: 1.4, head: [1.4, 1], snout: [2.2, 0.7], ears: "point", tail: "horse", extra: ["comb"] },
  { name: "javali", legacy: "touro", env: ["forest", "plain"], body: [5, 2.6], leg: 2.8, legW: 0.75, neckA: 80, neckL: 1, neckW: 2, head: [1.5, 1.4], snout: [2, 0.9], ears: "point", tail: "short", extra: ["tusk", "spines"] },
  { name: "carneiro", legacy: "touro", env: ["mountain", "plain"], body: [4.6, 2.6], leg: 3.4, legW: 0.6, neckA: 50, neckL: 1.6, neckW: 1.5, head: [1.4, 1.2], snout: [1.4, 0.7], ears: "none", tail: "short", extra: ["ram"] },
  { name: "unicórnio", legacy: "cavalo", env: ["forest", "lume"], body: [5, 2.2], leg: 4.8, legW: 0.6, neckA: 30, neckL: 3.4, neckW: 1.4, head: [1.4, 1], snout: [2.2, 0.7], ears: "point", tail: "tuft", extra: ["comb", "unihorn"] },
  { name: "elefante", legacy: "touro", env: ["plain", "river"], body: [5.6, 3.4], leg: 3.4, legW: 1.4, neckA: 80, neckL: 0.6, neckW: 2.6, head: [2.2, 2], snout: [0.4, 0.4], ears: "none", tail: "short", extra: ["trunk", "bigear", "tusk"] },
  { name: "camelo", legacy: "cavalo", env: ["desert"], body: [4.8, 2.2], leg: 5.2, legW: 0.6, neckA: 20, neckL: 3.4, neckW: 1.1, head: [1.2, 0.9], snout: [1.6, 0.6], ears: "round", tail: "short", extra: ["hump"] },
  { name: "lince", legacy: "lobo", env: ["forest", "mountain", "cold"], body: [4.6, 2], leg: 3.8, legW: 0.7, neckA: 50, neckL: 1.6, neckW: 1.3, head: [1.5, 1.4], snout: [1, 0.7], ears: "tuft", tail: "short" },
  { name: "lebre", legacy: "lobo", env: ["plain", "steppe", "cold"], body: [3.8, 2.1], leg: 3.4, legW: 0.6, neckA: 60, neckL: 1, neckW: 1.2, head: [1.3, 1.1], snout: [1, 0.6], ears: "long", tail: "short" },
  { name: "grifo", legacy: "falcao", env: ["mountain", "lume"], body: [5, 2.3], leg: 4, legW: 0.8, neckA: 45, neckL: 2, neckW: 1.5, head: [1.5, 1.3], snout: [1.3, 0.7], ears: "point", tail: "tuft", extra: ["wings", "beak"] },
  { name: "dragão", legacy: "serpente", env: ["mountain", "lume", "desert"], body: [5.2, 2.2], leg: 3.6, legW: 0.75, neckA: 35, neckL: 3, neckW: 1.1, head: [1.5, 1.1], snout: [2, 0.7], ears: "point", tail: "spike", extra: ["bat", "spines"] },
  { name: "raposa", legacy: "lobo", env: ["forest", "plain"], body: [4.4, 1.7], leg: 3.2, legW: 0.55, neckA: 55, neckL: 1.6, neckW: 1.1, head: [1.3, 1.1], snout: [2, 0.5], ears: "point", tail: "bush" },
];

function beast(b: Beast, pose: Pose): Shape {
  const parts: Shape[] = [];
  const rot = pose === "rompante" ? -52 : pose === "saltante" ? -24 : 0;
  const [bx, by] = b.body;
  const low = pose === "deitado" ? b.leg * 0.55 : 0;
  const rp = (x: number, y: number): [number, number] => {
    const c = Math.cos(rot * D2R);
    const s = Math.sin(rot * D2R);
    return [x * c - y * s, x * s + y * c + low];
  };
  parts.push(E(0, low, bx, by, rot));
  if (b.extra?.includes("hump")) {
    const [hx, hy] = rp(-0.6, -by * 0.8);
    parts.push(E(hx, hy, bx * 0.45, by * 0.7, rot));
  }
  // legs
  const legAng: Record<Pose, [number, number, number, number]> = {
    estante: [4, -4, 4, -4],
    passante: [28, -8, 14, -22],
    rompante: [118, 150, -8, 16],
    saltante: [112, 128, -48, -36],
    deitado: [92, 88, 88, 84],
  };
  const la = legAng[pose];
  const legL = pose === "deitado" ? b.leg * 0.55 : b.leg;
  const fore = rp(bx * 0.68, by * 0.35);
  const hind = rp(-bx * 0.66, by * 0.35);
  for (let i = 0; i < 4; i++) {
    const o = i < 2 ? fore : hind;
    const off = i % 2 ? 0.35 : -0.35;
    const lg = limb(o[0] + off, o[1], la[i], legL, b.legW, b.legW * 0.72);
    parts.push(lg.s);
    parts.push(E(lg.x + 0.25, lg.y, b.legW * 0.95, b.legW * 0.55));
  }
  // neck + head
  const nb = rp(bx * 0.75, -by * 0.35);
  const ex = nb[0] + Math.cos((-90 + (90 - b.neckA)) * D2R + rot * D2R) * b.neckL;
  const ey = nb[1] + Math.sin((-90 + (90 - b.neckA)) * D2R + rot * D2R) * b.neckL;
  parts.push(CAP(nb[0], nb[1], ex, ey, b.neckW, b.neckW * 0.75));
  const hr = rot * 0.5;
  const [hrx, hry] = b.head;
  parts.push(E(ex, ey, hrx, hry, hr));
  const sc = Math.cos(hr * D2R);
  const ss = Math.sin(hr * D2R);
  const H = (x: number, y: number): [number, number] => [ex + x * sc - y * ss, ey + x * ss + y * sc];
  const sn = H(hrx * 0.6 + b.snout[0], hry * 0.35);
  const s0 = H(hrx * 0.3, hry * 0.2);
  if (b.extra?.includes("beak")) {
    const t = H(hrx + 1.6, hry * 0.9);
    const u = H(hrx * 0.3, -hry * 0.4);
    const v = H(hrx * 0.4, hry * 0.6);
    parts.push(PL(u[0], u[1], t[0], t[1], v[0], v[1]));
  } else parts.push(CAP(s0[0], s0[1], sn[0], sn[1], b.snout[1], b.snout[1] * 0.85));
  // ears
  if (b.ears !== "none") {
    const e0 = H(-hrx * 0.2, -hry * 0.7);
    if (b.ears === "round") parts.push(E(e0[0] - 0.3, e0[1] - 0.2, 0.55, 0.55));
    else if (b.ears === "long") {
      const e1 = H(-hrx * 1.4, -hry * 3.6);
      parts.push(CAP(e0[0], e0[1], e1[0], e1[1], 0.45, 0.35));
    } else {
      const t = H(-hrx * 0.5, -hry * (b.ears === "tuft" ? 2.2 : 1.8));
      const a = H(-hrx * 0.75, -hry * 0.5);
      const c = H(hrx * 0.25, -hry * 0.6);
      parts.push(PL(a[0], a[1], t[0], t[1], c[0], c[1]));
      if (b.ears === "tuft") parts.push(L([t[0], t[1], t[0] - 0.2, t[1] - 0.9], 0.3));
    }
  }
  const ex2 = b.extra ?? [];
  if (ex2.includes("mane")) {
    const m: number[] = [];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const r = i % 2 ? hrx * 1.35 : hrx * 2.1;
      m.push(ex - 0.5 + Math.cos(a) * r, ey + 0.5 + Math.sin(a) * r);
    }
    parts.push(shape([{ p: m }]));
  }
  if (ex2.includes("comb")) {
    for (let i = 0; i < 4; i++) {
      const t = 0.15 + i * 0.2;
      const px = nb[0] + (ex - nb[0]) * t;
      const py = nb[1] + (ey - nb[1]) * t;
      parts.push(PL(px - 0.6, py - 0.6, px - 2.1, py + 0.2, px - 0.2, py + 0.6));
    }
  }
  if (ex2.includes("horns")) {
    const h0 = H(-hrx * 0.1, -hry * 0.8);
    parts.push(thick(bez([h0[0], h0[1], h0[0] + 2.4, h0[1] - 0.6, h0[0] + 1.8, h0[1] - 2.8]), 0.8, 0.15));
    parts.push(thick(bez([h0[0] - 0.4, h0[1], h0[0] - 2.2, h0[1] - 0.6, h0[0] - 1.4, h0[1] - 2.6]), 0.7, 0.15));
  }
  if (ex2.includes("ram")) {
    const c = H(-hrx * 0.3, -hry * 0.2);
    const sp: number[] = [];
    for (let i = 0; i <= 22; i++) {
      const t = i / 22;
      const a = -Math.PI / 2 - t * Math.PI * 1.7;
      const r = 1.9 * (1 - t * 0.6);
      sp.push(c[0] - 0.4 + Math.cos(a) * r, c[1] + 0.2 + Math.sin(a) * -r);
    }
    parts.push(thick(sp, 0.9, 0.3));
  }
  if (ex2.includes("antlers")) {
    const a0 = H(-hrx * 0.1, -hry * 0.8);
    const main = bez([a0[0], a0[1], a0[0] - 2.4, a0[1] - 2, a0[0] - 0.8, a0[1] - 5.4]);
    parts.push(L(main, 0.45));
    for (const t of [0.35, 0.6, 0.85]) {
      const i = Math.round(t * 12) * 2;
      parts.push(L([main[i], main[i + 1], main[i] + 1.5, main[i + 1] - 1.1], 0.35));
    }
    const m2 = bez([a0[0] + 0.5, a0[1], a0[0] + 1.6, a0[1] - 2, a0[0] + 2.2, a0[1] - 4]);
    parts.push(L(m2, 0.4));
    parts.push(L([m2[12], m2[13], m2[12] + 1.3, m2[13] - 0.5], 0.3));
  }
  if (ex2.includes("unihorn")) {
    const a = H(hrx * 0.5, -hry * 0.8);
    const t = H(hrx * 2.6, -hry * 4.4);
    const c = H(hrx * 0.95, -hry * 0.55);
    parts.push(PL(a[0], a[1], t[0], t[1], c[0], c[1]));
  }
  if (ex2.includes("trunk")) {
    const t0 = H(hrx * 0.8, hry * 0.1);
    const tr = bez([t0[0], t0[1], t0[0] + 2, t0[1] + 2.5, t0[0] + 0.4, t0[1] + 4.6, t0[0] + 1.8, t0[1] + 4.2]);
    parts.push(thick(tr, 1.3, 0.6));
  }
  if (ex2.includes("bigear")) parts.push(E(ex - hrx * 0.6, ey + 0.4, 1.5, 2, -10));
  if (ex2.includes("tusk")) {
    const t0 = H(hrx * 0.7, hry * 0.5);
    parts.push(thick(bez([t0[0], t0[1], t0[0] + 1.4, t0[1] + 0.6, t0[0] + 1.8, t0[1] - 0.8]), 0.5, 0.1));
  }
  if (ex2.includes("spines")) {
    for (let i = 0; i < 5; i++) {
      const [sx, sy] = rp(-bx * 0.6 + i * bx * 0.3, -by * 0.95);
      parts.push(PL(sx - 0.55, sy + 0.3, sx, sy - 1.1, sx + 0.55, sy + 0.3));
    }
  }
  if (ex2.includes("wings") || ex2.includes("bat")) {
    const [wx, wy] = rp(bx * 0.1, -by * 0.6);
    if (ex2.includes("wings")) {
      for (let i = 0; i < 5; i++) {
        const a = -150 + i * 16;
        const len = 5.6 - i * 0.5;
        parts.push(CAP(wx, wy, wx + Math.cos((a + rot) * D2R) * len, wy + Math.sin((a + rot) * D2R) * len, 0.75, 0.45));
      }
    } else {
      const pts = [wx + 1, wy, wx - 1.4, wy - 5.6, wx - 2.4, wy - 3.6, wx - 4, wy - 4.6, wx - 4.2, wy - 2.6, wx - 5.6, wy - 2.8, wx - 1.6, wy + 0.4];
      parts.push(tf(shape([{ p: pts }]), {}));
    }
  }
  // tail
  const [tx, ty] = rp(-bx * 0.95, -by * 0.2);
  switch (b.tail) {
    case "tuft": {
      const p = bez([tx, ty, tx - 3, ty - 0.5, tx - 2.4, ty - 4]);
      parts.push(L(p, 0.42));
      parts.push(E(p[p.length - 2], p[p.length - 1], 0.75, 1, 20));
      break;
    }
    case "bush":
      parts.push(E(tx - 2, ty + 0.2, 2.4, 0.9, -25));
      break;
    case "short":
      parts.push(E(tx - 0.3, ty, 0.8, 0.6, -30));
      break;
    case "horse":
      parts.push(thick(bez([tx, ty, tx - 2, ty + 0.4, tx - 2.4, ty + 4]), 1.2, 0.5));
      break;
    case "spike": {
      const p = bez([tx, ty, tx - 3, ty + 1.5, tx - 2.2, ty - 3.4, tx - 4.6, ty - 2.6], 16);
      parts.push(thick(p, 1.2, 0.3));
      const ex3 = p[p.length - 2];
      const ey3 = p[p.length - 1];
      parts.push(PL(ex3 - 0.9, ey3 + 0.4, ex3 - 0.6, ey3 - 1.2, ex3 + 0.8, ey3 - 0.2));
      break;
    }
    default:
      break;
  }
  // Heraldic beasts face the hoist (left).
  return tf(U(...parts), { mx: true });
}

for (const b of BEASTS)
  for (const p of POSES) add("fera", `${b.name} ${POSE_NAME[p]}`, b.legacy, b.env, () => beast(b, p));
// Crowned and collared lions/bears/wolves (heraldic augmentations).
for (const b of BEASTS.slice(0, 6))
  add("fera", `${b.name} coroado`, b.legacy, b.env, () => U(beast(b, "rompante"), tf(crown(0, 5), { x: -1.5, y: -9.8, s: 0.3 })));

// ───────────────────────────── birds ─────────────────────────────

type BirdPose = "aberta" | "voando" | "erguida" | "pousada";
const BIRD_POSES: BirdPose[] = ["aberta", "voando", "erguida", "pousada"];
const BIRD_POSE_NAME: Record<BirdPose, string> = { aberta: "de asas abertas", voando: "em voo", erguida: "levantando voo", pousada: "pousada" };

interface Bird {
  name: string;
  legacy: FlagGlyph;
  env: SymEnv[];
  neck: number;
  legs: number;
  beak: "hook" | "long" | "short" | "flat";
  tail: "fan" | "short" | "sickle" | "peacock";
  crest?: "comb" | "tufts" | "plume";
  sneck?: boolean;
}
const BIRDS: Bird[] = [
  { name: "águia", legacy: "falcao", env: ["mountain", "steppe"], neck: 0.8, legs: 1.6, beak: "hook", tail: "fan" },
  { name: "falcão", legacy: "falcao", env: ["steppe", "mountain", "desert"], neck: 0.5, legs: 1.4, beak: "hook", tail: "short" },
  { name: "corvo", legacy: "falcao", env: ["cold", "forest"], neck: 0.5, legs: 1.6, beak: "long", tail: "short" },
  { name: "coruja", legacy: "coruja", env: ["forest", "lume"], neck: 0, legs: 1, beak: "short", tail: "short", crest: "tufts" },
  { name: "garça", legacy: "garca", env: ["river", "coast"], neck: 2.6, legs: 4.8, beak: "long", tail: "short", crest: "plume" },
  { name: "cisne", legacy: "garca", env: ["river", "cold"], neck: 2.8, legs: 0.8, beak: "flat", tail: "short", sneck: true },
  { name: "galo", legacy: "falcao", env: ["plain"], neck: 1, legs: 2.2, beak: "short", tail: "sickle", crest: "comb" },
  { name: "pomba", legacy: "falcao", env: ["plain", "river"], neck: 0.6, legs: 1, beak: "short", tail: "fan" },
  { name: "grou", legacy: "garca", env: ["river", "steppe"], neck: 2.4, legs: 4.2, beak: "long", tail: "fan", crest: "plume" },
  { name: "pavão", legacy: "falcao", env: ["plain", "lume"], neck: 1.4, legs: 2, beak: "short", tail: "peacock", crest: "plume" },
  { name: "gaivota", legacy: "garca", env: ["coast"], neck: 0.5, legs: 1.2, beak: "long", tail: "short" },
];

function beakAt(x: number, y: number, dir: number, kind: Bird["beak"]): Shape {
  const len = kind === "long" ? 2.6 : kind === "hook" ? 1.8 : kind === "flat" ? 1.5 : 1;
  const w = kind === "flat" ? 0.55 : 0.45;
  const p = [x, y - w, x + dir * len, y + (kind === "hook" ? 0.7 : 0), x, y + w];
  return PL(...p);
}

function wing(x: number, y: number, a0: number, a1: number, n: number, len: number): Shape {
  const parts: Shape[] = [];
  for (let i = 0; i < n; i++) {
    const a = (a0 + ((a1 - a0) * i) / Math.max(1, n - 1)) * D2R;
    const l = len * (1 - Math.abs(i - n * 0.3) * 0.06);
    parts.push(CAP(x, y, x + Math.cos(a) * l, y + Math.sin(a) * l, 0.95, 0.5));
  }
  return U(...parts);
}

function bird(b: Bird, pose: BirdPose): Shape {
  const parts: Shape[] = [];
  if (pose === "aberta" || b.name === "coruja") {
    // frontal, wings displayed
    parts.push(E(0, 0.5, 2.3, 4));
    const spread = pose === "pousada" ? 0 : 1;
    if (spread) {
      parts.push(wing(-1.4, -1, -170, -100, 6, 7.5));
      parts.push(wing(1.4, -1, -10, -80, 6, 7.5));
    } else {
      parts.push(E(-2, 1, 1.4, 3.4, 10), E(2, 1, 1.4, 3.4, -10));
    }
    const hy = -4 - b.neck * 0.6;
    if (b.neck > 0.3) parts.push(CAP(0, -2.6, 0.3, hy, 1, 0.8));
    parts.push(E(0.4, hy, b.name === "coruja" ? 2.2 : 1.4, b.name === "coruja" ? 1.9 : 1.3));
    if (b.name === "coruja") {
      parts.push(hole(E(-0.5, hy, 0.6, 0.6)), hole(E(1.3, hy, 0.6, 0.6)));
      parts.push(PL(-1.4, hy - 1.2, -1.8, hy - 3, -0.4, hy - 1.6), PL(2.2, hy - 1.2, 2.6, hy - 3, 1.2, hy - 1.6));
    } else parts.push(beakAt(1.6, hy + 0.1, 1, b.beak));
    // tail fan + legs
    for (let i = 0; i < 5; i++) {
      const a = (70 + i * 10) * D2R;
      parts.push(CAP(0, 3.5, Math.cos(a) * 3.6, 3.5 + Math.sin(a) * 3.6, 0.6, 0.4));
    }
    parts.push(L([-0.9, 4, -1.6, 4 + b.legs, -2.4, 4.4 + b.legs], 0.4), L([0.9, 4, 1.6, 4 + b.legs, 2.4, 4.4 + b.legs], 0.4));
  } else {
    // side view, facing +x (mirrored to face the hoist below)
    const tilt = pose === "voando" ? 0 : pose === "erguida" ? -25 : -10;
    parts.push(E(0, 0, 4, 2, tilt));
    const neckTop: [number, number] = [3 + b.neck * 0.3, -1.4 - b.neck];
    if (b.sneck) {
      const p = bez([2.6, -0.6, 5.6, -2, 1.8, -4.4, 3.8, -5.8], 14);
      parts.push(thick(p, 1.2, 0.8));
      neckTop[0] = 3.8;
      neckTop[1] = -5.8;
    } else if (b.neck > 0.3) parts.push(CAP(2.6, -0.8, neckTop[0], neckTop[1], 1, 0.7));
    else {
      neckTop[0] = 3.2;
      neckTop[1] = -1.4;
    }
    parts.push(E(neckTop[0], neckTop[1], 1.2, 1));
    parts.push(beakAt(neckTop[0] + 1, neckTop[1] + 0.1, 1, b.beak));
    if (b.crest === "comb") parts.push(PL(neckTop[0] - 0.8, neckTop[1] - 0.6, neckTop[0] - 0.3, neckTop[1] - 2, neckTop[0] + 0.2, neckTop[1] - 1.2, neckTop[0] + 0.7, neckTop[1] - 2, neckTop[0] + 1, neckTop[1] - 0.6));
    if (b.crest === "plume") parts.push(L(bez([neckTop[0] - 0.6, neckTop[1] - 0.4, neckTop[0] - 2, neckTop[1] - 1.2, neckTop[0] - 3, neckTop[1] - 0.4]), 0.3));
    if (pose === "voando") {
      parts.push(wing(0, -0.8, -150, -95, 6, 7));
      parts.push(tf(wing(0, -0.8, -150, -110, 4, 5), { x: 1, y: 0.5 }));
    } else if (pose === "erguida") parts.push(wing(-0.4, -1, -140, -70, 6, 7.2));
    else parts.push(E(-0.6, -0.3, 3, 1.4, -8));
    // tail
    if (b.tail === "sickle") for (let i = 0; i < 4; i++) parts.push(thick(bez([-3.4, -0.4, -6 - i * 0.3, -3 + i, -7 + i * 0.4, 0.6 + i * 0.6]), 0.8, 0.2));
    else if (b.tail === "peacock") {
      parts.push(E(-6, -1, 3.8, 4.4));
      for (let i = 0; i < 5; i++) {
        const a = (110 + i * 35) * D2R;
        parts.push(hole(E(-6 + Math.cos(a) * 2.6, -1 + Math.sin(a) * 3, 0.55, 0.55)));
      }
    } else parts.push(PL(-3.2, -0.6, -6.2, b.tail === "fan" ? -2 : -1, -6.2, b.tail === "fan" ? 1.6 : 0.6, -3.2, 0.8));
    if (pose !== "voando") {
      parts.push(L([0.4, 1.6, 0.6, 1.6 + b.legs, 1.6, 1.8 + b.legs], 0.38));
      parts.push(L([-0.6, 1.6, -0.8, 1.6 + b.legs, 0.2, 1.8 + b.legs], 0.38));
    }
  }
  return tf(U(...parts), { mx: true });
}

for (const b of BIRDS)
  for (const p of BIRD_POSES) {
    if (b.name === "coruja" && (p === "voando" || p === "erguida")) continue;
    add("ave", `${b.name} ${BIRD_POSE_NAME[p]}`, b.legacy, b.env, () => bird(b, p));
  }
add("ave", "coruja de asas fechadas", "coruja", ["forest"], () => bird(BIRDS[3], "pousada"));
for (const b of BIRDS.slice(0, 3)) add("ave", `${b.name} coroada`, b.legacy, b.env, () => U(bird(b, "aberta"), tf(crown(0, 5), { y: -10, s: 0.28 })));

// ───────────────────────────── sea creatures ─────────────────────────────

interface Fish {
  name: string;
  len: number;
  h: number;
  tail: "fork" | "round" | "fan";
  fins: number;
}
const FISH: Fish[] = [
  { name: "peixe", len: 6, h: 2.4, tail: "fork", fins: 2 },
  { name: "carpa", len: 5.6, h: 2.8, tail: "fan", fins: 3 },
  { name: "salmão", len: 7, h: 2.2, tail: "fork", fins: 2 },
  { name: "atum", len: 6.4, h: 2.8, tail: "fork", fins: 4 },
  { name: "enguia", len: 8, h: 1, tail: "round", fins: 0 },
  { name: "peixe-lua", len: 4.4, h: 4, tail: "round", fins: 2 },
  { name: "golfinho", len: 7, h: 2.2, tail: "fan", fins: 1 },
];
const FISH_POSES = [
  ["nadando", 0, false],
  ["subindo", -90, false],
  ["curvado", 0, true],
] as const;

function fish(f: Fish, rot: number, curved: boolean): Shape {
  const parts: Shape[] = [];
  if (curved || f.name === "enguia") {
    const p = bez([-f.len, 1.6, -f.len * 0.4, -3.6, f.len * 0.4, -3.6, f.len, 1.6], 16);
    parts.push(thick(p, f.h * 0.5, f.h * 1.3));
    parts.push(PL(-f.len, 1.6, -f.len - 2, -0.4, -f.len - 1.6, 3.6));
    parts.push(hole(E(f.len - 0.9, 1.1, 0.35, 0.35)));
  } else {
    parts.push(E(0, 0, f.len, f.h, 0, 24));
    const tx = -f.len + 0.4;
    if (f.tail === "fork") parts.push(PL(tx, 0, tx - 3, -f.h * 1.1, tx - 2, 0, tx - 3, f.h * 1.1));
    else if (f.tail === "fan") parts.push(PL(tx, 0, tx - 2.6, -f.h * 1.2, tx - 3, 0, tx - 2.6, f.h * 1.2));
    else parts.push(E(tx - 1, 0, 1.4, f.h * 0.8));
    for (let i = 0; i < f.fins; i++) {
      const x = f.len * 0.4 - i * (f.len / Math.max(2, f.fins));
      parts.push(PL(x, -f.h * 0.8, x - 1.8, -f.h * 1.5, x - 2, -f.h * 0.6));
    }
    if (f.name === "golfinho") parts.push(CAP(f.len - 0.5, 0.3, f.len + 1.8, 0.6, 0.6, 0.4));
    parts.push(hole(E(f.len * 0.62, -f.h * 0.2, 0.4, 0.4)));
    if (f.name !== "golfinho") parts.push(L(bez([f.len * 0.4, -f.h * 0.7, f.len * 0.25, 0, f.len * 0.4, f.h * 0.7]), 0.25));
  }
  return tf(U(...parts), { r: rot, mx: true });
}
for (const f of FISH)
  for (const [pn, r, c] of FISH_POSES) add("mar", `${f.name} ${pn}`, "peixe", ["coast", "river"], () => fish(f, r, c));
add("mar", "dois peixes contrapostos", "peixe", ["river", "coast"], () => U(tf(fish(FISH[0], 0, false), { y: -4, s: 0.6 }), tf(fish(FISH[0], 0, false), { y: 4, s: 0.6, mx: true })));

function octopus(arms: number): Shape {
  const parts: Shape[] = [E(0, -3.4, 3.4, 3.8)];
  for (let i = 0; i < arms; i++) {
    const x0 = -2.6 + (5.2 * i) / (arms - 1);
    const sgn = i % 2 ? 1 : -1;
    parts.push(thick(bez([x0, -0.6, x0 + sgn * 2.4, 2.4, x0 - sgn * 1.4, 4.6, x0 + sgn * 1.2, 7.2]), 1.2, 0.3));
  }
  parts.push(hole(E(-1.2, -3, 0.6, 0.7)), hole(E(1.2, -3, 0.6, 0.7)));
  return U(...parts);
}
for (const n of [5, 6, 8]) add("mar", `polvo de ${n} braços`, "serpente", ["coast"], () => octopus(n));
function crab(claws: boolean): Shape {
  const parts: Shape[] = [E(0, 0, 4.2, 2.8)];
  for (let s = -1; s <= 1; s += 2)
    for (let i = 0; i < 3; i++) parts.push(L([s * 3, 0.6 + i * 0.8, s * 6, -0.4 + i * 1.6, s * 7, 2 + i * 1.4], 0.45));
  if (claws)
    for (let s = -1; s <= 1; s += 2) {
      parts.push(L([s * 2.6, -2, s * 4, -4.6], 0.6));
      parts.push(PL(s * 3.2, -4.4, s * 4.4, -7.4, s * 5.4, -4.6, s * 4.4, -5.2));
    }
  parts.push(hole(E(-1, -1, 0.4)), hole(E(1, -1, 0.4)));
  return U(...parts);
}
add("mar", "caranguejo", "escaravelho", ["coast"], () => crab(true));
add("mar", "siri", "escaravelho", ["coast"], () => crab(false));
function shell(ribs: number, tall: boolean): Shape {
  const parts: Shape[] = [];
  const pts: number[] = [];
  for (let i = 0; i <= ribs * 2; i++) {
    const a = Math.PI + (i / (ribs * 2)) * Math.PI;
    const r = i % 2 ? 7 : 7.8;
    pts.push(Math.cos(a) * r, 2 + Math.sin(a) * r * (tall ? 1.15 : 0.9));
  }
  pts.push(1.6, 4.4, -1.6, 4.4);
  parts.push(shape([{ p: pts }]));
  parts.push(R(-2.4, 3.6, 4.8, 1.8));
  for (let i = 1; i < ribs; i++) {
    const a = Math.PI + (i / ribs) * Math.PI;
    parts.push(hole(thick([0, 3, Math.cos(a) * 6, 2 + Math.sin(a) * 6 * (tall ? 1.1 : 0.85)], 0.4, 0.2)));
  }
  return U(...parts);
}
for (const r of [5, 7, 9]) for (const t of [false, true]) add("mar", `concha de ${r} raias${t ? " alta" : ""}`, "concha", ["coast"], () => shell(r, t));
add("mar", "estrela-do-mar", "concha", ["coast"], () => shape([{ p: starPts(5, 9, 3.6, -90) }]), { star: true });
add("mar", "cavalo-marinho", "serpente", ["coast"], () =>
  U(thick(bez([0, -6, 3, -3, -2, 2, 1, 7], 18), 2.6, 0.7), E(0.4, -6.6, 1.6, 1.3), CAP(1.4, -6.6, 4, -6, 0.5), PL(-1, -4, -3.2, -2, -1.2, -1)),
);
add("mar", "tartaruga", "escaravelho", ["coast", "river"], () =>
  U(E(0, 0, 5, 3.8), E(6, 0, 1.6, 1.3), limb(3, -3, 150, 3, 0.9, 0.6).s, limb(3, 3, 30, 3, 0.9, 0.6).s, limb(-3, -3, -150, 2.6, 0.9, 0.6).s, limb(-3, 3, -30, 2.6, 0.9, 0.6).s, hole(shape([{ p: ngon(6, 2.2, 0) }]))),
);
add("mar", "baleia", "peixe", ["coast", "cold"], () =>
  tf(U(E(0, 0, 7, 3.2), PL(-6.4, 0, -9.6, -3, -8.6, 0, -9.6, 3), L([5, -3.2, 4, -6, 5, -6.6], 0.4), L([5, -3.2, 6, -6, 5.6, -6.8], 0.4), hole(E(4.6, 0.2, 0.45))), { mx: true }),
);
add("mar", "lula", "serpente", ["coast"], () => U(PL(0, -9, 3, -3, 2, 2, -2, 2, -3, -3), ...[-1.5, -0.5, 0.5, 1.5].map((x) => thick(bez([x, 1.8, x * 2, 5, x * 0.6, 8]), 0.7, 0.25))));

// ───────────────────────────── plants ─────────────────────────────

function petal(kind: number, len: number, w: number): Shape {
  if (kind === 0) return E(0, -len / 2, w, len / 2);
  if (kind === 1) return PL(0, 0, w, -len * 0.45, 0, -len, -w, -len * 0.45);
  return U(E(-w * 0.5, -len * 0.62, w * 0.6, len * 0.38), E(w * 0.5, -len * 0.62, w * 0.6, len * 0.38), PL(-w, -len * 0.55, 0, 0, w, -len * 0.55));
}
const PETAL_NAME = ["redondas", "pontudas", "fendidas"];
function flower(n: number, kind: number, stem: boolean): Shape {
  const head = U(around(petal(kind, 5.4, 1.9 - n * 0.08), n, 0), ring(0, 0, 0.6, 1.4), E(0, 0, 0.5));
  if (!stem) return head;
  return U(tf(head, { y: -3, s: 0.8 }), thick([0, -2, 0.4, 3, 0, 9], 0.8, 0.5), tf(E(0, 0, 2, 0.8, -30), { x: 2, y: 4 }), tf(E(0, 0, 2, 0.8, 30), { x: -2, y: 6 }));
}
for (let n = 3; n <= 8; n++)
  for (let k = 0; k < 3; k++)
    for (const st of [false, true]) {
      if (n === 4 && k === 1) continue; // four pointed petals read as a cross
      add("planta", `flor de ${n} pétalas ${PETAL_NAME[k]}${st ? " com haste" : ""}`, "flor", ["plain", "river", "forest"], () => flower(n, k, st), { simple: !st && n === 5 });
    }

function leafShape(kind: number): Shape {
  switch (kind) {
    case 0:
      return U(PL(0, 9, 3.6, 2, 3.2, -4, 0, -9, -3.2, -4, -3.6, 2), L([0, 9, 0, -7], 0.4));
    case 1: {
      // lobed (oak-like)
      const p: number[] = [];
      for (let i = 0; i <= 20; i++) {
        const t = i / 20;
        const y = 8 - t * 16;
        const w = Math.sin(t * Math.PI) * 4 * (1 + 0.3 * Math.sin(t * Math.PI * 8));
        p.push(w, y);
      }
      for (let i = 20; i >= 0; i--) {
        const t = i / 20;
        const y = 8 - t * 16;
        const w = Math.sin(t * Math.PI) * 4 * (1 + 0.3 * Math.sin(t * Math.PI * 8));
        p.push(-w, y);
      }
      return U(shape([{ p }]), thick([0, 8, 0, 9.6], 0.6));
    }
    case 2:
      return U(E(0, -1, 3, 7), L([0, 6, 0, 9.4], 0.6));
    case 3:
      // heart-shaped
      return U(E(-2, -2.6, 3, 4, -25), E(2, -2.6, 3, 4, 25), PL(-4.6, -1, 0, 6.4, 4.6, -1), L([0, 6, 0, 9], 0.5));
    case 4:
      // fern frond
      return U(thick(bez([0, 9, 0.6, 0, -0.6, -6, 0, -9]), 0.7, 0.3), ...[...Array(7)].flatMap((_, i) => [E(-1.8, 6 - i * 2, 1.8 - i * 0.15, 0.6, -25), E(1.8, 6 - i * 2, 1.8 - i * 0.15, 0.6, 25)]));
    default:
      // palmate (5-lobed, not the twelve-pointed leaf of any real flag)
      return U(around(tf(E(0, -3.6, 1.3, 3.6), {}), 5, -72), E(0, 0, 1.8), thick([0, 0, 0, 8], 0.6));
  }
}
const LEAF_NAME = ["folha lanceolada", "folha de carvalho", "folha oval", "folha-coração", "fronde de feto", "folha espalmada"];
for (let k = 0; k < 6; k++) {
  add("planta", LEAF_NAME[k], "folha", ["forest", "plain"], () => leafShape(k), { simple: true });
  add("planta", `${LEAF_NAME[k]} dupla`, "folha", ["forest", "plain"], () => U(tf(leafShape(k), { r: -30, s: 0.6, x: -3, y: 1 }), tf(leafShape(k), { r: 30, s: 0.6, x: 3, y: 1 })));
  add("planta", `ramo de ${LEAF_NAME[k]}s`, "folha", ["forest", "plain"], () => U(thick([0, 9, 0, -2], 0.6), tf(leafShape(k), { r: -50, s: 0.45, x: -3, y: 2 }), tf(leafShape(k), { r: 50, s: 0.45, x: 3, y: 0 }), tf(leafShape(k), { s: 0.45, y: -5 })));
}

function ear(): Shape {
  const parts: Shape[] = [thick([0, 9, 0, -3], 0.5)];
  for (let i = 0; i < 6; i++) parts.push(E(-0.8, 2 - i * 1.6, 0.8, 1.3, -25), E(0.8, 2 - i * 1.6, 0.8, 1.3, 25));
  parts.push(E(0, -7.4, 0.7, 1.4));
  for (let i = 0; i < 5; i++) parts.push(L([0, -7 + i * 1.6, (i % 2 ? 1 : -1) * 2.6, -9.4 + i * 1.6], 0.2));
  return U(...parts);
}
add("planta", "espiga", "espiga", ["plain", "river"], ear);
add("planta", "três espigas", "espiga", ["plain", "river"], () => U(tf(ear(), { r: -25, s: 0.85, x: -2 }), ear(), tf(ear(), { r: 25, s: 0.85, x: 2 })));
add("planta", "feixe de espigas", "espiga", ["plain"], () => U(...[-30, -15, 0, 15, 30].map((r) => tf(ear(), { r, s: 0.8, y: -1 })), R(-2.2, 2.6, 4.4, 1.2)));
add("planta", "cinco espigas", "espiga", ["plain", "river"], () => U(...[-40, -20, 0, 20, 40].map((r) => tf(ear(), { r, s: 0.75, y: 2 }))));
const FRUITS: [string, () => Shape][] = [
  ["romã", () => U(E(0, 1, 6, 5.6), PL(-2, -4, -1.4, -7, 0, -5, 1.4, -7, 2, -4))],
  ["maçã", () => U(E(-2, 1, 4, 5.4), E(2, 1, 4, 5.4), L([0, -4, 0.6, -7.4], 0.6), tf(E(0, 0, 2.2, 0.9, -30), { x: 2.6, y: -6.6 }))],
  ["pera", () => U(E(0, 3, 4.8, 5), E(0, -2.6, 2.6, 3.6), L([0, -6, 0.6, -8.6], 0.6))],
  ["cacho de uvas", () => U(...[[0, -4], [-2.4, -4], [2.4, -4], [-1.2, -2], [1.2, -2], [-3.6, -2], [3.6, -2], [0, 0], [-2.4, 0], [2.4, 0], [-1.2, 2], [1.2, 2], [0, 4]].map(([x, y]) => E(x, y + 1.6, 1.3)), L([0, -5, 0, -8.4], 0.5), tf(leafShape(5), { x: 3, y: -6.4, s: 0.3 }))],
  ["bolota", () => U(E(0, 2, 3.4, 4.6), PL(-4, -1.6, 4, -1.6, 3, -4, -3, -4), L([0, -4, 0, -6.6], 0.6))],
  ["pinha", () => U(E(0, 0.6, 4, 6.6), ...[...Array(4)].map((_, i) => hole(L([-3, -3 + i * 2.2, 3, -2 + i * 2.2], 0.4))), L([0, -6, 0, -8], 0.6))],
  ["cogumelo", () => U(PL(-7, 0, -5, -4, 0, -6, 5, -4, 7, 0), R(-1.6, 0, 3.2, 6), hole(E(-3, -2.4, 0.8)), hole(E(1.8, -3.2, 0.8)))],
  ["cabaça", () => U(E(0, 3, 4.6, 4.4), E(0, -3, 2.6, 2.6), L([0, -5.4, 1.6, -7.6], 0.6))],
  ["lírio-d'água", () => U(PL(-7, 2, -3, -3, -1.5, 1, 0, -6, 1.5, 1, 3, -3, 7, 2), E(0, 3, 7, 1.4))],
  ["lótus", () => U(PL(-7, 2, -5, -3, -2, 0, 0, -7, 2, 0, 5, -3, 7, 2), PL(-3, 2, -1, -3, 1, -3, 3, 2), E(0, 3.4, 6, 1.2))],
  ["cardo", () => U(E(0, -3, 3, 2.6), ...[...Array(7)].map((_, i) => L([(i - 3) * 0.9, -5, (i - 3) * 1.6, -8.4], 0.4)), PL(-3, -1, 3, -1, 1.2, 2, -1.2, 2), thick([0, 2, 0, 8.6], 0.6), tf(E(0, 0, 2, 0.7, -30), { x: 2, y: 5 }))],
  ["junco", () => U(...[-2, 0, 2].map((x) => thick(bez([x, 9, x, 2, x * 1.5, -4]), 0.5, 0.3)), ...[-2, 0, 2].map((x) => E(x * 1.45, -4 - Math.abs(x), 0.8, 2.4)))],
];
for (const [n, f] of FRUITS) add("planta", n, n === "lótus" || n === "lírio-d'água" ? "lotus" : "flor", ["plain", "river", "forest"], f);

// ───────────────────────────── trees ─────────────────────────────

const CROWNS_T: [string, (h: number) => Shape][] = [
  ["redonda", (h) => U(E(0, -h - 2, 5.6, 4.6), E(-3.4, -h, 3, 2.6), E(3.4, -h, 3, 2.6))],
  ["de carvalho", (h) => U(...[[-3.4, -h], [0, -h - 3], [3.4, -h], [-2, -h - 5.4], [2, -h - 5], [0, -h + 0.4]].map(([x, y]) => E(x, y, 2.8)))],
  ["pinheiro", (h) => U(...[0, 1, 2, 3].map((i) => PL(-6 + i * 1.3, -h + 1 - i * 2.6, 0, -h - 4 - i * 2.6, 6 - i * 1.3, -h + 1 - i * 2.6)))],
  ["cipreste", (h) => E(0, -h - 3, 2.4, 6.4)],
  ["palmeira", (h) => U(...[-160, -130, -100, -70, -40, -20].map((a) => thick(bez([0, -h - 2, Math.cos(a * D2R) * 4, -h - 4 + Math.sin(a * D2R) * 2, Math.cos(a * D2R) * 7, -h - 1 + Math.sin(a * D2R) * 3]), 1.4, 0.3)), E(-0.8, -h - 0.8, 0.8), E(0.8, -h - 0.6, 0.8))],
  ["salgueiro", (h) => U(E(0, -h - 1, 5.4, 3.2), ...[-4, -2, 0, 2, 4].map((x) => thick([x, -h, x * 1.2, -h + 5], 1, 0.3)))],
  ["baobá", (h) => U(R(-2, -h, 4, h), ...[-4, -2, 0, 2, 4].map((x) => thick([x * 0.4, -h, x, -h - 2 - Math.abs(x) * 0.3], 0.7, 0.4)), ...[-4.4, -2, 0.2, 2.2, 4.4].map((x) => E(x, -h - 3 - Math.abs(x) * 0.2, 1.4, 1.1)))],
  ["frutífera", (h) => U(E(0, -h - 2, 5.6, 4.6), hole(E(-2, -h - 2, 0.7)), hole(E(2, -h - 3.4, 0.7)), hole(E(0.6, -h, 0.7)), hole(E(-3.4, -h - 4, 0.7)), hole(E(3.2, -h - 0.6, 0.7)))],
  ["bétula", (h) => U(E(0, -h - 3, 3.4, 5.2), hole(L([0, -h - 6, 0, -h], 0.3)))],
  ["acácia", (h) => U(E(0, -h - 2, 7, 1.8), thick([0, -h + 2, -3, -h - 1], 0.6), thick([0, -h + 2, 3, -h - 1], 0.6))],
];
const BASES: [string, (h: number) => Shape | null][] = [
  ["", () => null],
  [" sobre monte", () => PL(-8, 9, -5, 6.2, 0, 5.4, 5, 6.2, 8, 9)],
  [" arrancada", () => U(...[-60, -30, 0, 30, 60].map((a) => thick([0, 6, Math.sin(a * D2R) * 4.4, 6 + Math.cos(a * D2R) * 3], 0.7, 0.3)))],
];
for (const [cn, crownF] of CROWNS_T)
  for (const [bn, baseF] of BASES) {
    const name = `árvore ${cn}${bn}`;
    add("arvore", cn === "pinheiro" ? `pinheiro${bn}` : cn === "cipreste" || cn === "palmeira" || cn === "salgueiro" || cn === "baobá" || cn === "bétula" || cn === "acácia" ? `${cn}${bn}` : name, cn === "pinheiro" || cn === "cipreste" ? "pinheiro" : "arvore", cn === "palmeira" || cn === "acácia" || cn === "baobá" ? ["desert", "coast"] : cn === "pinheiro" || cn === "bétula" ? ["cold", "forest", "mountain"] : ["forest", "plain", "river"], () => {
      const h = 1;
      const trunk = cn === "baobá" ? null : thick([0, 6, 0, -h - 1], 1.6, 0.9);
      return U(trunk, crownF(h), baseF(h));
    });
  }
add("arvore", "bosque de três pinheiros", "pinheiro", ["forest", "cold"], () => U(...[-5, 0, 5].map((x, i) => tf(U(thick([0, 6, 0, -1], 1.4, 0.8), CROWNS_T[2][1](1)), { x, s: i === 1 ? 0.6 : 0.48, y: i === 1 ? -1 : 0.6 }))));
add("arvore", "duas palmeiras", "arvore", ["desert", "coast"], () => U(...[-3.6, 3.6].map((x, i) => tf(U(thick([0, 6, i ? 1 : -1, -2], 1.2, 0.8), CROWNS_T[4][1](1)), { x, s: 0.62 }))));

// ───────────────────────────── heavenly bodies ─────────────────────────────

for (const n of [4, 5, 7, 8, 9, 10, 12])
  for (const [rn, k] of [
    ["aguda", 0.42],
    ["larga", 0.62],
  ] as const) {
    add("astro", `estrela de ${n} pontas ${rn}`, n === 8 ? "estrelaOito" : "estrelaOito", ["desert", "cold", "plain"], () => shape([{ p: starPts(n, 9.4, 9.4 * k) }]), { star: true, simple: true });
  }
for (const n of [5, 7, 8, 9])
  add("astro", `estrela vazada de ${n} pontas`, "estrelaOito", ["cold", "desert"], () => U(shape([{ p: starPts(n, 9.4, 4.4) }]), E(0, 0, 1.8, 1.8, 0, 16, true)), { star: true, simple: true });
for (const n of [3, 5, 7])
  add("astro", `constelação de ${n} estrelas`, "estrelaOito", ["cold", "desert", "lume"], () => {
    const parts: Shape[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + 0.4;
      const r = i % 2 ? 6 : 3.4;
      parts.push(shape([{ p: starPts(7, 2.6, 1.1, -90, Math.cos(a) * r, Math.sin(a) * r) }]));
    }
    return U(...parts);
  }, { star: true });
for (const [cn, len] of [
  ["cometa", 10],
  ["estrela cadente", 7],
] as const)
  add("astro", cn, "estrelaOito", ["desert", "cold"], () => U(shape([{ p: starPts(7, 4, 1.8, -90, 4, -4) }]), PL(3, -2.4, -len + 3, len - 4, 2, -4.6), PL(3.2, -3.2, -len + 4, len - 6, 1.4, -4.4)), { star: true });

function sun(n: number, style: number, face: boolean): Shape {
  const parts: Shape[] = [E(0, 0, 4.6, 4.6, 0, 28)];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 360;
    if (style === 0) parts.push(tf(PL(-0.9, -5.2, 0, -9.6, 0.9, -5.2), { r: a }));
    else if (style === 1) parts.push(tf(thick(bez([0, -5, 1.2, -6.6, -1.2, -8, 0, -9.8]), 1.4, 0.3), { r: a }));
    else parts.push(tf(PL(-0.8, -5.2, 0, i % 2 ? -7.2 : -9.8, 0.8, -5.2), { r: a }));
  }
  if (face) parts.push(hole(E(-1.6, -1, 0.6)), hole(E(1.6, -1, 0.6)), hole(thick(bez([-1.8, 1.4, 0, 2.6, 1.8, 1.4]), 0.5)));
  return U(...parts);
}
const SUN_STYLE = ["de raios retos", "flamejante", "de raios alternados"];
for (const n of [10, 12, 16, 20])
  for (let s = 0; s < 3; s++) add("astro", `sol ${SUN_STYLE[s]} (${n})`, s === 1 ? "solRaiado" : "sol", ["desert", "plain", "lume"], () => sun(n, s, false), { wheel: true, simple: true });
for (let s = 0; s < 3; s++) add("astro", `sol com rosto ${SUN_STYLE[s]}`, "sol", ["desert", "plain"], () => sun(14, s, true), { wheel: true });
for (const n of [7, 9, 11])
  add("astro", `sol nascente (${n} raios)`, "sol", ["coast", "plain", "desert"], () => {
    const parts: Shape[] = [];
    const pts: number[] = [];
    for (let i = 0; i <= 16; i++) pts.push(-5 + Math.cos(Math.PI + (i / 16) * Math.PI) * -5 - 5 + 5, 0);
    for (let i = 0; i <= 18; i++) {
      const a = Math.PI + (i / 18) * Math.PI;
      pts.push(Math.cos(a) * 5, 2 + Math.sin(a) * 5);
    }
    parts.push(shape([{ p: pts.slice(34) }]));
    for (let i = 0; i < n; i++) {
      const a = 180 + ((i + 0.5) / n) * 180;
      parts.push(tf(PL(-0.7, 0, 0, -4.6, 0.7, 0), { r: a + 90, x: Math.cos(a * D2R) * 5.8, y: 2 + Math.sin(a * D2R) * 5.8 }));
    }
    parts.push(R(-9, 2.4, 18, 1.2), R(-7, 4.4, 14, 1), R(-5, 6.2, 10, 0.9));
    return U(...parts);
  }, { wheel: false });
function crescent(rot: number, thin: boolean): Shape {
  const r0 = 8.4;
  const off = thin ? 3 : 4.4;
  const pts: number[] = [];
  // outer arc then inner arc (lune), as one polygon
  const n = 26;
  const r1 = r0 * 0.86;
  const a0 = Math.acos((off * off + r0 * r0 - r1 * r1) / (2 * off * r0));
  for (let i = 0; i <= n; i++) {
    const a = a0 + (i / n) * (Math.PI * 2 - 2 * a0);
    pts.push(Math.cos(a) * r0, Math.sin(a) * r0);
  }
  const b0 = Math.atan2(Math.sin(a0) * r0, Math.cos(a0) * r0 - off);
  for (let i = n; i >= 0; i--) {
    const a = b0 + (i / n) * (Math.PI * 2 - 2 * b0);
    pts.push(off + Math.cos(a) * r1, Math.sin(a) * r1);
  }
  return tf(shape([{ p: pts }]), { r: rot });
}
const CRES_NAME: [string, number][] = [
  ["crescente voltado para cima", -90],
  ["crescente voltado à haste", 180],
  ["minguante", 0],
  ["crescente deitado", 90],
];
for (const [cn, r] of CRES_NAME)
  for (const thin of [false, true]) add("astro", `${cn}${thin ? " fino" : ""}`, "crescente", ["desert", "cold", "lume"], () => crescent(r, thin), { crescent: true, simple: true });
add("astro", "lua cheia com halo", "anel", ["cold", "lume"], () => U(E(0, 0, 5.4), ring(0, 0, 7.4, 8.8, 32)), { simple: true });
add("astro", "eclipse", "anel", ["lume", "desert"], () => U(ring(0, 0, 5.2, 6.8, 28), ...[...Array(12)].map((_, i) => tf(PL(-0.5, -7.2, 0, -9.6, 0.5, -7.2), { r: i * 30 + 15 }))), { wheel: true });
add("astro", "lua e nuvem", "crescente", ["cold", "coast"], () => U(tf(crescent(180, false), { s: 0.7, y: -2 }), E(-2, 5, 4, 2), E(2.4, 4.4, 3.4, 2.4), E(0, 6, 6, 1.6)), { crescent: true });
add("astro", "nuvem", "onda", ["coast", "cold"], () => U(E(-3, 1.6, 4.4, 3), E(2.6, 0.6, 4.4, 3.6), E(0, -1.6, 3.6, 3.4), E(0, 3.2, 8, 1.8)));

// ───────────────────────────── crowns ─────────────────────────────

/** Crown: points 3/5/7, tip 0 spike / 1 ball / 2 leaf / 3 gem; style 4 mural, 5 eastern, 6 circlet, 7 arched. */
function crown(tip: number, points: number): Shape {
  const parts: Shape[] = [R(-7, 2, 14, 3.4)];
  parts.push(hole(E(-3.6, 3.7, 0.8, 0.8)), hole(shape([{ p: ngon(4, 1.1, 0, 0, 3.7) }])), hole(E(3.6, 3.7, 0.8, 0.8)));
  if (tip === 4) {
    for (let i = 0; i < points; i++) {
      const x = -7 + (14 * (i + 0.5)) / points;
      parts.push(R(x - 1.1, -3.2, 2.2, 5.4));
    }
    parts.push(R(-7, -0.6, 14, 2.8));
    return U(...parts);
  }
  if (tip === 6) return U(R(-7, 0.6, 14, 2.4), E(0, -0.4, 1.4, 1.8), E(-4, 0.4, 0.9), E(4, 0.4, 0.9), hole(E(0, -0.4, 0.6, 0.9)));
  if (tip === 7) {
    parts.push(PL(-7, 2, -6.4, -1, -4, -3.6, 0, -4.6, 4, -3.6, 6.4, -1, 7, 2));
    parts.push(hole(PL(-5, 1.4, -4.2, -1.4, -1.2, -2.6, -1.2, 1.4)), hole(PL(5, 1.4, 4.2, -1.4, 1.2, -2.6, 1.2, 1.4)));
    parts.push(E(0, -5.8, 1.5), R(-0.5, -8.6, 1, 1.6));
    return U(...parts);
  }
  const pts: number[] = [-7, 2.2];
  for (let i = 0; i < points; i++) {
    const x = -7 + (14 * (i + 0.5)) / points;
    const h = tip === 5 ? -6.4 : i % 2 === (points % 4 === 1 ? 0 : 1) ? -5.4 : -3.6;
    pts.push(x - 7 / points, 0.6, x, h, x + 7 / points, 0.6);
    if (tip === 1) parts.push(E(x, h - 0.6, 0.95));
    if (tip === 2) parts.push(E(x - 0.8, h - 0.4, 0.8, 1.4, -30), E(x + 0.8, h - 0.4, 0.8, 1.4, 30), E(x, h - 1.4, 0.7, 1.6));
    if (tip === 3) parts.push(shape([{ p: ngon(4, 1.3, 0, x, h - 0.8) }]));
  }
  pts.push(7, 2.2);
  parts.push(shape([{ p: pts }]));
  return U(...parts);
}
const CROWN_TIP = ["de pontas", "de pérolas", "de folhas", "de gemas"];
for (const pts of [3, 5, 7]) for (let t = 0; t < 4; t++) add("coroa", `coroa ${CROWN_TIP[t]} (${pts})`, "coroa", ["plain"], () => crown(t, pts));
for (const n of [3, 4, 5]) add("coroa", `coroa mural de ${n} torres`, "coroa", ["plain", "mountain"], () => crown(4, n));
for (const n of [5, 7, 9]) add("coroa", `coroa oriental (${n})`, "coroa", ["desert", "steppe"], () => crown(5, n));
add("coroa", "diadema", "coroa", ["plain"], () => crown(6, 0));
add("coroa", "coroa fechada", "coroa", ["plain"], () => crown(7, 0));
add("coroa", "coroa sobre almofada", "coroa", ["plain"], () => U(tf(crown(1, 5), { y: -2.4, s: 0.85 }), E(0, 5.4, 8, 2.2), E(-8, 6.6, 1.2), E(8, 6.6, 1.2)));
add("coroa", "coroa de louros", "coroa", ["plain"], () => U(...[...Array(7)].flatMap((_, i) => {
  const a = (200 + i * 22) * D2R;
  const b = (-20 - i * 22) * D2R;
  return [E(Math.cos(a) * 6.4, Math.sin(a) * -6.4, 0.9, 2, (a / D2R) - 90 + 30), E(Math.cos(b) * 6.4, Math.sin(b) * -6.4, 0.9, 2, b / D2R - 90 - 30)];
}), L(bez([-5, 5, -8, 0, -4.4, -6]), 0.4), L(bez([5, 5, 8, 0, 4.4, -6]), 0.4)));

// ───────────────────────────── tools ─────────────────────────────

const TOOLS: [string, FlagGlyph, SymEnv[], () => Shape][] = [
  ["martelo", "machado", ["mountain", "plain"], () => U(R(-0.8, -3, 1.6, 12), R(-4.6, -7.4, 9.2, 4.4))],
  ["malho", "machado", ["mountain"], () => U(R(-0.7, -2, 1.4, 11), E(0, -5.4, 4.4, 3, 0))],
  ["bigorna", "machado", ["mountain", "plain"], () => U(PL(-8, -3.4, 6, -3.4, 8, -1.4, 3.6, -1.4, 2, 1.6, 3.6, 4.6, -3.6, 4.6, -2, 1.6, -4.4, -1.4), R(-5, 4.6, 10, 2))],
  ["chave de anel", "chave", ["plain"], () => U(ring(-4.2, 0, 2, 3.6), R(-0.8, -0.8, 9, 1.6), R(5.6, 0.8, 1.4, 3), R(3.2, 0.8, 1.2, 2.2))],
  ["chave de trevo", "chave", ["plain"], () => U(ring(-5.4, -1.8, 1, 1.9), ring(-5.4, 1.8, 1, 1.9), ring(-7.6, 0, 1, 1.9), R(-4, -0.7, 12, 1.4), R(6.2, 0.7, 1.4, 3.2), R(3.4, 0.7, 1.2, 2.4))],
  ["chave antiga", "chave", ["plain", "lume"], () => U(ring(0, -5.4, 1.6, 3.6), R(-0.8, -2, 1.6, 11), R(0.8, 5, 3, 1.4), R(0.8, 7.2, 2.4, 1.4))],
  ["duas chaves", "chave", ["plain"], () => U(tf(U(ring(-4.2, 0, 1.6, 3), R(-1.2, -0.7, 9, 1.4), R(5.6, 0.7, 1.4, 2.6)), { y: -3.4, s: 0.9 }), tf(U(ring(-4.2, 0, 1.6, 3), R(-1.2, -0.7, 9, 1.4), R(5.6, 0.7, 1.4, 2.6)), { y: 3.4, s: 0.9, mx: true }))],
  ["balança", "chave", ["plain"], () => U(R(-0.6, -6, 1.2, 14), R(-8, -6, 16, 1.2), R(-4, 7.4, 8, 1.4), L([-7, -5, -9, 1, -5, 1, -7, -5], 0.3), L([7, -5, 5, 1, 9, 1, 7, -5], 0.3), PL(-9.6, 1, -4.4, 1, -5.4, 3, -8.6, 3), PL(4.4, 1, 9.6, 1, 8.6, 3, 5.4, 3), E(0, -7, 1.2))],
  ["arado", "espiga", ["plain", "river"], () => U(thick([-8, -6, 4, 4], 1), PL(2, 2, 8.4, 5.4, 2.4, 6.4), thick([-1.6, -0.8, -3.6, 5.4], 0.8), thick([-8, -6, -9.4, -4.6], 0.8))],
  ["âncora", "concha", ["coast"], () => U(R(-0.7, -6, 1.4, 13.4), ring(0, -7.4, 0.9, 2), R(-4, -3.6, 8, 1.3), thick(bez([-7, 3, -5.6, 8.4, 0, 8.4]), 1.2), thick(bez([7, 3, 5.6, 8.4, 0, 8.4]), 1.2), PL(-7.8, 3.6, -7, 1.4, -5.4, 3.8), PL(7.8, 3.6, 7, 1.4, 5.4, 3.8))],
  ["âncora com cabo", "concha", ["coast"], () => U(R(-0.7, -6, 1.4, 13.4), ring(0, -7.4, 0.9, 2), R(-4, -3.6, 8, 1.3), thick(bez([-7, 3, -5.6, 8.4, 0, 8.4]), 1.2), thick(bez([7, 3, 5.6, 8.4, 0, 8.4]), 1.2), L(bez([0, -7.4, 6, -6, -5, 0, 4, 5]), 0.45))],
  ["ampulheta", "roda", ["desert"], () => U(R(-6, -8.4, 12, 1.4), R(-6, 7, 12, 1.4), PL(-4.6, -7, 4.6, -7, 0.8, 0, 4.6, 7, -4.6, 7, -0.8, 0), hole(PL(-3, -5.6, 3, -5.6, 0, -1.4)), R(-5.6, -7, 0.7, 14), R(4.9, -7, 0.7, 14))],
  ["lanterna", "chama", ["lume", "plain"], () => U(ring(0, -8, 0.6, 1.4), PL(-3, -6.4, 3, -6.4, 4, -4.6, -4, -4.6), R(-3.6, -4.6, 7.2, 9.4), R(-4.4, 4.8, 8.8, 1.6), hole(R(-2.4, -3.4, 4.8, 7)), PL(0, -2.4, 1.2, 0.6, 0, 2.6, -1.2, 0.6))],
  ["fuso", "lanca", ["plain"], () => U(E(0, 0, 2.6, 6), thick([0, -9.4, 0, 9.4], 0.6), R(-3, 6.4, 6, 1.2))],
  ["tesoura de tosquia", "machado", ["steppe", "plain"], () => U(PL(-2.6, -9, -0.4, -9, -0.2, 2, -2.2, 2), PL(2.6, -9, 0.4, -9, 0.2, 2, 2.2, 2), ring(0, 5.4, 2.2, 3.6))],
  ["sino", "torre", ["plain", "mountain"], () => U(PL(-6.4, 5, -4.4, 3.4, -4, -3, -2, -6, 2, -6, 4, -3, 4.4, 3.4, 6.4, 5), E(0, 6.6, 1.4), ring(0, -7.6, 0.6, 1.6))],
  ["sino com badalo", "torre", ["plain", "mountain"], () => U(PL(-7, 4.4, -4.6, 2.6, -4.6, -3.6, -2, -6.4, 2, -6.4, 4.6, -3.6, 4.6, 2.6, 7, 4.4), E(-1.8, 6.6, 1.4), R(-7.4, 4.2, 14.8, 1))],
  ["ânfora", "gota", ["coast", "plain"], () => U(E(0, 1.4, 4.4, 6), R(-1.6, -8.4, 3.2, 4.4), R(-2.6, -9, 5.2, 1.2), L(bez([-1.6, -7.4, -5, -6.4, -4, -2.4]), 0.6), L(bez([1.6, -7.4, 5, -6.4, 4, -2.4]), 0.6), PL(-1, 7, 1, 7, 0, 9.4))],
  ["jarro", "gota", ["river", "plain"], () => U(E(0, 2, 5, 5.6), R(-2.4, -6.6, 4.8, 3.6), PL(-2.4, -6.6, -4.6, -8, -2.4, -4.6), L(bez([2.4, -5, 7, -4, 4.6, 2]), 0.7))],
  ["cálice", "gota", ["plain", "lume"], () => U(PL(-6, -8, 6, -8, 4, -2, 1, 0, -1, 0, -4, -2), R(-0.8, 0, 1.6, 5.6), PL(-4.6, 8.4, 4.6, 8.4, 2, 5.4, -2, 5.4))],
  ["taça com chama", "chama", ["lume"], () => U(PL(-6, -2, 6, -2, 4, 3, 1, 4, -1, 4, -4, 3), R(-0.8, 4, 1.6, 2.6), R(-4, 6.6, 8, 1.6), PL(-3, -2, -3.4, -6, -1, -4.6, 0, -9.4, 1, -4.6, 3.4, -6, 3, -2))],
  ["corno de caça", "arco", ["forest", "steppe"], () => U(thick(bez([-7, -3, -4, 6, 4, 6, 7.6, -4.6], 16), 0.8, 3.6), L(bez([-6, -1, 0, -7, 4, -6]), 0.4))],
  ["lira", "arco", ["plain"], () => U(thick(bez([-3, 7, -8, 2, -6, -6, -3, -8.6]), 1.2, 0.8), thick(bez([3, 7, 8, 2, 6, -6, 3, -8.6]), 1.2, 0.8), R(-4.4, -5.4, 8.8, 1.2), R(-3.4, 6.4, 6.8, 1.6), L([-1.6, -4.4, -1.6, 6.4], 0.3), L([0, -4.4, 0, 6.4], 0.3), L([1.6, -4.4, 1.6, 6.4], 0.3))],
  ["harpa", "arco", ["plain", "forest"], () => U(thick(bez([-5, 8, -6.4, -4, -3, -9, 6, -6]), 1.4, 1), thick([-5, 8, 6, 6], 1.2), thick([6, -6, 6, 6], 0.9), ...[-3, -1, 1, 3, 5].map((x) => L([x, -6.4 + Math.abs(x - 6) * 0.1, x, 6.6], 0.25)))],
  ["tambor", "roda", ["steppe", "plain"], () => U(E(0, -4, 6, 2), R(-6, -4, 12, 9), E(0, 5, 6, 2), hole(L([-6, -2, -3, 5, 0, -2, 3, 5, 6, -2], 0.4)), L([-4, -10, 0, -5.4], 0.6))],
  ["pena", "folha", ["plain"], () => U(tf(U(E(0, -1, 2.6, 8), L([0, 9.6, 0, -8], 0.5), hole(L([0.4, -2, 2.6, -4.4], 0.35)), hole(L([-0.4, 2, -2.6, -0.4], 0.35))), { r: 30 }))],
  ["pente", "roda", ["plain"], () => U(R(-7, -6, 14, 4), ...[...Array(9)].map((_, i) => R(-6.6 + i * 1.6, -2, 0.9, 8)))],
  ["escada", "torre", ["mountain"], () => U(R(-4.6, -9, 1.4, 18), R(3.2, -9, 1.4, 18), ...[-6, -2, 2, 6].map((y) => R(-3.2, y, 6.4, 1.2)))],
  ["colmeia", "roda", ["plain", "forest"], () => U(...[0, 1, 2, 3].map((i) => E(0, 4 - i * 3.2, 6.4 - i * 1.2, 1.8)), R(-1, 4, 2, 2.6), hole(E(0, 4.6, 0.9, 0.9)), R(-7, 6.4, 14, 1.2))],
  ["cesto", "espiga", ["river", "plain"], () => U(PL(-7, -2, 7, -2, 5, 7, -5, 7), L(bez([-6, -2, -6, -9, 6, -9, 6, -2]), 0.8), hole(L([-5, 0.6, 5, 0.6], 0.4)), hole(L([-4.4, 3.6, 4.4, 3.6], 0.4)))],
  ["roca", "lanca", ["plain"], () => U(thick([0, -9, 0, 9], 0.7), E(0, -4.6, 2.2, 3.6), R(-3, 6, 6, 1.4))],
  ["candeia", "chama", ["lume", "desert"], () => U(PL(-8, 1, 6, 1, 8.6, -1.4, 6, 4, -6, 4), PL(5, -1, 5.6, -6, 7.2, -3, 7.2, -1), E(-8, 2.4, 1.6, 1.2))],
];
for (const [n, g, env, f] of TOOLS) add("ferramenta", n, g, env, f);
function wheel(spokes: number, rim: boolean): Shape {
  const parts: Shape[] = [ring(0, 0, 6.6, 8.6, 32), E(0, 0, 2, 2, 0, 16)];
  for (let i = 0; i < spokes; i++) parts.push(tf(R(-0.6, -7, 1.2, 6), { r: (i * 360) / spokes }));
  if (rim) for (let i = 0; i < spokes * 2; i++) parts.push(tf(E(0, -8.6, 0.7), { r: (i * 180) / spokes }));
  return U(...parts);
}
for (const s of [5, 6, 7, 9]) for (const rim of [false, true]) add("ferramenta", `roda de ${s} raios${rim ? " cravejada" : ""}`, "roda", ["plain", "steppe"], () => wheel(s, rim), { wheel: true });
function ship(sails: number, oars: boolean, waves: boolean): Shape {
  const parts: Shape[] = [PL(-9, -0.6, 9, -0.6, 6.4, 3.4, -6.4, 3.4), PL(9, -0.6, 10, -3, 8, -0.6)];
  for (let i = 0; i < sails; i++) {
    const x = sails === 1 ? 0 : -4 + (8 * i) / (sails - 1);
    parts.push(R(x - 0.3, -9, 0.6, 8.4));
    parts.push(PL(x - 3, -8, x + 3, -8, x + 3.4, -2.6, x - 3.4, -2.6));
  }
  if (oars) for (let i = 0; i < 5; i++) parts.push(L([-5 + i * 2.4, 2, -6.4 + i * 2.4, 6], 0.35));
  if (waves) parts.push(thick(bez([-9, 5.6, -5, 3.6, -1, 7.4, 3, 5.4, 7, 3.6, 9, 5.6], 18), 1.1));
  return U(...parts);
}
for (const s of [1, 2, 3]) for (const o of [false, true]) add("ferramenta", `nau de ${s} ${s === 1 ? "vela" : "velas"}${o ? " com remos" : ""}`, "onda", ["coast", "river"], () => ship(s, o, false));
for (const s of [1, 2, 3]) add("ferramenta", `nau de ${s} ${s === 1 ? "vela" : "velas"} sobre as ondas`, "onda", ["coast"], () => ship(s, false, true));

// ───────────────────────────── weapons ─────────────────────────────

const WEAPONS: [string, FlagGlyph, () => Shape][] = [
  ["espada", "lanca", () => tf(U(PL(-0.9, -9.4, 0.9, -9.4, 0.9, 4, 0, 5.6, -0.9, 4), R(-1.6, -9.4, 3.2, 0.8), E(0, -11.4, 1.2), thick(bez([-3.4, -8, 0, -9.4, 3.4, -8]), 0.9)), { r: 215, s: 0.9 })],
  ["sabre", "lanca", () => U(thick(bez([-6, 7, 0, 2, 5, -2, 7.4, -8.6], 18), 1.6, 0.6), thick(bez([-7.4, 5, -6.4, 7.6, -4.4, 8.4]), 0.8), CAP(-7.6, 9, -6, 7, 0.7))],
  ["duas espadas em aspa", "lanca", () => U(tf(U(R(-0.7, -8, 1.4, 12), R(-2, 4, 4, 0.9), R(-0.5, 4.9, 1, 3), PL(-0.7, -8, 0, -9.6, 0.7, -8)), { r: 35 }), tf(U(R(-0.7, -8, 1.4, 12), R(-2, 4, 4, 0.9), R(-0.5, 4.9, 1, 3), PL(-0.7, -8, 0, -9.6, 0.7, -8)), { r: -35 }))],
  ["lança", "lanca", () => tf(U(R(-0.5, -4, 1, 13), PL(-1.6, -4, 0, -10, 1.6, -4), E(0, -3.6, 1.1, 0.6)), { r: 30 })],
  ["lança com flâmula", "lanca", () => tf(U(R(-0.5, -4, 1, 13), PL(-1.4, -4, 0, -9.6, 1.4, -4), PL(0.5, -3, 6, -1.4, 3.6, 0, 6, 1.6, 0.5, 2)), { r: 15 })],
  ["machado de guerra", "machado", () => tf(U(R(-0.6, -8, 1.2, 17), PL(0.6, -7.4, 5.4, -9, 6.6, -4, 5.4, 0.6, 0.6, -1.4)), { r: 15 })],
  ["machado duplo", "machado", () => U(R(-0.6, -9, 1.2, 18), PL(0.6, -6.6, 6, -9, 4.6, -3.4, 6, 2, 0.6, -0.4), PL(-0.6, -6.6, -6, -9, -4.6, -3.4, -6, 2, -0.6, -0.4))],
  ["machado barbado", "machado", () => tf(U(R(-0.6, -8, 1.2, 17), PL(0.6, -7.4, 4, -7.6, 6.6, -6, 6.4, -1, 3, 2.4, 2.4, -2, 0.6, -2.4)), { r: 15 })],
  ["arco e flecha", "arco", () => U(thick(bez([-2, -9, 6.4, -4, 6.4, 4, -2, 9]), 1.2, 1.2), L([-2, -9, -2, 9], 0.3), R(-8, -0.4, 14, 0.8), PL(6, -1.6, 9, 0, 6, 1.6), PL(-8, -0.4, -9.6, -2, -7, -0.4), PL(-8, 0.4, -9.6, 2, -7, 0.4))],
  ["arco retesado", "arco", () => U(thick(bez([0, -9, 8, -3, 8, 3, 0, 9]), 1.4, 1.4), L([0, -9, -4, 0, 0, 9], 0.3))],
  ["flecha", "lanca", () => tf(U(R(-8, -0.4, 14, 0.8), PL(6, -1.6, 9, 0, 6, 1.6), PL(-8, -0.4, -9.6, -2, -7, -0.4), PL(-8, 0.4, -9.6, 2, -7, 0.4)), { r: -35 })],
  ["feixe de três flechas", "lanca", () => U(...[-25, 0, 25].map((r) => tf(U(R(-0.4, -6, 0.8, 15), PL(-1.4, -6, 0, -9.4, 1.4, -6), PL(-0.4, 9, -2, 10.6, -0.4, 7.4), PL(0.4, 9, 2, 10.6, 0.4, 7.4)), { r, s: 0.9 })), R(-2.4, 2, 4.8, 1.2))],
  ["escudo redondo", "anel", () => U(ring(0, 0, 7.4, 8.8, 32), E(0, 0, 6.2), hole(ring(0, 0, 2.4, 3.2)), E(0, 0, 1.8))],
  ["escudo de bossas", "anel", () => U(E(0, 0, 8.6, 8.6, 0, 32), ...[...Array(8)].map((_, i) => hole(E(Math.cos((i * Math.PI) / 4) * 6, Math.sin((i * Math.PI) / 4) * 6, 0.9))), hole(ring(0, 0, 2, 2.8)))],
  ["elmo", "torre", () => U(PL(-6, 6, -6, -2, -3.4, -7, 3.4, -7, 6, -2, 6, 6), hole(R(-4, -1.6, 8, 1.2)), hole(R(-0.5, -0.4, 1, 5)), R(-7, 6, 14, 1.6))],
  ["elmo de crista", "torre", () => U(PL(-6, 7, -6, -1, -3.4, -5.4, 3.4, -5.4, 6, -1, 6, 7), hole(R(-4, 0, 8, 1.2)), thick(bez([-3, -5.4, 0, -11, 6, -8, 8, -3]), 1.6, 0.6))],
  ["elmo de chifres", "touro", () => U(E(0, 0, 6, 5.4), R(-6, 0, 12, 4), thick(bez([-5, -2, -9, -3, -8.4, -8]), 1.6, 0.4), thick(bez([5, -2, 9, -3, 8.4, -8]), 1.6, 0.4), hole(R(-0.6, 0, 1.2, 4)))],
  ["maça", "machado", () => tf(U(R(-0.6, -2, 1.2, 11), E(0, -5, 3), ...[...Array(8)].map((_, i) => tf(PL(-0.8, -2.6, 0, -4.4, 0.8, -2.6), { r: i * 45, y: -5 }))), { r: 20 })],
  ["punhal", "lanca", () => tf(U(PL(-1.2, -9, 1.2, -9, 0, 3.6), R(-3, 3.6, 6, 1), R(-0.6, 4.6, 1.2, 3.4), E(0, 8.6, 1)), { r: 215 })],
  ["alabarda", "machado", () => tf(U(R(-0.5, -6, 1, 15.4), PL(-1.4, -6, 0, -10, 1.4, -6), PL(0.5, -6, 5.6, -7.4, 5.6, -2, 0.5, -3), PL(-0.5, -5.6, -3.6, -4.6, -0.5, -3.6)), { r: 12 })],
  ["funda", "anel", () => U(L(bez([-8, -6, -4, 4, 4, 4, 8, -6]), 0.4), E(0, 3.4, 2.4, 1.6), E(0, 1, 1.4))],
  ["estandarte", "lanca", () => U(R(-6, -9, 1, 18), PL(-5, -8, 7, -8, 5, -4.4, 7, -1, -5, -1), E(-5.5, -9.4, 1))],
];
for (const [n, g, f] of WEAPONS) add("arma", n, g, ["steppe", "mountain", "plain"], f);

// ───────────────────────────── buildings ─────────────────────────────

function tower(merlons: number, door: boolean, roof: number, windows: number): Shape {
  const parts: Shape[] = [R(-4, -5, 8, 14)];
  if (roof === 0) for (let i = 0; i < merlons; i++) parts.push(R(-4.6 + (9.2 * i) / merlons + 0.25, -7.6, 9.2 / merlons - 0.9, 2.8));
  if (roof === 0) parts.push(R(-4.6, -5.6, 9.2, 1.4));
  if (roof === 1) parts.push(PL(-5, -5, 0, -11, 5, -5));
  if (roof === 2) parts.push(E(0, -5.4, 4.4, 3.8), R(-0.3, -10.6, 0.6, 2), E(0, -10.6, 0.6));
  if (door) parts.push(hole(U(R(-1.6, 5, 3.2, 4), E(0, 5, 1.6, 1.6))));
  for (let i = 0; i < windows; i++) parts.push(hole(R(-0.6 + (windows > 1 ? (i - 0.5) * 3.2 : 0), -2 + (windows > 2 && i === 2 ? 3 : 0), 1.2, 2.2)));
  return U(...parts);
}
const ROOF = ["ameada", "de agulha", "de cúpula"];
for (const m of [3, 4, 5])
  for (let r = 0; r < 3; r++)
    for (const d of [false, true]) {
      if (r > 0 && m > 3) continue;
      add("edificio", `torre ${ROOF[r]}${r === 0 ? ` de ${m} ameias` : ""}${d ? " com porta" : ""}`, "torre", ["mountain", "plain"], () => tower(m, d, r, d ? 1 : 2));
    }
for (const n of [2, 3])
  for (const g of [false, true])
    add("edificio", `castelo de ${n} torres${g ? " com portão" : ""}`, "torre", ["mountain", "plain"], () => {
      const parts: Shape[] = [];
      const xs = n === 2 ? [-5.6, 5.6] : [-6.4, 0, 6.4];
      xs.forEach((x, i) => parts.push(tf(tower(3, false, 0, 1), { x, s: n === 3 && i === 1 ? 0.62 : 0.55, y: n === 3 && i === 1 ? -2 : 1.6 })));
      parts.push(R(-6, -0.4, 12, 7.2));
      for (let i = 0; i < 5; i++) parts.push(R(-5.6 + i * 2.5, -1.8, 1.4, 1.6));
      if (g) parts.push(hole(U(R(-1.8, 3, 3.6, 3.8), E(0, 3, 1.8))));
      return U(...parts);
    });
for (const n of [1, 3])
  add("edificio", n === 1 ? "portal" : "portal de três arcos", "portal", ["plain"], () => {
    const parts: Shape[] = [R(-8, -7, 16, 15), R(-9, -8.6, 18, 1.8)];
    const w = n === 1 ? 6 : 3.4;
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? 0 : (i - 1) * 5;
      parts.push(hole(U(R(x - w / 2, -1 + (n === 1 ? -2 : 1), w, 10 - (n === 1 ? -2 : 1)), E(x, -1 + (n === 1 ? -2 : 1), w / 2, w / 2))));
    }
    return U(...parts);
  });
for (const n of [1, 2, 3, 4])
  add("edificio", `ponte de ${n} ${n === 1 ? "arco" : "arcos"}`, "portal", ["river"], () => {
    const parts: Shape[] = [R(-9.4, -2, 18.8, 6), R(-9.4, -3.4, 18.8, 1)];
    for (let i = 0; i < n; i++) {
      const w = 18 / n;
      const x = -9 + w * (i + 0.5);
      parts.push(hole(U(E(x, 4, w * 0.38, 4), R(x - w * 0.38, 4, w * 0.76, 1))));
    }
    parts.push(thick(bez([-9.4, 6, -4.6, 4.6, 0, 7.4, 4.6, 4.6, 9.4, 6], 18), 1));
    return U(...parts);
  });
add("edificio", "farol", "torre", ["coast"], () => U(PL(-3.4, 8, -2, -4, 2, -4, 3.4, 8), R(-3, -7, 6, 3), PL(-3.4, -7, 0, -10, 3.4, -7), hole(R(-1.4, -6.4, 2.8, 1.8)), ...[-1, 1].map((s) => PL(s * 4, -6.4, s * 9.6, -9, s * 9.6, -3.6)), R(-5, 8, 10, 1.4)));
add("edificio", "farol sobre rochedo", "torre", ["coast"], () => U(PL(-2.6, 4, -1.6, -5, 1.6, -5, 2.6, 4), R(-2.4, -8, 4.8, 3), PL(-2.8, -8, 0, -10.4, 2.8, -8), PL(-8, 9, -6, 4, -2, 3, 3, 3.6, 7, 5, 8, 9)));
for (const n of [3, 4, 5, 6])
  add("edificio", `templo de ${n} colunas`, "portal", ["plain", "lume"], () => U(PL(-9, -4, 0, -9.6, 9, -4), R(-9, -4, 18, 1.6), R(-9.4, 7, 18.8, 1.4), R(-8.4, 6, 16.8, 1), ...[...Array(n)].map((_, i) => R(-7.4 + (14.8 * i) / (n - 1) - 0.7, -2.4, 1.4, 8.4))));
for (const n of [3, 4, 5])
  add("edificio", `zigurate de ${n} degraus`, "picos", ["desert", "river"], () => U(...[...Array(n)].map((_, i) => R(-9 + i * (8 / n), 8 - (i + 1) * (16 / n), 18 - i * (16 / n), 16 / n + 0.05)), hole(R(-0.8, 8 - 16 / n, 1.6, 16 / n))));
add("edificio", "pirâmide", "picos", ["desert"], () => U(PL(-9.6, 7, 0, -8, 9.6, 7), hole(L([0, -8, 2.4, 7], 0.5))));
add("edificio", "casa", "portal", ["plain"], () => U(PL(-8, -1, 0, -8.4, 8, -1), R(-6, -1, 12, 9), hole(R(-1.4, 3, 2.8, 5)), hole(R(-4.4, 1, 2, 2)), hole(R(2.4, 1, 2, 2)), R(3.4, -7, 1.8, 3.6)));
add("edificio", "aldeia de três casas", "portal", ["plain", "river"], () => U(...[-5.6, 0, 5.6].map((x, i) => tf(U(PL(-5, -1, 0, -6, 5, -1), R(-4, -1, 8, 6.4), hole(R(-1, 2, 2, 3.4))), { x, s: i === 1 ? 0.72 : 0.58, y: i === 1 ? -1 : 1.4 }))));
add("edificio", "muralha ameada", "torre", ["mountain", "plain"], () => U(R(-9.6, -2, 19.2, 9), ...[...Array(6)].map((_, i) => R(-9.6 + i * 3.4, -4.4, 2, 2.6)), hole(U(R(-1.8, 2, 3.6, 5), E(0, 2, 1.8)))));
add("edificio", "muralha com duas torres", "torre", ["mountain"], () => U(R(-6, 0, 12, 7), ...[-1, 1].map((s) => tf(tower(3, false, 0, 1), { x: s * 6.6, s: 0.6 })), hole(U(R(-1.6, 3, 3.2, 4), E(0, 3, 1.6)))));
add("edificio", "tenda", "portal", ["steppe", "desert"], () => U(PL(-9, 7, 0, -8, 9, 7), hole(PL(-2, 7, 0, 0, 2, 7)), L([0, -8, 0, -10], 0.6), PL(0, -10, 3, -9.2, 0, -8.4)));
add("edificio", "iurta", "portal", ["steppe", "cold"], () => U(E(0, 0, 8.4, 6, 0, 28), R(-8.4, 0, 16.8, 7), hole(R(-1.6, 2.4, 3.2, 4.6)), E(0, -6.4, 1.4, 1)));
add("edificio", "moinho de água", "roda", ["river"], () => U(R(-8, -4, 9, 12), PL(-9, -4, -3.5, -9, 2, -4), tf(wheel(6, false), { x: 4.6, y: 3, s: 0.6 })), { wheel: true });
add("edificio", "poço", "nascente", ["desert", "plain"], () => U(R(-6, 1, 12, 7), R(-6, -8, 1.2, 9), R(4.8, -8, 1.2, 9), PL(-7.4, -7.4, 0, -10.4, 7.4, -7.4), L([0, -7.4, 0, -2], 0.3), R(-1.4, -2.6, 2.8, 2.4)));
add("edificio", "fonte", "nascente", ["lume", "plain"], () => U(R(-8, 4, 16, 4), R(-1, -3, 2, 7), E(0, -3, 4, 1.2), ...[-1, 1].map((s) => thick(bez([0, -5, s * 4, -9, s * 6, -4, s * 6.4, 3]), 0.7, 0.3)), E(0, -6, 0.9, 1.6)));

// ───────────────────────────── geometric ─────────────────────────────

for (const n of [3, 5, 7, 8, 9]) {
  const nm = ["", "", "", "triângulo", "", "pentágono", "", "heptágono", "octógono", "eneágono"][n];
  add("geometrico", nm, "anel", ["plain"], () => shape([{ p: ngon(n, 9, -90) }]), { simple: true });
  add("geometrico", `${nm} vazado`, "anel", ["plain"], () => U(shape([{ p: ngon(n, 9, -90) }]), shape([{ p: ngon(n, 5.4, -90), hole: true }])));
  add("geometrico", `${nm} duplo`, "anel", ["plain"], () => U(shape([{ p: ngon(n, 9.4, -90) }]), shape([{ p: ngon(n, 7.4, -90), hole: true }]), shape([{ p: ngon(n, 5.6, -90) }])));
}
add("geometrico", "besante", "sol", ["plain"], () => E(0, 0, 8, 8, 0, 32), { simple: true });
add("geometrico", "anel", "anel", ["plain", "lume"], () => ring(0, 0, 5.6, 8.6, 32));
add("geometrico", "anel duplo", "anel", ["plain"], () => U(ring(0, 0, 7.2, 9, 32), ring(0, 0, 3.6, 5.4, 28)));
add("geometrico", "anéis concêntricos com ponto", "olho", ["lume"], () => U(ring(0, 0, 7.2, 9, 32), ring(0, 0, 3.6, 5.4, 28), E(0, 0, 1.6)));
add("geometrico", "losango", "anel", ["plain"], () => PL(0, -9.6, 6, 0, 0, 9.6, -6, 0), { simple: true });
add("geometrico", "losango vazado", "anel", ["plain"], () => U(PL(0, -9.6, 6, 0, 0, 9.6, -6, 0), hole(PL(0, -5.4, 3.4, 0, 0, 5.4, -3.4, 0))));
add("geometrico", "losango furado", "anel", ["plain"], () => U(PL(0, -9.6, 6, 0, 0, 9.6, -6, 0), E(0, 0, 2.2, 2.2, 0, 16, true)));
add("geometrico", "três losangos em faixa", "anel", ["plain"], () => U(...[-6, 0, 6].map((x) => PL(x, -5, x + 2.8, 0, x, 5, x - 2.8, 0))));
add("geometrico", "três besantes", "sol", ["plain"], () => U(E(-4, -3.4, 3.2), E(4, -3.4, 3.2), E(0, 4, 3.2)));
add("geometrico", "cinco besantes em sautor", "sol", ["plain"], () => U(E(-5, -5, 2.4), E(5, -5, 2.4), E(0, 0, 2.4), E(-5, 5, 2.4), E(5, 5, 2.4)));
add("geometrico", "bilhete", "torre", ["plain"], () => R(-4, -8, 8, 16), { simple: true });
add("geometrico", "três bilhetes", "torre", ["plain"], () => U(R(-8, -6, 4, 12), R(-2, -6, 4, 12), R(4, -6, 4, 12)));
for (const n of [1, 2, 3]) add("geometrico", n === 1 ? "asna" : `${n} asnas`, "picos", ["plain"], () => U(...[...Array(n)].map((_, i) => thick([-9, 4 + i * 4 - n * 2 + 2, 0, -4 + i * 4 - n * 2 + 2, 9, 4 + i * 4 - n * 2 + 2], 2.2))));
for (const turns of [2, 3])
  add("geometrico", `espiral de ${turns} voltas`, "onda", ["lume", "coast"], () => {
    const p: number[] = [];
    const N = 60 * turns;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const a = t * turns * Math.PI * 2;
      const r = 0.8 + t * 8;
      p.push(Math.cos(a) * r, Math.sin(a) * r);
    }
    return thick(p, 0.6, 2);
  });
add("geometrico", "coração", "gota", ["plain"], () => U(E(-3.4, -2.4, 4.2, 4.2), E(3.4, -2.4, 4.2, 4.2), PL(-7.4, -0.6, 0, 8.4, 7.4, -0.6, 0, -2)));
add("geometrico", "olho", "olho", ["lume", "desert"], () => U(PL(-9.6, 0, -5, -4.4, 0, -5.4, 5, -4.4, 9.6, 0, 5, 4.4, 0, 5.4, -5, 4.4), ring(0, 0, 0.0001, 0.0001), hole(E(0, 0, 3.6, 3.6)), E(0, 0, 2)));
add("geometrico", "olho radiante", "olho", ["lume"], () => U(PL(-7, 0, -3.6, -3.2, 0, -4, 3.6, -3.2, 7, 0, 3.6, 3.2, 0, 4, -3.6, 3.2), hole(E(0, 0, 2.6)), E(0, 0, 1.4), ...[...Array(7)].map((_, i) => tf(PL(-0.5, -5, 0, -9, 0.5, -5), { r: -90 + i * 30 }))));
add("geometrico", "gota", "gota", ["river", "lume"], () => U(E(0, 2.4, 5.4, 5.6), PL(-4.6, 0, 0, -9.6, 4.6, 0)), { simple: true });
add("geometrico", "três gotas", "gota", ["river", "lume"], () => U(...[[-4.6, 2], [4.6, 2], [0, -4]].map(([x, y]) => tf(U(E(0, 2.4, 5.4, 5.6), PL(-4.6, 0, 0, -9.6, 4.6, 0)), { x, y, s: 0.45 }))));
add("geometrico", "chama", "chama", ["lume", "desert"], () => U(PL(-5, 4, -6, -1, -3.4, -2.6, -3.6, -6, -0.6, -4, 0, -10, 1.6, -4.6, 4.4, -6.6, 3.8, -2, 6, -0.4, 5, 4), E(0, 4, 5, 4.4)));
add("geometrico", "três chamas", "chama", ["lume"], () => U(...[-5, 0, 5].map((x, i) => tf(U(PL(-3, 2, 0, -9, 3, 2), E(0, 2.4, 3, 3)), { x, s: i === 1 ? 0.95 : 0.7, y: i === 1 ? -0.6 : 1.6 }))));
add("geometrico", "chama sobre altar", "chama", ["lume"], () => U(tf(U(PL(-5, 4, -6, -1, -3.4, -2.6, -3.6, -6, -0.6, -4, 0, -10, 1.6, -4.6, 4.4, -6.6, 3.8, -2, 6, -0.4, 5, 4), E(0, 4, 5, 4.4)), { s: 0.7, y: -2 }), R(-7, 4, 14, 2), R(-5, 6, 10, 3)));
add("geometrico", "nascente", "nascente", ["lume", "river"], () => U(E(0, 6, 8, 2.4), thick([0, 6, 0, -3], 1.6, 1), ...[-1, 1].map((s) => thick(bez([0, -3, s * 3, -8, s * 6, -6, s * 6.4, 0]), 1, 0.4)), E(0, -4.4, 1.4)));
add("geometrico", "nascente radiante", "nascente", ["lume"], () => U(E(0, 6, 7, 2), thick([0, 6, 0, -1], 1.4, 0.9), ...[...Array(5)].map((_, i) => tf(PL(-0.6, -2, 0, -9.4, 0.6, -2), { r: -50 + i * 25, y: 3 }))));
add("geometrico", "veio de lume", "veio", ["lume", "mountain"], () => thick([-7, 8, -2, 3, -4, 0, 2, -3, 0, -6, 6, -9], 1.6, 0.6));
add("geometrico", "veio ramificado", "veio", ["lume"], () => U(thick([-6, 9, -2, 3, -3, -1, 1, -5, 0, -9], 1.4, 0.6), thick([-2.4, 1, 3, 0, 5, -3], 0.9, 0.4)));
add("geometrico", "cristal", "veio", ["lume", "mountain"], () => U(PL(0, -9.6, 3.4, -4, 2.4, 6, 0, 9, -2.4, 6, -3.4, -4), PL(4, -2, 6.6, 1, 5.4, 7, 3.2, 7.4), PL(-4, -2, -6.6, 1, -5.4, 7, -3.2, 7.4)));
add("geometrico", "pirâmide de besantes", "sol", ["plain"], () => U(...[[0, -5], [-3, 0], [3, 0], [-6, 5], [0, 5], [6, 5]].map(([x, y]) => E(x, y, 2.3))));
add("geometrico", "crescente de besantes", "anel", ["plain"], () => U(...[...Array(7)].map((_, i) => {
  const a = (200 + i * 23) * D2R;
  return E(Math.cos(a) * -7, Math.sin(a) * -7 - 1, 1.6);
})));
add("geometrico", "quadrados concêntricos", "torre", ["plain"], () => U(R(-8, -8, 16, 16), R(-6, -6, 12, 12, true), R(-4, -4, 8, 8), R(-2, -2, 4, 4, true)));
add("geometrico", "triângulos em ziguezague", "picos", ["plain", "mountain"], () => U(...[-6, -2, 2, 6].map((x, i) => PL(x - 2, i % 2 ? -4 : 4, x, i % 2 ? 4 : -4, x + 2, i % 2 ? -4 : 4))));
add("geometrico", "ampulheta de triângulos", "picos", ["desert"], () => U(PL(-7, -8, 7, -8, 0, 0), PL(-7, 8, 7, 8, 0, 0)));
add("geometrico", "meia-lua de pontas", "picos", ["steppe"], () => U(...[...Array(7)].map((_, i) => tf(PL(-1.4, 0, 0, -4.4, 1.4, 0), { r: -75 + i * 25, y: 6, x: 0 })), tf(thick(bez([-7, 6, 0, -2, 7, 6]), 1.4), {})));

// ───────────────────────────── knots ─────────────────────────────

function lissajous(a: number, b: number, ph: number): Shape {
  const p: number[] = [];
  const N = 220;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * Math.PI * 2;
    p.push(Math.sin(a * t + ph) * 8, Math.sin(b * t) * 8);
  }
  return L(p, 1.3, true);
}
for (const [a, b] of [
  [1, 2],
  [2, 3],
  [3, 4],
  [1, 3],
  [3, 5],
  [2, 5],
  [4, 5],
  [1, 4],
  [3, 2],
  [5, 4],
] as const)
  for (const ph of a === 1 ? [Math.PI / 2] : [Math.PI / 2, Math.PI / 4]) add("no", `nó entrelaçado ${a}:${b}${ph === Math.PI / 4 ? " torcido" : ""}`, "anel", ["forest", "lume", "cold"], () => lissajous(a, b, ph));
function rose(k: number, d: number): Shape {
  const p: number[] = [];
  const N = 360;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * Math.PI * 2 * d;
    const r = Math.cos((k / d) * t) * 8.6;
    p.push(Math.cos(t) * r, Math.sin(t) * r);
  }
  return L(p, 1.1, true);
}
for (const [k, d, n] of [
  [3, 1, "trevo"],
  [5, 1, "rosácea de cinco laços"],
  [7, 1, "rosácea de sete laços"],
  [5, 2, "estrela de laços"],
  [7, 2, "roseta de sete"],
  [7, 3, "roseta tecida"],
  [9, 2, "roseta de nove"],
  [5, 3, "laçada dupla"],
] as const)
  add("no", n, "flor", ["forest", "lume"], () => rose(k, d));
add("no", "dois anéis enlaçados", "anel", ["plain"], () => U(L(ngonLine(-3.2, 0, 5.4), 1.4, true), L(ngonLine(3.2, 0, 5.4), 1.4, true)));
add("no", "três anéis em fila", "anel", ["plain"], () => U(...[-5.6, 0, 5.6].map((x) => L(ngonLine(x, 0, 3.6), 1.1, true))));
add("no", "três anéis em triângulo", "anel", ["plain", "lume"], () => U(...[[0, -3.2], [-3.4, 2.4], [3.4, 2.4]].map(([x, y]) => L(ngonLine(x, y, 4.4), 1.1, true))));
add("no", "cordão em anel", "anel", ["forest"], () => U(...[...Array(16)].map((_, i) => tf(E(0, -7.4, 1, 1.9, 35), { r: i * 22.5 }))));
add("no", "nó de laço", "anel", ["plain", "coast"], () => U(L(bez([-8, 6, -2, -10, 8, 2, 0, 4], 24), 1.2), L(bez([8, 6, 2, -10, -8, 2, 0, 4], 24), 1.2), L([0, 4, -2, 9], 1.2), L([0, 4, 2, 9], 1.2)));
add("no", "trança", "anel", ["forest", "steppe"], () => U(...[0, 1, 2].map((k) => {
  const p: number[] = [];
  for (let i = 0; i <= 60; i++) {
    const t = i / 60;
    p.push(Math.sin(t * Math.PI * 4 + (k * Math.PI * 2) / 3) * 3.4, -9 + t * 18);
  }
  return L(p, 1.1);
})));
add("no", "nó de marinheiro", "onda", ["coast"], () => U(L(ngonLine(0, -3, 4.4), 1.2, true), L(bez([-4.4, -3, -8, 6, 0, 9, 4.4, -3], 24), 1.2)));
function ngonLine(cx: number, cy: number, r: number): number[] {
  const p: number[] = [];
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    p.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  return p;
}

// ───────────────────────────── waves ─────────────────────────────

function waves(n: number, style: number): Shape {
  const parts: Shape[] = [];
  const gap = 15 / Math.max(1, n);
  for (let k = 0; k < n; k++) {
    const y = -((n - 1) * gap) / 2 + k * gap;
    const p: number[] = [];
    for (let i = 0; i <= 48; i++) {
      const x = -9.4 + (i / 48) * 18.8;
      const ph = (i / 48) * Math.PI * 4;
      const v = style === 0 ? Math.sin(ph) * 1.6 : style === 1 ? (Math.abs(((ph / Math.PI) % 2) - 1) * 2 - 1) * 1.6 : Math.sin(ph) * 1.6 + Math.sin(ph * 2) * 0.5;
      p.push(x, y + v);
    }
    parts.push(thick(p, Math.min(2.4, gap * 0.5)));
  }
  return U(...parts);
}
const WAVE_STYLE = ["ondeadas", "dentadas", "encrespadas"];
for (let n = 1; n <= 4; n++) for (let s = 0; s < 3; s++) add("onda", n === 1 ? `onda ${WAVE_STYLE[s].replace(/s$/, "")}` : `${n} faixas ${WAVE_STYLE[s]}`, n === 1 ? "onda" : "ondas", ["coast", "river"], () => waves(n, s));
add("onda", "vaga de crista", "onda", ["coast"], () => U(thick(bez([-9, 7, -6, -6, 6, -9, 4, -1], 20), 2.6, 1.2), thick(bez([4, -1, 1, 1, 0, -3, 2, -4]), 1.2, 0.5), R(-9.4, 6, 18.8, 2.6)));
add("onda", "três vagas de crista", "ondas", ["coast"], () => U(...[-6, 0, 6].map((x) => tf(U(thick(bez([-6, 6, -4, -4, 4, -6, 3, 0], 16), 2.2, 1), R(-6, 5.4, 12, 1.8)), { x, s: 0.5 }))));
add("onda", "redemoinho", "onda", ["coast", "river"], () => U(ring(0, 0, 6.8, 8.6, 32), ring(0.9, 0.5, 3.4, 5, 28), E(1.6, 0.9, 1.6)));
add("onda", "remoinho espiral", "onda", ["coast", "river"], () => {
  const p: number[] = [];
  for (let i = 0; i <= 160; i++) {
    const t = i / 160;
    const a = t * Math.PI * 5;
    p.push(Math.cos(a) * (1 + t * 8), Math.sin(a) * (1 + t * 8) * 0.7);
  }
  return thick(p, 0.6, 1.8);
});
add("onda", "cascata", "ondas", ["river", "mountain"], () => U(R(-8, -9, 16, 3), ...[-5, -2, 1, 4].map((x) => thick([x + 1, -6, x + 1.2, 4], 1.4, 0.8)), thick(bez([-9, 7, -4, 4, 4, 9, 9, 6]), 1.6)));
add("onda", "chuva", "gota", ["coast", "forest"], () => U(E(-2, -5, 4.4, 3), E(3, -6, 4, 3.4), E(0, -3.6, 7, 2), ...[-4, -1, 2, 5].map((x, i) => tf(U(E(0, 1.2, 1, 1.1), PL(-0.9, 0.8, 0, -1.2, 0.9, 0.8)), { x, y: 2 + (i % 2) * 3.4 }))));
add("onda", "rio entre margens", "ondas", ["river"], () => U(PL(-9.6, -9, -3, -9, -5, 0, -2, 9, -9.6, 9), PL(9.6, -9, 3, -9, 1, 0, 4, 9, 9.6, 9), thick(bez([-1, -8, 1, -4, -3, 3, 0, 8]), 0.6)));

// ───────────────────────────── mountains ─────────────────────────────

function mountains(n: number, style: number): Shape {
  const parts: Shape[] = [];
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? 0 : -6 + (12 * i) / (n - 1);
    const h = n === 1 ? 15 : i === Math.floor(n / 2) ? 14 : 10 - (i % 2) * 2;
    const w = n === 1 ? 9.6 : 18 / n + 2.6;
    if (style === 1) {
      const pts: number[] = [x - w, 8];
      for (let k = 0; k <= 10; k++) {
        const a = Math.PI + (k / 10) * Math.PI;
        pts.push(x + Math.cos(a) * w * 0.8, 8 - h * 0.15 + Math.sin(a) * h * 0.85);
      }
      pts.push(x + w, 8);
      parts.push(shape([{ p: pts }]));
    } else parts.push(PL(x - w, 8, x, 8 - h, x + w, 8));
    if (style === 2) parts.push(hole(PL(x - w * 0.3, 8 - h * 0.7, x - w * 0.12, 8 - h * 0.58, x, 8 - h * 0.72, x + w * 0.14, 8 - h * 0.56, x + w * 0.3, 8 - h * 0.7, x, 8 - h * 0.95)));
  }
  return U(...parts);
}
const MT_STYLE = ["agudos", "redondos", "nevados"];
for (let n = 1; n <= 5; n++) for (let s = 0; s < 3; s++) add("montanha", n === 1 ? `montanha ${MT_STYLE[s].replace(/os$/, "a")}` : `${n} picos ${MT_STYLE[s]}`, n === 1 ? "montanha" : "picos", ["mountain", "cold"], () => mountains(n, s));
add("montanha", "vulcão", "montanha", ["mountain", "lume"], () => U(PL(-9.6, 8, -2.2, -3, 2.2, -3, 9.6, 8), E(-1, -6, 2, 1.6), E(1.6, -8, 2.4, 1.8), E(-0.6, -10, 1.6, 1.2)));
add("montanha", "vulcão em chamas", "chama", ["mountain", "lume"], () => U(PL(-9.6, 8, -2.2, -2, 2.2, -2, 9.6, 8), PL(-2, -2, -2.6, -6, -0.6, -4.6, 0, -9.4, 0.8, -4.6, 2.8, -6.4, 2, -2)));
add("montanha", "montanha com caverna", "montanha", ["mountain"], () => U(PL(-9.6, 8, 0, -8, 9.6, 8), hole(U(R(-2, 4, 4, 4), E(0, 4, 2)))));
add("montanha", "rochedo", "montanha", ["coast", "mountain"], () => PL(-9, 8, -7, 1, -4, -2, -3, -6, 1, -8, 4, -4, 7, -3, 9, 8));
add("montanha", "monte com degraus", "picos", ["mountain", "desert"], () => U(...[...Array(4)].map((_, i) => R(-9 + i * 2.2, 6 - i * 4, 18 - i * 4.4, 4.2))));
add("montanha", "duna", "montanha", ["desert"], () => U(...[[-3, 4, 7], [4, 6, 6]].map(([x, y, w]) => {
  const p: number[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = Math.PI + (i / 16) * Math.PI;
    p.push(x + Math.cos(a) * w, y + Math.sin(a) * w * 0.6);
  }
  return shape([{ p }]);
}), R(-9.6, 5.8, 19.2, 2.4)));

// ───────────────────────────── composed scenes ─────────────────────────────

function sunRising(): Shape {
  const parts: Shape[] = [];
  const p: number[] = [];
  for (let i = 0; i <= 14; i++) {
    const a = Math.PI + (i / 14) * Math.PI;
    p.push(Math.cos(a) * 3.6, Math.sin(a) * 3.6);
  }
  parts.push(shape([{ p }]));
  for (let i = 0; i < 7; i++) parts.push(tf(PL(-0.5, -4.4, 0, -7, 0.5, -4.4), { r: -67.5 + i * 22.5 }));
  return U(...parts);
}
for (let n = 1; n <= 3; n++)
  for (let s = 0; s < 2; s++) add("cena", `sol nascendo atrás de ${n === 1 ? "uma montanha" : `${n} picos`}${s ? " arredondados" : ""}`, "montanha", ["mountain", "desert"], () => U(tf(sunRising(), { y: -2, s: 1 }), tf(mountains(n, s), { y: 2, s: 0.95 })), { wheel: false });
for (let n = 1; n <= 3; n++) add("cena", `${n === 1 ? "montanha" : `${n} picos`} sobre as ondas`, "montanha", ["coast", "mountain"], () => U(tf(mountains(n, 0), { y: -2.4, s: 0.85 }), tf(waves(2, 0), { y: 6.4, sy: 0.32 })));
for (const [ti, tn] of [
  [0, "árvore"],
  [2, "pinheiro"],
  [4, "palmeira"],
] as const)
  add("cena", `${tn} sobre a montanha`, "arvore", ["mountain", "forest"], () => U(tf(mountains(1, 1), { y: 3.6, s: 0.6 }), tf(U(thick([0, 6, 0, -2], 1.4, 0.8), CROWNS_T[ti][1](1)), { y: -2.4, s: 0.6 })));
for (const bi of [0, 4, 5, 10]) add("cena", `${BIRDS[bi].name} sobre as ondas`, BIRDS[bi].legacy, ["coast", "river"], () => U(tf(bird(BIRDS[bi], "voando"), { y: -2.6, s: 0.7 }), tf(waves(2, 0), { y: 6.6, sy: 0.3 })));
for (const bi of [0, 1, 2, 7]) add("cena", `${BIRDS[bi].name} e o sol`, BIRDS[bi].legacy, ["desert", "plain"], () => U(tf(sun(12, 0, false), { s: 0.4, x: 6, y: -6 }), tf(bird(BIRDS[bi], "aberta"), { s: 0.78, x: -1, y: 1.4 })));
for (const [bi, n] of [
  [0, "torre"],
  [3, "torre"],
] as const) add("cena", `${BIRDS[bi].name} sobre a ${n}`, "torre", ["mountain"], () => U(tf(tower(3, true, 0, 0), { y: 3, s: 0.68 }), tf(bird(BIRDS[bi], "aberta"), { y: -6, s: 0.38 })));
add("cena", "torre sobre as ondas", "torre", ["coast"], () => U(tf(tower(4, true, 0, 1), { y: -2, s: 0.74 }), tf(waves(2, 0), { y: 7, sy: 0.3 })));
add("cena", "castelo sobre o monte", "torre", ["mountain"], () => U(tf(mountains(1, 1), { y: 4.4, s: 0.5 }), tf(tower(3, true, 0, 1), { y: -3, s: 0.55 }), tf(tower(3, false, 0, 1), { y: -1.8, x: -4.4, s: 0.4 }), tf(tower(3, false, 0, 1), { y: -1.8, x: 4.4, s: 0.4 })));
add("cena", "ponte sobre o rio", "portal", ["river"], () => U(tf(waves(2, 0), { y: 6.6, sy: 0.3 }), tf(U(R(-9.4, -2, 18.8, 4), hole(E(0, 2, 5, 3))), { y: -2 })));
add("cena", "nau sob a estrela", "onda", ["coast"], () => U(tf(ship(1, false, true), { y: 2, s: 0.8 }), shape([{ p: starPts(7, 2.6, 1.1, -90, 6, -7) }])), { star: true });
add("cena", "espiga sob a lua", "espiga", ["plain"], () => U(ear(), tf(crescent(-90, true), { s: 0.4, y: 6.4 })), { crescent: true });
for (const bi of [0, 1, 3, 5]) add("cena", `${BEASTS[bi].name} sob a estrela`, BEASTS[bi].legacy, BEASTS[bi].env, () => U(tf(beast(BEASTS[bi], "passante"), { s: 0.78, y: 2.4 }), shape([{ p: starPts(7, 2.4, 1, -90, 6.4, -7.6) }])), { star: true });
for (const bi of [0, 2, 3, 5]) add("cena", `${BEASTS[bi].name} sobre o monte`, BEASTS[bi].legacy, BEASTS[bi].env, () => U(tf(beast(BEASTS[bi], "passante"), { s: 0.7, y: -2 }), PL(-9.6, 9, -5, 4.6, 5, 4.6, 9.6, 9)));
for (const bi of [1, 3, 4, 5]) add("cena", `${BEASTS[bi].name} diante da árvore`, BEASTS[bi].legacy, ["forest", "plain"], () => U(tf(U(thick([0, 6, 0, -2], 1.6, 0.9), CROWNS_T[0][1](1)), { s: 0.9, y: -1 }), tf(beast(BEASTS[bi], "passante"), { s: 0.62, y: 4 })));
for (const [a, b] of [
  [0, 0],
  [1, 1],
  [3, 3],
  [5, 5],
  [14, 14],
] as const)
  add("cena", `dois ${BEASTS[a].name}s afrontados`, BEASTS[a].legacy, BEASTS[a].env, () => U(tf(beast(BEASTS[a], "rompante"), { s: 0.55, x: -4.4 }), tf(beast(BEASTS[b], "rompante"), { s: 0.55, x: 4.4, mx: true })));
add("cena", "duas aves afrontadas", "falcao", ["plain"], () => U(tf(bird(BIRDS[7], "pousada"), { s: 0.55, x: -4.4 }), tf(bird(BIRDS[7], "pousada"), { s: 0.55, x: 4.4, mx: true })));
add("cena", "dois peixes em roda", "peixe", ["coast", "river"], () => U(tf(fish(FISH[0], 0, true), { s: 0.6, y: -3.4 }), tf(fish(FISH[0], 180, true), { s: 0.6, y: 3.4 })));
add("cena", "chave sob a coroa", "chave", ["plain"], () => U(tf(crown(1, 5), { y: -6.4, s: 0.6 }), tf(TOOLS[5][3](), { y: 2, s: 0.75 })));
add("cena", "espada sob a coroa", "lanca", ["plain"], () => U(tf(crown(0, 5), { y: -6.6, s: 0.6 }), tf(WEAPONS[0][2](), { y: 2.4, s: 0.8 })));
add("cena", "torre coroada", "torre", ["plain"], () => U(tf(crown(4, 3), { y: -7, s: 0.55 }), tf(tower(4, true, 0, 1), { y: 2, s: 0.75 })));
add("cena", "flor sobre a água", "lotus", ["river"], () => U(tf(flower(6, 1, false), { y: -2, s: 0.75 }), tf(waves(2, 0), { y: 6.4, sy: 0.3 })));
add("cena", "nascente entre montanhas", "nascente", ["lume", "mountain"], () => U(tf(mountains(2, 0), { y: 1, s: 0.9 }), tf(U(E(0, 0, 1.6, 1.6), thick([0, 2, 0, 8], 1)), { y: 0 }), thick(bez([-3, 8, 0, 6, 3, 8]), 0.8)));
add("cena", "lanterna na noite", "chama", ["lume", "cold"], () => U(tf(TOOLS[12][3](), { s: 0.8, x: 1.6 }), tf(crescent(180, true), { s: 0.34, x: -6, y: -6 })), { crescent: true });

// ───────────────────────────── public API ─────────────────────────────

export const SYMBOL_COUNT = CAT.length;

export function symbolInfo(id: number): SymbolInfo | null {
  const e = CAT[id];
  return e ?? null;
}

export function allSymbols(): readonly SymbolInfo[] {
  return CAT;
}

const GEO = new Map<number, SymbolGeo>();
/** SVG geometry of a symbol in the −10..10 box (memoised; centred and fitted to ~18 units). */
export function symbolGeo(id: number): SymbolGeo | null {
  const hit = GEO.get(id);
  if (hit) return hit;
  const e = CAT[id];
  if (!e) return null;
  const g = toGeo(fit(e.build(), 17.6));
  GEO.set(id, g);
  return g;
}

/** Symbols that fit an environment (precomputed lists for the generator). */
const BY_ENV = new Map<SymEnv, number[]>();
export function symbolsForEnv(env: SymEnv): readonly number[] {
  let l = BY_ENV.get(env);
  if (!l) {
    l = CAT.filter((e) => e.env.includes(env)).map((e) => e.id);
    BY_ENV.set(env, l);
  }
  return l;
}

export const SYMBOL_FAMILIES: readonly SymFamily[] = ["fera", "ave", "mar", "planta", "arvore", "astro", "ferramenta", "arma", "edificio", "coroa", "geometrico", "no", "onda", "montanha", "cena"];
const BY_FAM = new Map<SymFamily, number[]>();
export function symbolsOfFamily(f: SymFamily): readonly number[] {
  let l = BY_FAM.get(f);
  if (!l) {
    l = CAT.filter((e) => e.family === f).map((e) => e.id);
    BY_FAM.set(f, l);
  }
  return l;
}

/** Crown symbols usable above an escutcheon (ids). */
export function crownSymbols(): readonly number[] {
  return symbolsOfFamily("coroa");
}

export { crown as crownShape };
