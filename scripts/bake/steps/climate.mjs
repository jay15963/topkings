// Climate for painting: temperature / moisture / seasonality, Köppen classes, monthly snow and sea ice.
import AdmZip from "adm-zip";
import { fromArrayBuffer } from "geotiff";
import { CLIMATE, KOPPEN } from "../sources.mjs";
import { openNetcdf3, readVar } from "../lib/netcdf3.mjs";
import {
  makeGrid,
  loadGrid,
  saveGrid,
  resampleArea,
  resampleBilinear,
  sampleBilinear,
  fillNaN,
  blurKm,
  latOfRow,
  lonOfCol,
  clamp,
  interleave,
  writePNG,
  writeWebPLossless,
} from "../lib/raster.mjs";
import { distanceToKm } from "../lib/edt.mjs";
import { ELEV_4096 } from "./etopo.mjs";
import { LAND_4096, LAKE_4096, ICE_4096 } from "./masks.mjs";
import { cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

export const KOPPEN_LEGEND = [
  null,
  ["Af", "Tropical, rainforest"],
  ["Am", "Tropical, monsoon"],
  ["Aw", "Tropical, savannah"],
  ["BWh", "Arid, desert, hot"],
  ["BWk", "Arid, desert, cold"],
  ["BSh", "Arid, steppe, hot"],
  ["BSk", "Arid, steppe, cold"],
  ["Csa", "Temperate, dry summer, hot summer"],
  ["Csb", "Temperate, dry summer, warm summer"],
  ["Csc", "Temperate, dry summer, cold summer"],
  ["Cwa", "Temperate, dry winter, hot summer"],
  ["Cwb", "Temperate, dry winter, warm summer"],
  ["Cwc", "Temperate, dry winter, cold summer"],
  ["Cfa", "Temperate, no dry season, hot summer"],
  ["Cfb", "Temperate, no dry season, warm summer"],
  ["Cfc", "Temperate, no dry season, cold summer"],
  ["Dsa", "Cold, dry summer, hot summer"],
  ["Dsb", "Cold, dry summer, warm summer"],
  ["Dsc", "Cold, dry summer, cold summer"],
  ["Dsd", "Cold, dry summer, very cold winter"],
  ["Dwa", "Cold, dry winter, hot summer"],
  ["Dwb", "Cold, dry winter, warm summer"],
  ["Dwc", "Cold, dry winter, cold summer"],
  ["Dwd", "Cold, dry winter, very cold winter"],
  ["Dfa", "Cold, no dry season, hot summer"],
  ["Dfb", "Cold, no dry season, warm summer"],
  ["Dfc", "Cold, no dry season, cold summer"],
  ["Dfd", "Cold, no dry season, very cold winter"],
  ["ET", "Polar, tundra"],
  ["EF", "Polar, frost"],
];

// Encodings (documented in manifest.json)
export const T_MIN = -50;
export const T_MAX = 35; // climate.R: T = R/255·85 − 50 (°C)
export const AMP_MAX = 40; // climate.B: amplitude = B/255·40 (°C)
export const SST_MIN = -2;
export const SST_MAX = 32; // ocean.R
export const SST_AMP_MAX = 16; // ocean.G
export const LAPSE_K_PER_M = 0.0065;
/** Game day (0 = northern vernal equinox) of the coldest climatological day, per hemisphere. */
export const COLD_DAY_NORTH = 300;
export const COLD_DAY_SOUTH = 118;

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_MID = (() => {
  // 0-based day-of-year of each calendar month's midpoint
  const a = [];
  let c = 0;
  for (const d of MONTH_DAYS) {
    a.push(c + d / 2);
    c += d;
  }
  return a;
})();
const EQUINOX_DOY = 78.5; // ~20 March, 0-based day of year
export const gameDayToDoy = (gd) => (((gd + EQUINOX_DOY) % 365) + 365) % 365;

/** Weights to interpolate the 12 calendar-month values at a 0-based day of year (cyclic linear). */
function monthWeights(doy) {
  for (let k = 0; k < 12; k++) {
    const a = MONTH_MID[k];
    const b = k === 11 ? MONTH_MID[0] + 365 : MONTH_MID[k + 1];
    const d = doy < MONTH_MID[0] ? doy + 365 : doy;
    if (d >= a && d < b) return [k, (k + 1) % 12, (d - a) / (b - a)];
  }
  return [11, 0, 0];
}
/** For each game month m (0..11) the calendar interpolation at its centre. */
const GAME_MONTH_W = Array.from({ length: 12 }, (_, m) => monthWeights(gameDayToDoy(((m + 0.5) * 365) / 12)));

// Half-month snowpack model (degree-day melt, solar sublimation) — see snowBitsSWE.
const STEPS = 24;
const STEP_DAYS = 365 / STEPS;
const STEP_W = Array.from({ length: STEPS }, (_, s) => monthWeights((s + 0.5) * STEP_DAYS));
const STEP_DECL = Array.from({ length: STEPS }, (_, s) => 23.44 * Math.sin((2 * Math.PI * ((s + 0.5) * STEP_DAYS - 80)) / 365));
/** For each game month, the half-month step whose centre is closest to the game month's centre. */
const GAME_MONTH_STEP = Array.from({ length: 12 }, (_, m) => Math.floor(gameDayToDoy(((m + 0.5) * 365) / 12) / STEP_DAYS) % STEPS);
export const SNOW = { ddf: 2.5, meltBase: -1, subMax: 4.5, coverMm: 5 };

/**
 * Snow-cover bits per game month from calendar-month temperature (°C) and precipitation (mm/day):
 * snowfall below ~2 °C, degree-day melt (2.5 mm/°C/day above −1 °C), sublimation ∝ noon sun height
 * × (1 + z/2000 m) (≤ 4.5 mm per half month at sea level — keeps sunny dry cold plateaus such as Tibet
 * mostly bare in winter), cover if SWE ≥ 5 mm.
 */
function snowBitsSWE(tcal, pcal, lat, z) {
  const subElev = 1 + Math.max(0, z) / 2000; // thinner, sunnier air sublimates more (Tibet, Altiplano)
  let swe = 0;
  const rec = new Float64Array(STEPS);
  for (let cycle = 0; cycle < 3; cycle++)
    for (let st = 0; st < STEPS; st++) {
      const [a, b, t] = STEP_W[st];
      const T = tcal[a] * (1 - t) + tcal[b] * t;
      const P = Math.max(0, pcal[a] * (1 - t) + pcal[b] * t) * STEP_DAYS;
      const snowFrac = clamp((2 - T) / 4, 0, 1);
      const h = 90 - Math.abs(lat - STEP_DECL[st]);
      const sub = SNOW.subMax * subElev * Math.max(0, Math.sin((h * Math.PI) / 180));
      const melt = SNOW.ddf * STEP_DAYS * Math.max(0, T - SNOW.meltBase);
      swe = Math.max(0, swe + P * snowFrac - melt - sub);
      if (swe > 5000) swe = 5000;
      rec[st] = swe;
    }
  let bits = 0;
  for (let m = 0; m < 12; m++) if (rec[GAME_MONTH_STEP[m]] >= SNOW.coverMm) bits |= 1 << m;
  return bits;
}

/** Read a PSL variable split into latitude bands; returns 12 north-up grids with lon −180..180. */
function readPsl(set) {
  let W = 0,
    H = 0,
    res = 0;
  const rows = new Map(); // lat → Float32Array(12·W) month-major
  for (const part of set.parts) {
    const nc = openNetcdf3(part.file);
    const lat = readVar(nc, "lat").data;
    const lon = readVar(nc, "lon").data;
    const v = readVar(nc, set.variable);
    const [nt, nla, nlo] = v.shape;
    if (nt !== 12) throw new Error(`${part.file}: expected 12 months, got ${nt}`);
    W = nlo;
    res = 360 / nlo;
    H = Math.round(180 / res);
    for (let i = 0; i < nla; i++) {
      const key = lat[i].toFixed(3);
      if (rows.has(key)) continue;
      const r = new Float32Array(12 * W);
      for (let t = 0; t < 12; t++)
        for (let j = 0; j < nlo; j++) {
          // shift 0..360 → −180..180
          let L = lon[j];
          if (L >= 180) L -= 360;
          const col = Math.round((L + 180) / res - 0.5);
          r[t * W + ((col + W) % W)] = v.data[(t * nla + i) * nlo + j];
        }
      rows.set(key, r);
    }
  }
  const months = Array.from({ length: 12 }, () => makeGrid(W, H, NaN));
  for (const [key, r] of rows) {
    const y = Math.round((90 - Number(key)) / res - 0.5);
    if (y < 0 || y >= H) continue;
    for (let t = 0; t < 12; t++) months[t].data.set(r.subarray(t * W, (t + 1) * W), y * W);
  }
  return months;
}

async function readKoppen() {
  const zip = new AdmZip(KOPPEN.file);
  const e = zip.getEntry(KOPPEN.member);
  const b = e.getData();
  const tiff = await fromArrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const img = await tiff.getImage();
  const [ras] = await img.readRasters();
  const bbox = img.getBoundingBox();
  return { w: img.getWidth(), h: img.getHeight(), data: ras, bbox };
}

function dayLengthHours(latDeg, doy) {
  const decl = 23.44 * Math.sin((2 * Math.PI * (284 + doy + 1)) / 365);
  const x = -Math.tan((latDeg * Math.PI) / 180) * Math.tan((decl * Math.PI) / 180);
  const w = Math.acos(clamp(x, -1, 1));
  return (24 * w) / Math.PI;
}

/**
 * Smallest uniform temperature shift (°C) that makes the warmest/coldest month consistent with the
 * pixel's Köppen–Geiger class (Beck et al. thresholds). GHCN_CAMS is badly biased where there are no
 * stations (e.g. ~9 °C too cold in the Tibetan Changthang); the 1-km-derived classes pin it down.
 */
export function koppenShift(cls, tw, tc) {
  let lo = -Infinity,
    hi = Infinity;
  const need = (v, min, max) => {
    lo = Math.max(lo, min - v);
    hi = Math.min(hi, max - v);
  };
  if (cls >= 1 && cls <= 3) need(tc, 18.5, Infinity);
  else if (cls >= 8 && cls <= 16) {
    need(tc, 0.5, 17.5);
    need(tw, 11, Infinity);
  } else if (cls >= 17 && cls <= 28) {
    need(tc, -Infinity, -0.5);
    need(tw, 11, Infinity);
  } else if (cls === 29) need(tw, 1.5, 8.5);
  else if (cls === 30) need(tw, -Infinity, -1.5);
  if ([8, 11, 14, 17, 21, 25].includes(cls)) need(tw, 22.5, Infinity);
  if ([9, 12, 15, 18, 22, 26].includes(cls)) need(tw, -Infinity, 21.5);
  if ([20, 24, 28].includes(cls)) need(tc, -Infinity, -38.5);
  if (lo > hi) return (lo + hi) / 2;
  return lo > 0 ? lo : hi < 0 ? hi : 0;
}

export async function runClimate({ force = false, stepFiles = [] } = {}) {
  const outs = [out("climate.webp"), out("ocean.png"), out("snow.png"), out("koppen.png"), cache("moisture_2048.f32"), cache("tmean_2048.f32")];
  const ins = [...Object.values(CLIMATE).flatMap((c) => c.parts.map((p) => p.file)), KOPPEN.file, ELEV_4096, LAND_4096, LAKE_4096, ICE_4096, ...stepFiles];
  if (!force && upToDate(outs, ins)) {
    log.info("climate: up to date");
    return;
  }
  log.info("reading PSL climatologies");
  const airK = readPsl(CLIMATE.airLand);
  const pr = readPsl(CLIMATE.precipLand);
  const sst = readPsl(CLIMATE.sst);
  const icec = readPsl(CLIMATE.icec);
  // to °C; GHCN_CAMS is in K
  let tmin = Infinity,
    tmax = -Infinity,
    valid = 0,
    bad = 0;
  for (const g of airK)
    for (let i = 0; i < g.data.length; i++)
      if (g.data[i] === g.data[i]) {
        if (g.data[i] > 150) g.data[i] -= 273.15;
        // GHCN_CAMS has a few spurious cells (e.g. ~59 °C in the northern Andes); drop and refill them.
        if (g.data[i] > 40 || g.data[i] < -75) {
          g.data[i] = NaN;
          bad++;
          continue;
        }
        tmin = Math.min(tmin, g.data[i]);
        tmax = Math.max(tmax, g.data[i]);
        valid++;
      }
  log.info(`air: ${airK[0].w}×${airK[0].h}, ${(valid / 12).toFixed(0)} valid land cells/month, ${tmin.toFixed(1)} … ${tmax.toFixed(1)} °C, ${bad} spurious values dropped`);
  // Coverage check over Antarctica / Greenland
  const cov = (g, la0, la1) => {
    let n = 0,
      ok = 0;
    for (let y = 0; y < g.h; y++) {
      const la = latOfRow(y, g.h);
      if (la < la0 || la > la1) continue;
      for (let x = 0; x < g.w; x++) {
        n++;
        if (g.data[y * g.w + x] === g.data[y * g.w + x]) ok++;
      }
    }
    return ((ok / n) * 100).toFixed(1) + "%";
  };
  log.info(`air coverage: Antarctica(<-65°) ${cov(airK[0], -90, -65)}, 60–80°N ${cov(airK[0], 60, 80)}`);

  // Land elevation at 0.5° (mean over land part) for the lapse-rate downscaling.
  const e4 = loadGrid(ELEV_4096);
  const land4 = loadGrid(LAND_4096);
  const eLand = makeGrid(4096, 2048);
  for (let i = 0; i < eLand.data.length; i++) eLand.data[i] = land4.data[i] > 0.3 ? e4.data[i] : NaN;
  const zc = fillNaN(resampleArea(eLand, airK[0].w, airK[0].h));
  // Antarctica has no GHCN_CAMS coverage: model it from elevation (documented in the manifest):
  // Tmean = −11 − 0.0126·z °C, seasonal amplitude = 8 + 0.0028·z °C, coldest at game day 118.
  {
    const landC = resampleArea(land4, airK[0].w, airK[0].h);
    let n = 0;
    for (let y = 0; y < airK[0].h; y++) {
      if (latOfRow(y, airK[0].h) > -60) continue;
      for (let x = 0; x < airK[0].w; x++) {
        const i = y * airK[0].w + x;
        if (landC.data[i] < 0.2 || airK[0].data[i] === airK[0].data[i]) continue;
        const z = Math.max(0, zc.data[i]);
        const tmeanA = Math.max(-57, -11 - 0.0126 * z);
        const ampA = 8 + 0.0028 * z;
        for (let k = 0; k < 12; k++) {
          const gd = (((MONTH_MID[k] - EQUINOX_DOY) % 365) + 365) % 365;
          airK[k].data[i] = tmeanA - ampA * Math.cos((2 * Math.PI * (gd - COLD_DAY_SOUTH)) / 365);
        }
        n++;
      }
    }
    log.info(`Antarctica: ${n} cells modelled from elevation`);
  }
  // Fill ocean NaNs of land fields smoothly from the coasts.
  const T = airK.map((g) => fillNaN(g));
  const P = pr.map((g) => {
    for (let i = 0; i < g.data.length; i++) if (g.data[i] < 0) g.data[i] = NaN;
    return fillNaN(g);
  });
  const S = sst.map((g) => fillNaN(g));
  const I = icec.map((g) => {
    for (let i = 0; i < g.data.length; i++) if (g.data[i] === g.data[i]) g.data[i] = clamp(g.data[i] / 100, 0, 1); // OISST icec is in %
    // Smooth (σ 70 km) so the threshold gives clean ice edges instead of 1° speckle.
    return blurKm(fillNaN(g), 70);
  });

  // Fitted cold-season phase (diagnostic): mean over land of each hemisphere.
  {
    let cn = 0,
      sn = 0,
      cs = 0,
      ss = 0;
    const g0 = T[0];
    for (let y = 0; y < g0.h; y++) {
      const la = latOfRow(y, g0.h);
      if (Math.abs(la) < 25 || Math.abs(la) > 70) continue;
      for (let x = 0; x < g0.w; x++) {
        if (!(airK[0].data[y * g0.w + x] === airK[0].data[y * g0.w + x])) continue;
        let c = 0,
          s = 0;
        for (let k = 0; k < 12; k++) {
          const gd = (((MONTH_MID[k] - EQUINOX_DOY) % 365) + 365) % 365;
          const a = (2 * Math.PI * gd) / 365;
          c += T[k].data[y * g0.w + x] * Math.cos(a);
          s += T[k].data[y * g0.w + x] * Math.sin(a);
        }
        if (la > 0) {
          cn += c;
          sn += s;
        } else {
          cs += c;
          ss += s;
        }
      }
    }
    const ph = (c, s) => ((((Math.atan2(-s, -c) * 365) / (2 * Math.PI)) % 365) + 365) % 365;
    log.info(`fitted coldest game day: north ${ph(cn, sn).toFixed(0)} (using ${COLD_DAY_NORTH}), south ${ph(cs, ss).toFixed(0)} (using ${COLD_DAY_SOUTH})`);
  }

  // ---------------- climate.webp (2048×1024) ----------------
  const CW = 2048,
    CH = 1024;
  const e2 = resampleArea(e4, CW, CH);
  const tmean = makeGrid(CW, CH);
  const tamp = makeGrid(CW, CH);
  const moist = makeGrid(CW, CH);
  const sxT = T[0].w / CW,
    syT = T[0].h / CH;
  const tm = new Float64Array(12),
    pm = new Float64Array(12);
  // Köppen-consistency temperature correction at 2048×1024, smoothed 30 km.
  const kg = await readKoppen();
  const kgAt = (lon, lat) => {
    const sy = Math.floor(((kg.bbox[3] - lat) / (kg.bbox[3] - kg.bbox[1])) * kg.h);
    const sx = Math.floor(((lon - kg.bbox[0]) / (kg.bbox[2] - kg.bbox[0])) * kg.w);
    return sy >= 0 && sy < kg.h && sx >= 0 && sx < kg.w ? kg.data[sy * kg.w + sx] : 0;
  };
  let shift;
  {
    const sh = makeGrid(CW, CH);
    let n = 0,
      big = 0;
    for (let y = 0; y < CH; y++) {
      const fy = (y + 0.5) * syT - 0.5;
      const lat = latOfRow(y, CH);
      for (let x = 0; x < CW; x++) {
        const cls = kgAt(lonOfCol(x, CW), lat);
        if (!cls) continue;
        const fx = (x + 0.5) * sxT - 0.5;
        const lapse = LAPSE_K_PER_M * (sampleBilinear(zc, fx, fy) - Math.max(e2.data[y * CW + x], -450));
        let tw = -Infinity,
          tc = Infinity;
        for (let k = 0; k < 12; k++) {
          const t = sampleBilinear(T[k], fx, fy) + lapse;
          tw = Math.max(tw, t);
          tc = Math.min(tc, t);
        }
        const d = koppenShift(cls, tw, tc);
        sh.data[y * CW + x] = d;
        if (d) n++;
        if (Math.abs(d) > 3) big++;
      }
    }
    shift = blurKm(sh, 30);
    log.info(`Köppen consistency: ${n} land pixels shifted (${big} by > 3 °C)`);
  }
  for (let y = 0; y < CH; y++) {
    const lat = latOfRow(y, CH);
    const fy = (y + 0.5) * syT - 0.5;
    const cold = lat >= 0 ? COLD_DAY_NORTH : COLD_DAY_SOUTH;
    const dayLen = MONTH_MID.map((d) => dayLengthHours(lat, d));
    for (let x = 0; x < CW; x++) {
      const fx = (x + 0.5) * sxT - 0.5;
      const zf = e2.data[y * CW + x];
      const lapse = LAPSE_K_PER_M * (sampleBilinear(zc, fx, fy) - Math.max(zf, -450));
      let mean = 0,
        amp = 0,
        Ih = 0,
        Pann = 0;
      for (let k = 0; k < 12; k++) {
        tm[k] = sampleBilinear(T[k], fx, fy) + lapse + shift.data[y * CW + x];
        pm[k] = Math.max(0, sampleBilinear(P[k], fx, fy)) * MONTH_DAYS[k];
        mean += tm[k] / 12;
        Pann += pm[k];
        if (tm[k] > 0) Ih += (tm[k] / 5) ** 1.514;
      }
      for (let k = 0; k < 12; k++) {
        const gd = (((MONTH_MID[k] - EQUINOX_DOY) % 365) + 365) % 365;
        amp -= ((tm[k] - mean) * Math.cos((2 * Math.PI * (gd - cold)) / 365) * 2) / 12;
      }
      // Thornthwaite PET (mm/yr)
      const a = 6.75e-7 * Ih ** 3 - 7.71e-5 * Ih ** 2 + 1.792e-2 * Ih + 0.49239;
      let pet = 0;
      for (let k = 0; k < 12; k++) {
        const t = tm[k];
        if (t <= 0) continue;
        const f = (dayLen[k] / 12) * (MONTH_DAYS[k] / 30);
        pet += t < 26.5 ? 16 * f * ((10 * t) / Math.max(Ih, 1e-3)) ** a : f * (-415.85 + 32.24 * t - 0.43 * t * t);
      }
      const ai = Pann / Math.max(pet, 1);
      const i = y * CW + x;
      tmean.data[i] = mean;
      tamp.data[i] = Math.max(0, amp);
      const mAI = clamp((Math.log10(Math.max(ai, 1e-3)) + 1.5) / 2.0, 0, 1);
      const mP = clamp(Math.log10(Math.max(Pann, 1) / 100) / 1.3, 0, 1);
      moist.data[i] = Math.sqrt(mAI * mP);
    }
  }
  const tmeanS = blurKm(tmean, 8);
  const tampS = blurKm(tamp, 15);
  const moistS = blurKm(moist, 22);
  saveGrid(cache("tmean_2048.f32"), tmeanS);
  saveGrid(cache("moisture_2048.f32"), moistS);
  {
    const R = new Uint8Array(CW * CH),
      G = new Uint8Array(CW * CH),
      B = new Uint8Array(CW * CH);
    for (let i = 0; i < R.length; i++) {
      R[i] = clamp(Math.round(((tmeanS.data[i] - T_MIN) / (T_MAX - T_MIN)) * 255), 0, 255);
      G[i] = clamp(Math.round(moistS.data[i] * 255), 0, 255);
      B[i] = clamp(Math.round((tampS.data[i] / AMP_MAX) * 255), 0, 255);
    }
    const s = await writeWebPLossless(out("climate.webp"), interleave(R, G, B), CW, CH, 3);
    log.info(`climate.webp ${(s / 1e6).toFixed(2)} MB`);
  }

  // ---------------- ocean.png (1024×512) ----------------
  {
    const OW = 1024,
      OH = 512;
    const R = new Uint8Array(OW * OH),
      G = new Uint8Array(OW * OH),
      B = new Uint8Array(OW * OH);
    const sx = S[0].w / OW,
      sy = S[0].h / OH;
    for (let y = 0; y < OH; y++) {
      const lat = latOfRow(y, OH);
      const cold = lat >= 0 ? COLD_DAY_NORTH : COLD_DAY_SOUTH;
      for (let x = 0; x < OW; x++) {
        const fx = (x + 0.5) * sx - 0.5,
          fy = (y + 0.5) * sy - 0.5;
        let mean = 0,
          amp = 0,
          imax = 0;
        const v = [];
        for (let k = 0; k < 12; k++) {
          v.push(sampleBilinear(S[k], fx, fy));
          mean += v[k] / 12;
          imax = Math.max(imax, sampleBilinear(I[k], fx, fy));
        }
        for (let k = 0; k < 12; k++) {
          const gd = (((MONTH_MID[k] - EQUINOX_DOY) % 365) + 365) % 365;
          amp -= ((v[k] - mean) * Math.cos((2 * Math.PI * (gd - cold)) / 365) * 2) / 12;
        }
        const i = y * OW + x;
        R[i] = clamp(Math.round(((mean - SST_MIN) / (SST_MAX - SST_MIN)) * 255), 0, 255);
        G[i] = clamp(Math.round((Math.max(0, amp) / SST_AMP_MAX) * 255), 0, 255);
        B[i] = clamp(Math.round(imax * 255), 0, 255);
      }
    }
    await writePNG(out("ocean.png"), interleave(R, G, B), OW, OH, 3);
  }

  // ---------------- snow.png (4096×2048) ----------------
  log.info("snow + sea-ice monthly bitmasks at 4096×2048");
  {
    const SW = 4096,
      SH = 2048;
    const lake4 = loadGrid(LAKE_4096);
    const ice4 = loadGrid(ICE_4096);
    const R = new Uint8Array(SW * SH),
      G = new Uint8Array(SW * SH),
      B = new Uint8Array(SW * SH);
    const sxT = T[0].w / SW,
      syT = T[0].h / SH;
    const sxI = I[0].w / SW,
      syI = I[0].h / SH;
    const tcal = new Float64Array(12),
      pcal = new Float64Array(12),
      ical = new Float64Array(12);
    const snowMonths = new Float64Array(12),
      iceMonths = new Float64Array(12);
    for (let y = 0; y < SH; y++) {
      const fyT = (y + 0.5) * syT - 0.5;
      const fyI = (y + 0.5) * syI - 0.5;
      for (let x = 0; x < SW; x++) {
        const i = y * SW + x;
        const landC = land4.data[i];
        let snow = 0,
          sea = 0;
        if (landC > 0.001) {
          const fx = (x + 0.5) * sxT - 0.5;
          const lapse = LAPSE_K_PER_M * (sampleBilinear(zc, fx, fyT) - Math.max(e4.data[i], -450));
          const dT = sampleBilinear(shift, (x + 0.5) * (CW / SW) - 0.5, (y + 0.5) * (CH / SH) - 0.5);
          for (let k = 0; k < 12; k++) {
            tcal[k] = sampleBilinear(T[k], fx, fyT) + lapse + dT;
            pcal[k] = sampleBilinear(P[k], fx, fyT);
          }
          if (lake4.data[i] >= 0.5) {
            // lakes: frozen when the monthly mean is below 0 °C
            for (let m = 0; m < 12; m++) {
              const [a, b, t] = GAME_MONTH_W[m];
              if (tcal[a] * (1 - t) + tcal[b] * t < 0) snow |= 1 << m;
            }
          } else snow = snowBitsSWE(tcal, pcal, latOfRow(y, SH), e4.data[i]);
          if (ice4.data[i] >= 0.5) snow = 0xfff;
        }
        if (landC < 0.999) {
          const fx = (x + 0.5) * sxI - 0.5;
          for (let k = 0; k < 12; k++) ical[k] = sampleBilinear(I[k], fx, fyI);
          for (let m = 0; m < 12; m++) {
            const [a, b, t] = GAME_MONTH_W[m];
            if (ical[a] * (1 - t) + ical[b] * t >= 0.25) sea |= 1 << m;
          }
          if (ice4.data[i] >= 0.5) sea = 0xfff; // Antarctic ice shelves
        }
        R[i] = snow & 255;
        G[i] = (snow >> 8) | ((sea >> 8) << 4);
        B[i] = sea & 255;
        for (let m = 0; m < 12; m++) {
          if (snow & (1 << m)) snowMonths[m] += landC * Math.cos((latOfRow(y, SH) * Math.PI) / 180);
          if (sea & (1 << m)) iceMonths[m] += (1 - landC) * Math.cos((latOfRow(y, SH) * Math.PI) / 180);
        }
      }
    }
    const kmScale = (510.1e6 / (SW * SH)) * (Math.PI / 2);
    log.info(
      "snow-covered land by game month (M km²): " + Array.from(snowMonths, (v) => ((v * kmScale) / 1e6).toFixed(0)).join(" "),
    );
    log.info("sea ice by game month (M km²): " + Array.from(iceMonths, (v) => ((v * kmScale) / 1e6).toFixed(0)).join(" "));
    const s = await writePNG(out("snow.png"), interleave(R, G, B), SW, SH, 3);
    log.info(`snow.png ${(s / 1e6).toFixed(2)} MB`);
  }

  // ---------------- koppen.png (2048×1024) ----------------
  {
    const KW = 2048,
      KH = 1024;
    const cls = new Uint8Array(KW * KH);
    const isLand = new Uint8Array(KW * KH);
    for (let y = 0; y < KH; y++) {
      const lat = latOfRow(y, KH);
      const sy = Math.floor(((kg.bbox[3] - lat) / (kg.bbox[3] - kg.bbox[1])) * kg.h);
      for (let x = 0; x < KW; x++) {
        const lon = -180 + ((x + 0.5) * 360) / KW;
        const sx = Math.floor(((lon - kg.bbox[0]) / (kg.bbox[2] - kg.bbox[0])) * kg.w);
        const v = sy >= 0 && sy < kg.h && sx >= 0 && sx < kg.w ? kg.data[sy * kg.w + sx] : 0;
        cls[y * KW + x] = v >= 1 && v <= 30 ? v : 0;
        isLand[y * KW + x] = cls[y * KW + x] ? 1 : 0;
      }
    }
    // Extend classes ~120 km past the coasts so anti-aliased coast pixels always have a class.
    const nn = distanceToKm(isLand, KW, KH, 1);
    const outc = new Uint8Array(KW * KH);
    for (let i = 0; i < outc.length; i++) {
      if (cls[i]) outc[i] = cls[i];
      else if (nn.dist[i] < 120 && nn.sx[i] >= 0) outc[i] = cls[nn.sy[i] * KW + nn.sx[i]];
    }
    const s = await writePNG(out("koppen.png"), outc, KW, KH, 1);
    log.info(`koppen.png ${(s / 1e3).toFixed(0)} KB (source ${kg.w}×${kg.h}, bbox ${kg.bbox.map((v) => v.toFixed(2)).join(",")})`);
  }
  void resampleBilinear;
}
