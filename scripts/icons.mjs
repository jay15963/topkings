#!/usr/bin/env node
/**
 * TopKings app icons — "Astrolábio do Lume".
 *
 * A gold-leaf astrolabe on deep lapis lazuli: an engraved limb (degree ring) crowned by a small
 * three-pointed throne, a plate of fine gold-ink almucantars and stars, the eccentric ecliptic ring
 * of the rete, and at the centre the sun of Lume — eight faceted compass rays and eight flame rays
 * around a disc of liquid light. Light always comes from the north-west (GDD §9), so every facet,
 * bevel, specular highlight and drop shadow agrees with the map's hillshade.
 *
 * The SVG is generated per output size with a level of detail (full / small) so the 16–48 px
 * favicons stay legible instead of turning into mush.
 *
 * Usage: `npm run icons` (idempotent; writes public/icons/*). Icons are committed, CI does not run this.
 */
import sharp from "sharp";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "public", "icons");
const VIEW = 512;

// Manuscript palette (GDD §9) tuned for an icon: darker ink for contrast on gold.
const C = {
  ink: "#24160a",
  inkSoft: "#3b2a1a",
  goldWhite: "#fff7d6",
  goldHi: "#f8e29c",
  gold: "#d9ad4c",
  goldMid: "#c0902f",
  goldDeep: "#8a5f1c",
  goldShade: "#6e4712",
  lapisHi: "#2f56b0",
  lapis: "#1a3487",
  lapisDeep: "#0e1d52",
  lapisNight: "#070f30",
  vermilion: "#c2381f",
  malachite: "#2f7d5b",
};

// ---------------------------------------------------------------- helpers

const f = (n) => Number(n.toFixed(2));

/** Point at radius r and bearing deg (0 = up/north, clockwise), around (0,0). */
function polar(r, deg) {
  const a = (deg * Math.PI) / 180;
  return [f(r * Math.sin(a)), f(-r * Math.cos(a))];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a, b, t) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

const pts = (list) => list.map(([x, y]) => `${x} ${y}`).join(" L ");

/** Annulus as a single even-odd path (so filters see one shape). */
function annulus(rOuter, rInner, cx = 0, cy = 0) {
  const ring = (r) =>
    `M ${f(cx - r)} ${f(cy)} A ${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)} A ${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)} Z`;
  return `${ring(rOuter)} ${ring(rInner)}`;
}

// ---------------------------------------------------------------- motif pieces (motif units, limb radius 200)

/** Light direction toward the light source (NW), screen coordinates (y down). */
const LIGHT = [-Math.SQRT1_2, -Math.SQRT1_2];

/** Gold tone for a facet whose 2D normal is n (unit). */
function facetTone(n) {
  const b = n[0] * LIGHT[0] + n[1] * LIGHT[1]; // -1..1
  const t = (b + 1) / 2;
  return t > 0.5 ? mix(C.gold, C.goldWhite, (t - 0.5) * 1.7) : mix(C.goldShade, C.gold, t * 2);
}

/** Eight faceted compass rays (cardinals long, diagonals shorter). */
function compassRays({ lod }) {
  const out = [];
  const inner = 30;
  for (let k = 0; k < 8; k++) {
    const deg = k * 45;
    const cardinal = k % 2 === 0;
    const tip = lod === "small" ? (cardinal ? 168 : 132) : cardinal ? 164 : 128;
    const base = 50;
    const w = lod === "small" ? (cardinal ? 27 : 21) : cardinal ? 17 : 13;
    const a = (deg * Math.PI) / 180;
    const d = [Math.sin(a), -Math.cos(a)];
    const p = [Math.cos(a), Math.sin(a)]; // right-hand perpendicular
    const A = [f(d[0] * inner), f(d[1] * inner)];
    const T = [f(d[0] * tip), f(d[1] * tip)];
    const R = [f(d[0] * base + p[0] * w), f(d[1] * base + p[1] * w)];
    const L = [f(d[0] * base - p[0] * w), f(d[1] * base - p[1] * w)];
    const toneR = facetTone(p);
    const toneL = facetTone([-p[0], -p[1]]);
    out.push({ d: `M ${pts([A, R, T])} Z`, fill: toneR });
    out.push({ d: `M ${pts([A, L, T])} Z`, fill: toneL });
    out.push({ outline: `M ${pts([A, R, T, L])} Z`, ridge: `M ${A[0]} ${A[1]} L ${T[0]} ${T[1]}` });
  }
  return out;
}

