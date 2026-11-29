// Sim pack (docs/M1-SPEC.md §2.2): the 1024×512 simulation grid baked from the already-published
// rasters in public/data (no raw downloads needed). Output: public/data/sim/grid.bin, gzip of
//   "TKSG" u16 version u16 W u16 H u16 channelCount, channelCount × {u8[8] name, u8 type (0 u8, 1 i8, 2 i16)},
//   then the planes, row-major, little-endian.
// Channels: land elev slope koppen temp moist river coast ice (see SIM_CHANNELS below).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import sharp from "sharp";
import { out, upToDate } from "../lib/paths.mjs";
import { log, fmtBytes } from "../lib/log.mjs";

export const SIM_W = 1024;
export const SIM_H = 512;
export const SIM_GRID_FILE = out("sim", "grid.bin");
export const SIM_GRID_VERSION = 1;

/** Channel order and types written to grid.bin (type 0 u8, 1 i8, 2 i16). */
export const SIM_CHANNELS = [
  ["land", 0, "dry-land fraction 0..255 (masks R − G: lakes are water)"],
  ["elev", 2, "mean elevation, m (sea floor quantized to 50 m)"],
  ["slope", 0, "mean slope at the 9.8 km raster scale, degrees × 4 (land only)"],
  ["koppen", 0, "Köppen class 0..30 (majority of the 2×2 source pixels)"],
  ["temp", 1, "annual mean air temperature, °C (rounded)"],
  ["moist", 0, "moisture 0..255 (climate.webp G)"],
  ["river", 0, "0 none, 1..12 = 12 − rank of the largest river crossing the cell (rivers.json, lakes skipped)"],
  ["coast", 2, "signed km to the ocean coast (+ inland), ±150"],
  ["ice", 0, "glacier / ice cover 0..255"],
];

async function raw(file) {
  const { data, info } = await sharp(out(file)).raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height, c: info.channels };
}

/** Box-average channel `ch` of image `img` down to SIM_W×SIM_H with a per-pixel transform. */
function areaMean(img, ch, f = (v) => v) {
  const fx = img.w / SIM_W;
  const fy = img.h / SIM_H;
  const outA = new Float64Array(SIM_W * SIM_H);
  for (let y = 0; y < SIM_H; y++) {
    for (let x = 0; x < SIM_W; x++) {
      let s = 0;
      for (let j = 0; j < fy; j++) {
        const row = (y * fy + j) * img.w;
        for (let i = 0; i < fx; i++) s += f(img.data[(row + x * fx + i) * img.c + ch], row + x * fx + i);
      }
      outA[y * SIM_W + x] = s / (fx * fy);
    }
  }
  return outA;
}

function elevOf(r, g) {
  const v = r * 16 + (g >> 4);
  return v >= 2048 ? 8800 * ((v - 2048) / 2047) ** 2 : -11000 * ((2047 - v) / 2047) ** 2;
}

function rasterizeRivers(rivers) {
  const river = new Uint8Array(SIM_W * SIM_H);
  const put = (lon, lat, v) => {
    let x = Math.floor(((lon + 180) / 360) * SIM_W) % SIM_W;
    if (x < 0) x += SIM_W;
    const y = Math.floor(((90 - lat) / 180) * SIM_H);
    if (y < 0 || y >= SIM_H) return;
    const i = y * SIM_W + x;
    if (river[i] < v) river[i] = v;
  };
  const step = 360 / SIM_W / 4;
  for (const r of rivers.rivers) {
    if (r.lake) continue;
    const v = Math.max(1, 12 - r.rank);
    const p = r.points;
    for (let k = 0; k + 1 < p.length; k++) {
      const [x0, y0] = p[k];
      const [x1, y1] = p[k + 1];
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / step));
      for (let t = 0; t <= n; t++) put(x0 + ((x1 - x0) * t) / n, y0 + ((y1 - y0) * t) / n, v);
    }
  }
  return river;
}

