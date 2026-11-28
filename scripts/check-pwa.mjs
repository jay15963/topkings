#!/usr/bin/env node
/**
 * Sanity checks for the installable PWA.
 *
 *   node scripts/check-pwa.mjs              → source: public/manifest.webmanifest + public/icons
 *   node scripts/check-pwa.mjs --out out    → also the built export (sw.js, companion, .nojekyll, base path)
 *
 * Exits 1 with a list of problems; used by .github/workflows/deploy.yml after the build.
 */
import sharp from "sharp";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const notes = [];
const fail = (msg) => errors.push(msg);

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function checkIcon(file, size, { opaque = false } = {}) {
  if (!existsSync(file)) return fail(`missing ${path.relative(ROOT, file)}`);
  const meta = await sharp(file).metadata();
  if (meta.width !== size || meta.height !== size) {
    fail(`${path.relative(ROOT, file)} is ${meta.width}x${meta.height}, expected ${size}x${size}`);
  }
  if (opaque) {
    const { channels } = await sharp(file).stats();
    const alpha = channels[3];
    if (alpha && alpha.min < 255) fail(`${path.relative(ROOT, file)} must be fully opaque (maskable/apple icons)`);
  }
}

async function checkManifest(dir, label) {
  const file = path.join(dir, "manifest.webmanifest");
  if (!existsSync(file)) return fail(`${label}: manifest.webmanifest missing`);
  let m;
  try {
    m = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    return fail(`${label}: manifest.webmanifest is not valid JSON (${err.message})`);
  }
  const want = { short_name: "TopKings", lang: "pt-BR", display: "fullscreen", orientation: "landscape", start_url: "./", scope: "./" };
  for (const [k, v] of Object.entries(want)) if (m[k] !== v) fail(`${label}: manifest.${k} = ${JSON.stringify(m[k])}, expected ${JSON.stringify(v)}`);
  if (!m.name?.startsWith("TopKings")) fail(`${label}: manifest.name missing`);
  if (!/^#[0-9a-f]{6}$/i.test(m.theme_color ?? "")) fail(`${label}: theme_color missing`);
  if (!/^#[0-9a-f]{6}$/i.test(m.background_color ?? "")) fail(`${label}: background_color missing`);
  if (!Array.isArray(m.display_override) || m.display_override[0] !== "fullscreen") fail(`${label}: display_override should start with "fullscreen"`);
  if (!m.categories?.includes("games")) fail(`${label}: categories should include "games"`);
  const icons = Array.isArray(m.icons) ? m.icons : [];
  for (const need of [
    ["any", "192x192"],
    ["any", "512x512"],
    ["maskable", "192x192"],
    ["maskable", "512x512"],
  ]) {
    if (!icons.some((i) => (i.purpose ?? "any").split(/\s+/).includes(need[0]) && i.sizes === need[1])) {
      fail(`${label}: no ${need[0]} icon ${need[1]}`);
    }
  }
  for (const icon of icons) {
    if (/^(\/|https?:)/.test(icon.src)) fail(`${label}: icon src "${icon.src}" must be relative to the manifest (base-path safe)`);
    const size = Number(icon.sizes?.split("x")[0]);
    await checkIcon(path.join(dir, icon.src), size, { opaque: icon.purpose === "maskable" });
  }
  notes.push(`${label}: manifest OK (${icons.length} icons)`);
}

async function checkIco(file) {
  if (!existsSync(file)) return fail(`missing ${path.relative(ROOT, file)}`);
  const buf = await readFile(file);
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return fail("favicon.ico has an invalid header");
  const sizes = [];
  for (let i = 0; i < buf.readUInt16LE(4); i++) {
    const e = 6 + 16 * i;
    const size = buf[e] || 256;
    const len = buf.readUInt32LE(e + 8);
    const off = buf.readUInt32LE(e + 12);
    const meta = await sharp(buf.subarray(off, off + len)).metadata();
    if (meta.width !== size) fail(`favicon.ico entry ${i} declares ${size}px but holds ${meta.width}px`);
    sizes.push(size);
  }
  for (const s of [16, 32, 48]) if (!sizes.includes(s)) fail(`favicon.ico lacks a ${s}px image`);
}

async function checkSource() {
  const pub = path.join(ROOT, "public");
  await checkManifest(pub, "public");
  await checkIcon(path.join(pub, "icons", "apple-touch-icon.png"), 180, { opaque: true });
  await checkIcon(path.join(pub, "icons", "favicon-32.png"), 32);
  await checkIcon(path.join(pub, "icons", "favicon-48.png"), 48);
  await checkIco(path.join(pub, "icons", "favicon.ico"));
  if (!existsSync(path.join(pub, ".nojekyll"))) fail("public/.nojekyll missing");

  // Icons referenced by the root layout metadata must exist.
  const layout = path.join(ROOT, "src", "app", "layout.tsx");
  if (existsSync(layout)) {
    const src = await readFile(layout, "utf8");
    for (const [, ref] of src.matchAll(/\$\{base\}(\/[\w./-]+)/g)) {
      if (!existsSync(path.join(pub, ref))) fail(`src/app/layout.tsx references ${ref}, which is not in public/`);
    }
  }
}

async function checkOut(outDir) {
  const OUT = path.resolve(outDir);
  const base = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");
  if (!existsSync(path.join(OUT, "index.html"))) return fail(`${OUT}/index.html missing (did next build run?)`);
  await checkManifest(OUT, "out");
  if (!existsSync(path.join(OUT, ".nojekyll"))) fail("out/.nojekyll missing");
  const swFile = path.join(OUT, "sw.js");
  if (!existsSync(swFile)) return fail("out/sw.js missing (scripts/build-sw.mjs did not run)");
  const sw = await readFile(swFile, "utf8");
  if (!/url:"index\.html"/.test(sw)) fail("sw.js does not precache index.html");
  if (!sw.includes(`"${base}/index.html"`)) fail(`sw.js navigation fallback is not "${base}/index.html"`);
  if (!sw.includes('cacheName:"topkings-data-')) fail("sw.js has no versioned data cache");
  const imported = sw.match(/importScripts\("([^"]+)"\)/)?.[1];
  if (!imported || !existsSync(path.join(OUT, imported))) fail(`sw.js imports a missing companion script (${imported})`);
  const html = await readFile(path.join(OUT, "index.html"), "utf8");
  if (!html.includes(`${base}/manifest.webmanifest`)) fail(`index.html does not link ${base}/manifest.webmanifest`);
  if (existsSync(path.join(OUT, "CNAME"))) notes.push(`out: CNAME = ${(await readFile(path.join(OUT, "CNAME"), "utf8")).trim()}`);
  notes.push(`out: sw.js OK (base "${base || "/"}", ${(sw.length / 1024).toFixed(1)} KB, companion ${imported})`);
}

await checkSource();
const out = arg("--out");
if (out) await checkOut(out);

for (const n of notes) console.log(`✓ ${n}`);
if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
console.log("PWA checks passed.");