/** Eight wavy flame rays between the compass rays. */
function flameRays() {
  const out = [];
  const N = 36;
  for (let k = 0; k < 8; k++) {
    const deg = 22.5 + k * 45;
    const a = (deg * Math.PI) / 180;
    const d = [Math.sin(a), -Math.cos(a)];
    const p = [Math.cos(a), Math.sin(a)];
    const r0 = 44;
    const r1 = 126;
    const left = [];
    const right = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const r = r0 + (r1 - r0) * t;
      const c = 7.5 * Math.sin(Math.PI * 2 * 1.25 * t) * Math.min(1, t * 2.2);
      const w = 8.5 * Math.pow(1 - t, 0.85) * (0.75 + 0.25 * Math.sin(Math.PI * t));
      const cx = d[0] * r + p[0] * c;
      const cy = d[1] * r + p[1] * c;
      left.push([f(cx - p[0] * w), f(cy - p[1] * w)]);
      right.push([f(cx + p[0] * w), f(cy + p[1] * w)]);
    }
    out.push(`M ${pts([...left, ...right.reverse()])} Z`);
  }
  return out;
}

/** Stereographic almucantars for latitude 40° (equator radius 110), clipped to the plate later. */
function almucantars(lod) {
  const phi = (40 * Math.PI) / 180;
  const Re = 110;
  const out = [];
  const step = lod === "full" ? 10 : 30;
  for (let alt = 0; alt < 90; alt += step) {
    const a = (alt * Math.PI) / 180;
    const denom = Math.sin(phi) + Math.sin(a);
    const cy = -(Re * Math.cos(phi)) / denom;
    const r = (Re * Math.cos(a)) / denom;
    out.push({ cy: f(cy), r: f(r), major: alt === 0 });
  }
  return out;
}

function limbTicks(lod) {
  const fine = [];
  const major = [];
  if (lod === "small") return { fine: "", major: "" };
  for (let i = 0; i < 120; i++) {
    const deg = i * 3;
    if (i % 5 === 0) {
      const [x1, y1] = polar(185, deg);
      const [x2, y2] = polar(198, deg);
      major.push(`M ${x1} ${y1} L ${x2} ${y2}`);
    } else {
      const [x1, y1] = polar(185, deg);
      const [x2, y2] = polar(191, deg);
      fine.push(`M ${x1} ${y1} L ${x2} ${y2}`);
    }
  }
  return { fine: fine.join(" "), major: major.join(" ") };
}

/** Throne: a three-pointed crown on top of the limb, with pearls and a hanging shackle. */
function throne() {
  const crown =
    "M -54 -194 L -54 -213 Q -60 -232 -50 -248 Q -38 -228 -22 -226 Q -10 -236 0 -260 " +
    "Q 10 -236 22 -226 Q 38 -228 50 -248 Q 60 -232 54 -213 L 54 -194 Q 0 -206 -54 -194 Z";
  const band = "M -54 -213 Q 0 -222 54 -213";
  return {
    crown,
    band,
    shackle: annulus(15, 8, 0, -273),
    pearls: [
      [-50, -253, 6.5],
      [50, -253, 6.5],
    ],
    gems: [
      { cx: 0, cy: -207, rx: 8, ry: 5.5, fill: C.vermilion },
      { cx: -33, cy: -205, rx: 4.6, ry: 4.6, fill: C.malachite },
      { cx: 33, cy: -205, rx: 4.6, ry: 4.6, fill: C.malachite },
    ],
  };
}

/** Four-point glint (specular sparkle). */
function glint(x, y, s) {
  const q = s * 0.16;
  return `M ${f(x)} ${f(y - s)} Q ${f(x + q)} ${f(y - q)} ${f(x + s)} ${f(y)} Q ${f(x + q)} ${f(y + q)} ${f(x)} ${f(y + s)} Q ${f(x - q)} ${f(y + q)} ${f(x - s)} ${f(y)} Q ${f(x - q)} ${f(y - q)} ${f(x)} ${f(y - s)} Z`;
}

