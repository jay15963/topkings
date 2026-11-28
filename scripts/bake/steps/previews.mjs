// Visual sanity previews (data/cache/previews/*.png), decoded from the PUBLISHED files so the
// encodings documented in manifest.json are exercised end to end.
import fs from "node:fs";
import sharp from "sharp";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import { out, preview, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";
import { elevDecode } from "./etopo.mjs";
import { T_MIN, T_MAX } from "./climate.mjs";

async function raw(file) {
  const { data, info } = await sharp(out(file)).raw().toBuffer({ resolveWithObject: true });
  return { d: data, w: info.width, h: info.height, c: info.channels };
}
const lerp = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
function ramp(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++)
    if (v <= stops[i][0]) return mix3(stops[i - 1][1], stops[i][1], (v - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  return stops[stops.length - 1][1];
}
const HYPSO = [
  [-50, [214, 222, 186]],
  [200, [196, 208, 160]],
  [600, [214, 206, 156]],
  [1200, [198, 172, 128]],
  [2200, [170, 140, 110]],
  [3500, [150, 132, 120]],
  [5000, [226, 222, 220]],
];
const DEPTH = [
  [-7000, [18, 34, 74]],
  [-4000, [30, 58, 108]],
  [-1500, [52, 94, 150]],
  [-200, [96, 150, 190]],
  [0, [150, 196, 214]],
];
const TYPE_COLORS = {
  fornalha: "#ff5a1f",
  encontro: "#29c4ff",
  agulha: "#ffffff",
  fenda: "#c86bff",
  veu: "#4dffa0",
  cicatriz: "#ffe14d",
};

async function save(file, buf, w, h, scale = 1) {
  let im = sharp(Buffer.from(buf), { raw: { width: w, height: h, channels: 3 } });
  if (scale !== 1) im = im.resize(Math.round(w * scale));
  await im.png().toFile(preview(file));
}

export async function runPreviews({ force = false } = {}) {
  const inputs = ["elevation.webp", "relief.webp", "masks.webp", "coast_sdf.webp", "climate.webp", "snow.png", "rivers.json", "veios.json", "nascentes.json"].map((f) => out(f));
  if (!force && upToDate([preview("atlas.png"), preview("climate.png"), preview("snow_m3.png")], [...inputs, fileURLToPath(import.meta.url)])) {
    log.info("previews: up to date");
    return;
  }
  const E = await raw("elevation.webp");
  const RL = await raw("relief.webp");
  const M = await raw("masks.webp");
  const S = await raw("coast_sdf.webp");
  const C = await raw("climate.webp");
  const SN = await raw("snow.png");
  const W = E.w,
    H = E.h;
  const n = W * H;
  const sdfAt = (i) => ((S.d[i * S.c] - 128) * 150) / 127;

  // 1) Atlas composite at 4096 (hypsometric × relief, depth, engraved coast lines, lakes, ice)
  const base = new Uint8Array(n * 3);
  const climAt = (x, y) => {
    const cx = Math.min(C.w - 1, (x * C.w) / W) | 0;
    const cy = Math.min(C.h - 1, (y * C.h) / H) | 0;
    const j = (cy * C.w + cx) * C.c;
    return [(C.d[j] / 255) * (T_MAX - T_MIN) + T_MIN, C.d[j + 1] / 255];
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const v = (E.d[i * E.c] << 4) | (E.d[i * E.c + 1] >> 4);
      const z = elevDecode(v);
      const land = M.d[i * M.c] / 255;
      const lake = M.d[i * M.c + 1] / 255;
      const ice = M.d[i * M.c + 2] / 255;
      const shade = RL.d[i * RL.c] / 180;
      let col;
      // land: climate tint (moisture → green/ochre) × hypsometry
      const [t, m] = climAt(x, y);
      const veg = ramp(
        [
          [0, [222, 196, 142]],
          [0.35, [206, 196, 140]],
          [0.6, [160, 182, 118]],
          [1, [104, 150, 98]],
        ],
        m,
      );
      const cold = Math.max(0, Math.min(1, (-t + 2) / 20));
      let landCol = mix3(veg, ramp(HYPSO, Math.max(z, 0)), Math.min(1, Math.max(0, (z - 900) / 2500)));
      landCol = mix3(landCol, [214, 214, 208], cold * 0.6);
      landCol = landCol.map((c) => c * (0.55 + 0.45 * shade) + 18 * (shade - 1));
      let seaCol = ramp(DEPTH, Math.min(z, 0)).map((c) => c * (0.85 + 0.15 * shade));
      const d = sdfAt(i);
      if (d < 0 && d > -60) {
        const k = (-d % 12) / 12;
        if (k < 0.12) seaCol = mix3(seaCol, [230, 240, 245], 0.35 * (1 + d / 60));
      }
      col = mix3(seaCol, landCol, land);
      if (lake > 0.05) col = mix3(col, [110, 160, 196], lake);
      if (ice > 0.05) col = mix3(col, [240, 246, 250].map((c) => c * (0.7 + 0.3 * shade)), ice * 0.9);
      base[i * 3] = Math.max(0, Math.min(255, col[0]));
      base[i * 3 + 1] = Math.max(0, Math.min(255, col[1]));
      base[i * 3 + 2] = Math.max(0, Math.min(255, col[2]));
    }
  const basePng = preview("_atlas_base.png");
  await sharp(Buffer.from(base), { raw: { width: W, height: H, channels: 3 } }).png().toFile(basePng);

  // vector overlay (rivers, Veios, Nascentes) at 4096
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(await loadImage(fs.readFileSync(basePng)), 0, 0);
  const px = (lon) => ((lon + 180) / 360) * W;
  const py = (lat) => ((90 - lat) / 180) * H;
  const rivers = JSON.parse(fs.readFileSync(out("rivers.json"), "utf8")).rivers;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const r of rivers) {
    if (r.lake) continue;
    ctx.strokeStyle = r.rank <= 3 ? "rgba(40,90,170,0.95)" : "rgba(50,100,170,0.55)";
    ctx.lineWidth = Math.max(0.5, r.width * 1.6);
    ctx.beginPath();
    r.points.forEach(([lo, la], k) => (k ? ctx.lineTo(px(lo), py(la)) : ctx.moveTo(px(lo), py(la))));
    ctx.stroke();
  }
  const veios = JSON.parse(fs.readFileSync(out("veios.json"), "utf8"));
  for (const off of [-360, 0, 360])
    for (const v of veios) {
      ctx.strokeStyle = `rgba(255,196,40,${0.5 + 0.5 * v.strength})`;
      ctx.lineWidth = 1.5 + 3 * v.strength;
      ctx.beginPath();
      v.points.forEach(([lo, la], k) => (k ? ctx.lineTo(px(lo + off), py(la)) : ctx.moveTo(px(lo + off), py(la))));
      ctx.stroke();
    }
  const nas = JSON.parse(fs.readFileSync(out("nascentes.json"), "utf8"));
  for (const s of nas) {
    ctx.fillStyle = TYPE_COLORS[s.type];
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px(s.lon), py(s.lat), 5 + 7 * s.power, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  const atlas = await canvas.encode("png");
  fs.writeFileSync(preview("atlas_4096.png"), atlas);
  await sharp(atlas).resize(2048).png().toFile(preview("atlas.png"));
  // regional crops at full resolution
  const crops = {
    europe: [1950, 250, 900, 560],
    east_africa: [2350, 850, 700, 600],
    himalaya: [2800, 500, 900, 520],
    north_america: [500, 250, 1100, 700],
    south_america: [900, 950, 700, 900],
    se_asia: [3100, 700, 900, 600],
  };
  for (const [name, [x, y, w, h]] of Object.entries(crops))
    await sharp(atlas).extract({ left: x, top: y, width: w, height: h }).png().toFile(preview(`atlas_${name}.png`));
  fs.rmSync(basePng);

  // 2) Snow (game months 3 ≈ early July, 9 ≈ early January)
  for (const m of [3, 9]) {
    const o = new Uint8Array((W / 2) * (H / 2) * 3);
    for (let y = 0; y < H / 2; y++)
      for (let x = 0; x < W / 2; x++) {
        const i = 2 * y * W + 2 * x;
        const R = SN.d[i * SN.c],
          G = SN.d[i * SN.c + 1],
          B = SN.d[i * SN.c + 2];
        const snow = R | ((G & 15) << 8);
        const ice = B | ((G >> 4) << 8);
        const j = (y * (W / 2) + x) * 3;
        const land = M.d[i * M.c] / 255;
        let c = land > 0.5 ? [150, 140, 110] : [30, 50, 90];
        if (land > 0.5 && (snow >> m) & 1) c = [250, 250, 255];
        if (land <= 0.5 && (ice >> m) & 1) c = [170, 215, 245];
        o.set(c, j);
      }
    await save(`snow_m${m}.png`, o, W / 2, H / 2);
  }

  // 3) Climate (T → hue, moisture → saturation) at 2048
  {
    const o = new Uint8Array(C.w * C.h * 3);
    for (let i = 0; i < C.w * C.h; i++) {
      const t = C.d[i * C.c] / 255;
      const m = C.d[i * C.c + 1] / 255;
      const a = C.d[i * C.c + 2] / 255;
      const tc = ramp(
        [
          [0, [60, 60, 200]],
          [0.45, [80, 200, 220]],
          [0.65, [120, 210, 90]],
          [0.85, [240, 200, 60]],
          [1, [230, 60, 40]],
        ],
        t,
      );
      const c = mix3([235, 215, 170], tc, 0.25 + 0.75 * m).map((v) => v * (1 - 0.35 * a));
      o.set(c, i * 3);
    }
    await save("climate.png", o, C.w, C.h);
  }
  log.info(`previews written to ${preview("")}`);
}
