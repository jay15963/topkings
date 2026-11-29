#!/usr/bin/env node
// TopKings real-Earth bake: downloads public data into data/raw/ (cached) and writes public/data/.
//
//   npm run bake                      # incremental: steps whose outputs are newer than inputs are skipped
//   npm run bake -- --force           # rebuild everything (downloads stay cached)
//   npm run bake -- --only=climate,manifest
//   npm run bake -- --no-previews     # skip data/cache/previews/*.png
//
// Steps: fetch → etopo → masks → sdf → climate → rivers → nascentes → veios → simgrid → manifest → previews
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Large rasters (ETOPO at 10800×5400 and 8192×4096 distance transforms) want a roomy heap.
if (!process.execArgv.some((a) => a.startsWith("--max-old-space-size")) && !process.env.TOPKINGS_BAKE_CHILD) {
  const r = spawnSync(process.execPath, ["--max-old-space-size=8192", fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, TOPKINGS_BAKE_CHILD: "1" },
  });
  process.exit(r.status ?? 1);
}

const { log, fmtBytes } = await import("./lib/log.mjs");
const { BAKE_DIR, OUT } = await import("./lib/paths.mjs");
const { fetchAll } = await import("./sources.mjs");

const args = process.argv.slice(2);
const force = args.includes("--force");
const only = (args.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);
const previews = !args.includes("--no-previews");

const libFiles = ["lib/raster.mjs", "lib/edt.mjs", "lib/geo.mjs", "lib/netcdf3.mjs", "lib/shp.mjs", "lib/rasterize.mjs", "sources.mjs"].map((f) =>
  path.join(BAKE_DIR, f),
);
const stepFile = (name) => [path.join(BAKE_DIR, "steps", `${name}.mjs`), ...libFiles];

const STEPS = [
  ["etopo", async (o) => (await import("./steps/etopo.mjs")).runEtopo(o)],
  ["masks", async (o) => (await import("./steps/masks.mjs")).runMasks(o)],
  ["sdf", async (o) => (await import("./steps/sdf.mjs")).runSdf(o)],
  ["climate", async (o) => (await import("./steps/climate.mjs")).runClimate(o)],
  ["rivers", async (o) => (await import("./steps/rivers.mjs")).runRivers(o)],
  ["nascentes", async (o) => (await import("./steps/nascentes.mjs")).runNascentes(o)],
  ["veios", async (o) => (await import("./steps/veios.mjs")).runVeios(o)],
  ["simgrid", async (o) => (await import("./steps/simgrid.mjs")).runSimGrid(o)],
  ["manifest", async () => (await import("./steps/manifest.mjs")).runManifest()],
];

const t0 = Date.now();
try {
  if (!only.length || only.includes("fetch")) await fetchAll();
  for (const [name, run] of STEPS) {
    if (only.length && !only.includes(name)) continue;
    log.step(name);
    const s = Date.now();
    await run({ force: force || only.includes(name), stepFiles: stepFile(name) });
    log.info(`${name}: ${((Date.now() - s) / 1000).toFixed(1)}s`);
  }
  if (previews && (!only.length || only.includes("previews"))) {
    log.step("previews");
    await (await import("./steps/previews.mjs")).runPreviews({ force });
  }
  const total = fs
    .readdirSync(OUT)
    .map((f) => fs.statSync(path.join(OUT, f)).size)
    .reduce((a, b) => a + b, 0);
  log.step(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s — public/data = ${fmtBytes(total)}`);
} catch (e) {
  log.error(e.stack || e.message);
  process.exit(1);
}