// ---------------------------------------------------------------- background (canvas units, 512)

function lapisFlecks(rand, count, avoid) {
  const clusters = Array.from({ length: 9 }, () => [rand() * VIEW, rand() * VIEW, 30 + rand() * 70]);
  const dots = [];
  for (let i = 0; i < count; i++) {
    const c = clusters[Math.floor(rand() * clusters.length)];
    const ang = rand() * Math.PI * 2;
    const rr = Math.pow(rand(), 0.7) * c[2];
    const x = rand() < 0.3 ? rand() * VIEW : c[0] + Math.cos(ang) * rr;
    const y = rand() < 0.3 ? rand() * VIEW : c[1] + Math.sin(ang) * rr;
    if (avoid(x, y)) continue;
    const r = 0.5 + Math.pow(rand(), 2.2) * 2.1;
    const o = 0.35 + rand() * 0.6;
    dots.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${rand() < 0.75 ? "#e9c66d" : "#fff1bd"}" opacity="${f(o)}"/>`);
  }
  return dots.join("");
}

// ---------------------------------------------------------------- SVG assembly

/**
 * @param {{ size: number, variant: "any" | "maskable" | "apple" | "favicon", supersample?: number }} opts
 */
function buildSvg({ size, variant, supersample = 1 }) {
  const lod = size >= 96 ? "full" : "small";
  const px = size * supersample;
  const rand = mulberry32(0x1a5e + size);
  const ink = lod === "full" ? 1.7 : 4.2; // ink outline width (motif units)

  // Placement of the motif (motif bbox: x ±200, y −288..200).
  const place = {
    any: { k: 0.886, cy: 294, withThrone: true },
    maskable: { k: 0.812, cy: 291, withThrone: true },
    apple: { k: 0.86, cy: 292, withThrone: true },
    favicon: size >= 40 ? { k: 0.94, cy: 268, withThrone: false } : { k: 1.12, cy: 256, withThrone: false },
  }[variant];
  const { k, cy, withThrone } = place;
  const cx = 256;

  const rounded = variant === "any" || variant === "favicon";
  const rx = variant === "favicon" ? 0.2 * VIEW : 0.19 * VIEW;
  const bgShape = rounded
    ? `<rect x="0" y="0" width="${VIEW}" height="${VIEW}" rx="${f(rx)}"/>`
    : `<rect x="0" y="0" width="${VIEW}" height="${VIEW}"/>`;

  const ticks = limbTicks(lod);
  const rays = compassRays({ lod });
  const flames = lod === "full" ? flameRays() : [];
  const alm = almucantars(lod);
  const th = throne();

  // Plate stars (motif units), avoiding the sun.
  const stars = [];
  if (lod === "full") {
    const sr = mulberry32(77);
    for (let i = 0; i < 46; i++) {
      const r = 60 + sr() * 112;
      const deg = sr() * 360;
      const [x, y] = polar(r, deg);
      const big = sr() < 0.18;
      stars.push(
        big
          ? `<path d="${glint(x, y, 4.2)}" fill="${C.goldWhite}" opacity="0.85"/>`
          : `<circle cx="${x}" cy="${y}" r="${f(0.9 + sr() * 1.3)}" fill="${C.goldHi}" opacity="${f(0.45 + sr() * 0.5)}"/>`,
      );
    }
  }

  // Lume droplets between the flame rays.
  const drops = [];
  if (lod === "full") {
    for (let i = 0; i < 16; i++) {
      const [x, y] = polar(i % 2 === 0 ? 146 : 140, 11.25 + i * 22.5);
      drops.push(`<circle cx="${x}" cy="${y}" r="${i % 2 === 0 ? 3.4 : 2.4}"/>`);
    }
  }

  const motifRadius = 200 * k;
  const avoidFleck = (x, y) => Math.hypot(x - cx, y - cy) < motifRadius + 4;

  const defs = `
  <defs>
    <clipPath id="bgClip">${bgShape}</clipPath>
    <radialGradient id="lapis" cx="0.36" cy="0.3" r="0.95">
      <stop offset="0" stop-color="${C.lapisHi}"/>
      <stop offset="0.38" stop-color="${C.lapis}"/>
      <stop offset="0.74" stop-color="${C.lapisDeep}"/>
      <stop offset="1" stop-color="${C.lapisNight}"/>
    </radialGradient>
    <radialGradient id="halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffd977" stop-opacity="0.55"/>
      <stop offset="0.55" stop-color="#f0b84a" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#f0b84a" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="plate" cx="0.42" cy="0.38" r="0.7">
      <stop offset="0" stop-color="#1d3a8f"/>
      <stop offset="0.65" stop-color="#11245f"/>
      <stop offset="1" stop-color="#0a1641"/>
    </radialGradient>
    <radialGradient id="bloom" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#fff6d2" stop-opacity="0.95"/>
      <stop offset="0.25" stop-color="#ffe08a" stop-opacity="0.55"/>
      <stop offset="0.6" stop-color="#f2b347" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#f2b347" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="core" cx="0.42" cy="0.4" r="0.62">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.3" stop-color="#fff4c2"/>
      <stop offset="0.72" stop-color="#f4c65a"/>
      <stop offset="1" stop-color="#b9802a"/>
    </radialGradient>
    <linearGradient id="goldLeaf" gradientUnits="userSpaceOnUse" x1="-210" y1="-280" x2="210" y2="210">
      <stop offset="0" stop-color="${C.goldWhite}"/>
      <stop offset="0.14" stop-color="${C.goldHi}"/>
      <stop offset="0.32" stop-color="${C.gold}"/>
      <stop offset="0.46" stop-color="${C.goldMid}"/>
      <stop offset="0.56" stop-color="#e6c06a"/>
      <stop offset="0.66" stop-color="#f3d68c"/>
      <stop offset="0.8" stop-color="${C.goldMid}"/>
      <stop offset="1" stop-color="${C.goldDeep}"/>
    </linearGradient>
    <radialGradient id="gloryFill" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="520">
      <stop offset="0.3" stop-color="#ffe6a8" stop-opacity="1"/>
      <stop offset="1" stop-color="#ffe6a8" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="vignette" cx="0.5" cy="0.5" r="0.72">
      <stop offset="0.6" stop-color="#020617" stop-opacity="0"/>
      <stop offset="1" stop-color="#020617" stop-opacity="0.55"/>
    </radialGradient>
    <linearGradient id="flame" gradientUnits="userSpaceOnUse" x1="-130" y1="-130" x2="130" y2="130">
      <stop offset="0" stop-color="#fbe7a6"/>
      <stop offset="0.5" stop-color="#e2b453"/>
      <stop offset="1" stop-color="#a77526"/>
    </linearGradient>
    <linearGradient id="bevelHi" gradientUnits="userSpaceOnUse" x1="-150" y1="-150" x2="150" y2="150">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.95"/>
      <stop offset="0.45" stop-color="#fff3c8" stop-opacity="0.25"/>
      <stop offset="1" stop-color="#fff3c8" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="bevelLo" gradientUnits="userSpaceOnUse" x1="-150" y1="-150" x2="150" y2="150">
      <stop offset="0" stop-color="#3b2208" stop-opacity="0"/>
      <stop offset="0.55" stop-color="#3b2208" stop-opacity="0.25"/>
      <stop offset="1" stop-color="#2a1604" stop-opacity="0.75"/>
    </linearGradient>
    <clipPath id="plateClip"><circle cx="0" cy="0" r="176"/></clipPath>
    <filter id="emboss" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
      <feGaussianBlur in="SourceAlpha" stdDeviation="${lod === "full" ? 2.4 : 4}" result="blur"/>
      <feSpecularLighting in="blur" surfaceScale="${lod === "full" ? 3.2 : 2}" specularConstant="0.95" specularExponent="16" lighting-color="#fff2c6" result="spec">
        <feDistantLight azimuth="225" elevation="40"/>
      </feSpecularLighting>
      <feComposite in="spec" in2="SourceAlpha" operator="in" result="specIn"/>
      <feComposite in="SourceGraphic" in2="specIn" operator="arithmetic" k1="0" k2="1" k3="${lod === "full" ? 0.8 : 0.5}" k4="0" result="lit"/>
      ${
        lod === "full"
          ? `<feTurbulence type="fractalNoise" baseFrequency="0.11" numOctaves="2" seed="5" result="grain"/>
      <feColorMatrix in="grain" type="matrix" values="1.25 0 0 0 -0.12  1.25 0 0 0 -0.12  1.25 0 0 0 -0.12  0 0 0 0 1" result="grey"/>
      <feComposite in="grey" in2="SourceAlpha" operator="in" result="greyIn"/>
      <feBlend in="greyIn" in2="lit" mode="soft-light" result="leaf"/>
      <feComposite in="leaf" in2="SourceAlpha" operator="in"/>`
          : ""
      }
    </filter>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
      <feGaussianBlur in="SourceAlpha" stdDeviation="3"/>
      <feOffset dx="3.5" dy="5" result="off"/>
      <feFlood flood-color="#030a24" flood-opacity="0.6"/>
      <feComposite in2="off" operator="in" result="shadow"/>
      <feMerge><feMergeNode in="shadow"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="lift" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
      <feGaussianBlur in="SourceAlpha" stdDeviation="${lod === "full" ? 7 : 5}"/>
      <feOffset dx="${lod === "full" ? 6 : 8}" dy="${lod === "full" ? 9 : 10}" result="off"/>
      <feFlood flood-color="#020617" flood-opacity="${lod === "full" ? 0.65 : 0.5}"/>
      <feComposite in2="off" operator="in" result="shadow"/>
      <feMerge><feMergeNode in="shadow"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="mottle" x="0" y="0" width="${VIEW}" height="${VIEW}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.011 0.024" numOctaves="4" seed="11" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.62  0 0 0 0 0.74  0 0 0 0 1  0 0 0 2.6 -1.35"/>
    </filter>
    <filter id="veins" x="0" y="0" width="${VIEW}" height="${VIEW}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feTurbulence type="turbulence" baseFrequency="0.006 0.016" numOctaves="3" seed="4" result="t"/>
      <feColorMatrix in="t" type="matrix" values="0 0 0 0 0.86  0 0 0 0 0.9  0 0 0 0 1  -9 0 0 0 1.05"/>
    </filter>
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
  </defs>`;

  // ---------------- background
  const glory = [];
  if (lod === "full") {
    for (let i = 0; i < 32; i++) {
      const deg = i * 11.25 + 5.6;
      const half = i % 2 === 0 ? 2.6 : 1.3;
      const [x1, y1] = polar(900, deg - half);
      const [x2, y2] = polar(900, deg + half);
      glory.push(`<path d="M 0 0 L ${x1} ${y1} L ${x2} ${y2} Z" opacity="${i % 2 === 0 ? 0.1 : 0.05}"/>`);
    }
  }

  const border =
    variant === "any"
      ? `<rect x="13" y="13" width="${VIEW - 26}" height="${VIEW - 26}" rx="${f(rx - 13)}" fill="none" stroke="${C.gold}" stroke-opacity="0.55" stroke-width="2.4"/>
         <rect x="20" y="20" width="${VIEW - 40}" height="${VIEW - 40}" rx="${f(rx - 20)}" fill="none" stroke="${C.goldHi}" stroke-opacity="0.22" stroke-width="1"/>`
      : variant === "favicon" && size >= 40
        ? `<rect x="14" y="14" width="${VIEW - 28}" height="${VIEW - 28}" rx="${f(rx - 14)}" fill="none" stroke="${C.gold}" stroke-opacity="0.5" stroke-width="10"/>`
        : "";

  const background = `
  <g clip-path="url(#bgClip)">
    <rect width="${VIEW}" height="${VIEW}" fill="url(#lapis)"/>
    ${lod === "full" ? `<rect width="${VIEW}" height="${VIEW}" filter="url(#mottle)" opacity="0.32"/>` : ""}
    ${lod === "full" ? `<rect width="${VIEW}" height="${VIEW}" filter="url(#veins)" opacity="0.2"/>` : ""}
    ${lod === "full" ? lapisFlecks(rand, 260, avoidFleck) : ""}
    <g transform="translate(${cx} ${cy}) scale(${k})">
      <g fill="url(#gloryFill)">${glory.join("")}</g>
      <circle r="${lod === "full" ? 300 : 260}" fill="url(#halo)"/>
      ${lod === "full" ? `<circle r="216" fill="none" stroke="${C.goldHi}" stroke-opacity="0.28" stroke-width="1.2"/><circle r="226" fill="none" stroke="${C.goldHi}" stroke-opacity="0.16" stroke-width="0.8" stroke-dasharray="1.5 5.5"/>` : ""}
    </g>
    <rect width="${VIEW}" height="${VIEW}" fill="url(#vignette)"/>
    ${border}
  </g>`;

  // ---------------- motif
  const plateLines =
    lod === "full"
      ? `
      <g clip-path="url(#plateClip)" fill="none" stroke="${C.goldHi}" stroke-linecap="round">
        ${alm.map((c) => `<circle cx="0" cy="${c.cy}" r="${c.r}" stroke-opacity="${c.major ? 0.7 : 0.32}" stroke-width="${c.major ? 1.8 : 1.05}"/>`).join("")}
        <circle r="110" stroke-opacity="0.42" stroke-width="1.2" stroke-dasharray="5 4"/>
        <circle r="72" stroke-opacity="0.32" stroke-width="1"/>
        <path d="M 0 -176 L 0 176 M -176 0 L 176 0" stroke-opacity="0.28" stroke-width="1"/>
        ${[30, 60, 120, 150].map((deg) => {
          const [x1, y1] = polar(176, deg);
          const [x2, y2] = polar(176, deg + 180);
          return `<path d="M ${x1} ${y1} L ${x2} ${y2}" stroke-opacity="0.14" stroke-width="0.8"/>`;
        }).join("")}
      </g>`
      : "";

  const rete =
    lod === "full"
      ? `<path d="${annulus(125, 117, 0, -49)}" fill="url(#goldLeaf)" fill-rule="evenodd"/>`
      : "";
  const reteInk =
    lod === "full"
      ? `<circle cx="0" cy="-49" r="125" fill="none" stroke="${C.ink}" stroke-width="1.2"/><circle cx="0" cy="-49" r="117" fill="none" stroke="${C.ink}" stroke-width="1.2"/>`
      : "";

  const limbInner = lod === "full" ? 176 : 164;
  const limb = `<path d="${annulus(200, limbInner)}" fill="url(#goldLeaf)" fill-rule="evenodd"/>`;

  const throneGold = withThrone
    ? `<path d="${th.crown}" fill="url(#goldLeaf)"/>
       <path d="${th.shackle}" fill="url(#goldLeaf)" fill-rule="evenodd"/>
       ${th.pearls.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${C.goldHi}"/>`).join("")}`
    : "";
  const throneInk = withThrone
    ? `<path d="${th.crown}" fill="none" stroke="${C.ink}" stroke-width="${ink}" stroke-linejoin="round"/>
       <path d="${th.band}" fill="none" stroke="${C.ink}" stroke-width="${ink * 0.8}"/>
       <circle cx="0" cy="-273" r="15" fill="none" stroke="${C.ink}" stroke-width="${ink}"/>
       <circle cx="0" cy="-273" r="8" fill="none" stroke="${C.ink}" stroke-width="${ink}"/>
       ${th.pearls.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${C.ink}" stroke-width="${ink * 0.8}"/>`).join("")}
       ${
         lod === "full"
           ? `<path d="M -50 -217 Q -36 -236 -22 -229 M 22 -229 Q 36 -236 50 -217 M -12 -224 Q 0 -246 12 -224" fill="none" stroke="${C.ink}" stroke-opacity="0.55" stroke-width="1"/>`
           : ""
       }
       ${th.gems
         .map(
           (g) =>
             `<ellipse cx="${g.cx}" cy="${g.cy}" rx="${g.rx}" ry="${g.ry}" fill="${g.fill}" stroke="${C.ink}" stroke-width="${ink * 0.7}"/>
              <ellipse cx="${f(g.cx - g.rx * 0.35)}" cy="${f(g.cy - g.ry * 0.38)}" rx="${f(g.rx * 0.32)}" ry="${f(g.ry * 0.26)}" fill="#ffffff" opacity="0.75"/>`,
         )
         .join("")}`
    : "";

  const sunGold = `
    ${flames.map((d) => `<path d="${d}" fill="url(#flame)"/>`).join("")}
    ${rays.filter((r) => r.d).map((r) => `<path d="${r.d}" fill="${r.fill}"/>`).join("")}
    <circle r="${lod === "full" ? 50 : 58}" fill="url(#goldLeaf)"/>`;

  const sunInk = `
    ${flames.map((d) => `<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="${ink * 0.75}" stroke-linejoin="round"/>`).join("")}
    ${rays
      .filter((r) => r.outline)
      .map(
        (r) =>
          `<path d="${r.outline}" fill="none" stroke="${C.ink}" stroke-width="${ink}" stroke-linejoin="round"/>` +
          (lod === "full" ? `<path d="${r.ridge}" stroke="${C.ink}" stroke-opacity="0.55" stroke-width="0.9"/>` : ""),
      )
      .join("")}
    <circle r="${lod === "full" ? 50 : 58}" fill="none" stroke="${C.ink}" stroke-width="${ink}"/>`;

  const core =
    lod === "full"
      ? `<circle r="40" fill="none" stroke="${C.ink}" stroke-width="1.1" stroke-opacity="0.8"/>
         ${Array.from({ length: 16 }, (_, i) => {
           const [x, y] = polar(45, i * 22.5);
           return `<circle cx="${x}" cy="${y}" r="1.7" fill="${C.inkSoft}" opacity="0.8"/>`;
         }).join("")}
         <circle r="37" fill="url(#core)" stroke="${C.ink}" stroke-width="1.3"/>
         <circle r="62" fill="url(#bloom)" opacity="0.55"/>
         <path d="${glint(0, 0, 30)}" fill="#ffffff" opacity="0.9"/>
         <circle r="9" fill="#ffffff"/>`
      : `<circle r="40" fill="url(#core)" stroke="${C.ink}" stroke-width="${ink * 0.8}"/>
         <circle r="54" fill="url(#bloom)" opacity="0.5"/>
         <circle r="13" fill="#ffffff"/>`;

  const limbInk = `
    <circle r="200" fill="none" stroke="${C.ink}" stroke-width="${ink * 1.2}"/>
    <circle r="${limbInner}" fill="none" stroke="${C.ink}" stroke-width="${ink}"/>
    ${lod === "full" ? `<circle r="185" fill="none" stroke="${C.ink}" stroke-width="1.2"/>` : ""}
    ${ticks.fine ? `<path d="${ticks.fine}" stroke="${C.ink}" stroke-width="1" stroke-opacity="0.85"/>` : ""}
    ${ticks.major ? `<path d="${ticks.major}" stroke="${C.ink}" stroke-width="1.8"/>` : ""}
    ${lod === "full" ? [0, 90, 180, 270].map((deg) => {
      const [x, y] = polar(180.5, deg);
      return `<circle cx="${x}" cy="${y}" r="2.6" fill="${C.ink}"/>`;
    }).join("") : ""}
    <circle r="197.5" fill="none" stroke="url(#bevelHi)" stroke-width="${lod === "full" ? 2.4 : 5}"/>
    <circle r="${limbInner + (lod === "full" ? 2.5 : 4)}" fill="none" stroke="url(#bevelLo)" stroke-width="${lod === "full" ? 3 : 5}"/>`;

  const glints =
    lod === "full"
      ? `<g fill="#ffffff">
          <path d="${glint(...polar(188, 315), 15)}" opacity="0.95"/>
          <path d="${glint(...polar(158, 0), 9)}" opacity="0.8"/>
          ${withThrone ? `<path d="${glint(-50, -253, 10)}" opacity="0.9"/>` : ""}
          <path d="${glint(...polar(122, 270), 7)}" opacity="0.7"/>
        </g>`
      : `<path d="${glint(...polar(188, 315), 26)}" fill="#ffffff" opacity="0.85"/>`;

  const motif = `
  <g transform="translate(${cx} ${cy}) scale(${k})">
    <g filter="url(#lift)">
      <circle r="${limbInner + 1}" fill="url(#plate)"/>
      <circle r="150" fill="url(#bloom)" opacity="${lod === "full" ? 0.42 : 0.5}"/>
      ${plateLines}
      ${lod === "full" ? `<g clip-path="url(#plateClip)">${stars.join("")}</g>` : ""}
      <g filter="url(#emboss)">
        ${rete}
        ${limb}
        ${throneGold}
      </g>
      ${reteInk}
      ${limbInk}
      ${throneInk}
      ${lod === "full" ? `<g fill="${C.goldHi}" stroke="${C.ink}" stroke-width="0.9">${drops.join("")}</g>` : ""}
      <g filter="url(#drop)">
        <g filter="url(#emboss)">
          ${sunGold}
        </g>
        ${sunInk}
        ${core}
      </g>
      ${glints}
    </g>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${VIEW} ${VIEW}">${defs}${background}${motif}</svg>`;
}