export async function runSimGrid({ force = false, stepFiles = [] } = {}) {
  const inputs = ["masks.webp", "elevation.webp", "climate.webp", "koppen.png", "coast_sdf.webp", "rivers.json"].map((f) => out(f));
  if (!force && upToDate([SIM_GRID_FILE], [...inputs, ...stepFiles])) {
    log.info("sim/grid.bin up to date");
    return;
  }
  const N = SIM_W * SIM_H;
  const masks = await raw("masks.webp");
  const land = areaMean(masks, 0, (r, i) => Math.max(0, r - masks.data[i * masks.c + 1]));
  const ice = areaMean(masks, 2);

  const elevImg = await raw("elevation.webp");
  const EW = elevImg.w;
  const EH = elevImg.h;
  const z = new Float32Array(EW * EH);
  for (let i = 0; i < EW * EH; i++) z[i] = elevOf(elevImg.data[i * elevImg.c], elevImg.data[i * elevImg.c + 1]);
  const elev = new Float64Array(N);
  const slope = new Float64Array(N);
  const kmY = 20003.93 / EH;
  const fx = EW / SIM_W;
  for (let y = 0; y < SIM_H; y++) {
    for (let x = 0; x < SIM_W; x++) {
      let se = 0;
      let ss = 0;
      for (let j = 0; j < fx; j++) {
        const yy = y * fx + j;
        const lat = ((90 - ((yy + 0.5) * 180) / EH) * Math.PI) / 180;
        const kmX = Math.max(0.5, (40075.017 / EW) * Math.cos(lat));
        const yu = Math.max(0, yy - 1);
        const yd = Math.min(EH - 1, yy + 1);
        for (let i = 0; i < fx; i++) {
          const xx = x * fx + i;
          const zc = z[yy * EW + xx];
          se += zc;
          const zl = z[yy * EW + ((xx - 1 + EW) % EW)];
          const zr = z[yy * EW + ((xx + 1) % EW)];
          const zu = z[yu * EW + xx];
          const zd = z[yd * EW + xx];
          const gx = (zr - zl) / (2 * kmX * 1000);
          const gy = (zd - zu) / ((yd - yu) * kmY * 1000);
          ss += zc > 0 ? (Math.atan(Math.sqrt(gx * gx + gy * gy)) * 180) / Math.PI : 0;
        }
      }
      elev[y * SIM_W + x] = se / (fx * fx);
      slope[y * SIM_W + x] = ss / (fx * fx);
    }
  }

  const climate = await raw("climate.webp");
  const temp = areaMean(climate, 0, (r) => (r / 255) * 85 - 50);
  const moist = areaMean(climate, 1);

  const kop = await raw("koppen.png");
  const koppen = new Uint8Array(N);
  const kf = kop.w / SIM_W;
  for (let y = 0; y < SIM_H; y++) {
    for (let x = 0; x < SIM_W; x++) {
      const counts = new Map();
      let best = 0;
      let bestN = 0;
      for (let j = 0; j < kf; j++) {
        for (let i = 0; i < kf; i++) {
          const v = kop.data[((y * kf + j) * kop.w + x * kf + i) * kop.c];
          if (!v) continue;
          const n = (counts.get(v) || 0) + 1;
          counts.set(v, n);
          if (n > bestN || (n === bestN && v < best)) {
            best = v;
            bestN = n;
          }
        }
      }
      koppen[y * SIM_W + x] = best;
    }
  }

  const sdf = await raw("coast_sdf.webp");
  const coast = areaMean(sdf, 0, (r) => ((r - 128) * 150) / 127);
  const rivers = JSON.parse(fs.readFileSync(out("rivers.json"), "utf8"));
  const river = rasterizeRivers(rivers);

  const clampI = (v, a, b) => Math.max(a, Math.min(b, Math.round(v)));
  const planes = {
    land: Uint8Array.from(land, (v) => clampI(v, 0, 255)),
    elev: Int16Array.from(elev, (v) => (v < 0 ? clampI(Math.round(v / 50) * 50, -11000, 0) : clampI(v, 0, 8800))),
    slope: Uint8Array.from(slope, (v) => clampI(v * 4, 0, 255)),
    koppen,
    temp: Int8Array.from(temp, (v) => clampI(v, -60, 40)),
    moist: Uint8Array.from(moist, (v) => clampI(v, 0, 255)),
    river,
    coast: Int16Array.from(coast, (v) => clampI(v, -150, 150)),
    ice: Uint8Array.from(ice, (v) => clampI(v, 0, 255)),
  };
  // Rivers only on land.
  for (let i = 0; i < N; i++) if (planes.land[i] < 96) planes.river[i] = 0;

  const headerBytes = 12 + SIM_CHANNELS.length * 9;
  const parts = [];
  const head = Buffer.alloc(headerBytes);
  head.write("TKSG", 0, "ascii");
  head.writeUInt16LE(SIM_GRID_VERSION, 4);
  head.writeUInt16LE(SIM_W, 6);
  head.writeUInt16LE(SIM_H, 8);
  head.writeUInt16LE(SIM_CHANNELS.length, 10);
  SIM_CHANNELS.forEach(([name, type], k) => {
    head.write(name.padEnd(8, "\0"), 12 + k * 9, "ascii");
    head.writeUInt8(type, 12 + k * 9 + 8);
  });
  parts.push(head);
  for (const [name, type] of SIM_CHANNELS) {
    const p = planes[name];
    if (type === 2) {
      const b = Buffer.alloc(N * 2);
      for (let i = 0; i < N; i++) b.writeInt16LE(p[i], i * 2);
      parts.push(b);
    } else parts.push(Buffer.from(p.buffer, p.byteOffset, p.byteLength));
  }
  const gz = zlib.gzipSync(Buffer.concat(parts), { level: 9 });
  fs.mkdirSync(path.dirname(SIM_GRID_FILE), { recursive: true });
  fs.writeFileSync(SIM_GRID_FILE, gz);
  let landCells = 0;
  let riverCells = 0;
  for (let i = 0; i < N; i++) {
    if (planes.land[i] >= 128) landCells++;
    if (planes.river[i]) riverCells++;
  }
  log.info(`sim/grid.bin: ${SIM_W}×${SIM_H}, ${SIM_CHANNELS.length} channels, ${fmtBytes(gz.length)} (land ${landCells} cells, river ${riverCells})`);
}

// Allow `node scripts/bake/steps/simgrid.mjs` on its own (reads only public/data).
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"))) {
  await runSimGrid({ force: true });
}