// ---------------------------------------------------------------- rendering

async function renderPng({ size, variant }) {
  const supersample = size >= 96 ? 2 : 4;
  const svg = buildSvg({ size, variant, supersample });
  let img = sharp(Buffer.from(svg)).resize(size, size, { kernel: "lanczos3" });
  if (variant === "maskable" || variant === "apple") img = img.flatten({ background: C.lapisNight });
  // Large icons: libimagequant palette (visually lossless here thanks to the leaf grain, ~3x smaller).
  return img
    .png(size >= 96 ? { palette: true, quality: 100, effort: 10, dither: 1, compressionLevel: 9 } : { compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

/** Minimal ICO container with embedded PNGs (supported by every current browser and Windows Vista+). */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, data } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

const TARGETS = [
  { file: "icon-192.png", size: 192, variant: "any" },
  { file: "icon-512.png", size: 512, variant: "any" },
  { file: "icon-maskable-192.png", size: 192, variant: "maskable" },
  { file: "icon-maskable-512.png", size: 512, variant: "maskable" },
  { file: "apple-touch-icon.png", size: 180, variant: "apple" },
  { file: "favicon-48.png", size: 48, variant: "favicon" },
  { file: "favicon-32.png", size: 32, variant: "favicon" },
];

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const written = [];
  const icoImages = [];
  for (const t of TARGETS) {
    const data = await renderPng(t);
    await writeFile(path.join(OUT_DIR, t.file), data);
    written.push(`${t.file} (${t.size}px, ${t.variant}, ${(data.length / 1024).toFixed(1)} KB)`);
    if (t.variant === "favicon") icoImages.push({ size: t.size, data });
  }
  const ico16 = await renderPng({ size: 16, variant: "favicon" });
  icoImages.push({ size: 16, data: ico16 });
  icoImages.sort((a, b) => a.size - b.size);
  const ico = buildIco(icoImages);
  await writeFile(path.join(OUT_DIR, "favicon.ico"), ico);
  written.push(`favicon.ico (${icoImages.map((i) => i.size).join("/")} px, ${(ico.length / 1024).toFixed(1)} KB)`);

  if (process.argv.includes("--svg")) {
    // Debug: dump the master SVGs next to the PNGs' sources for inspection.
    const dir = process.argv[process.argv.indexOf("--svg") + 1];
    if (dir) {
      await mkdir(dir, { recursive: true });
      for (const variant of ["any", "maskable", "apple", "favicon"]) {
        await writeFile(path.join(dir, `icon-${variant}.svg`), buildSvg({ size: variant === "favicon" ? 48 : 512, variant }));
      }
    }
  }

  console.log(`icons → ${path.relative(ROOT, OUT_DIR)}\n  ${written.join("\n  ")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
