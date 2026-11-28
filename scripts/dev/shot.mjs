#!/usr/bin/env node
/**
 * Headless screenshot of the running dev server with real GPU WebGL (Chrome, ANGLE/D3D11).
 * Virtual time makes requestAnimationFrame advance, so animated scenes settle before capture.
 *
 *   node scripts/dev/shot.mjs <out.png (first arg)> [--url /?skip=1] [--size 1280x720] [--dpr 1] [--wait 6000] [--mobile]
 *
 * --mobile = 844x390 landscape at DPR 3 (a mid-size phone). URL params are passed through, so a
 * renderer debug param such as `&cam=12.5,41.9,2500&day=120&hour=14` can pin the view.
 * Exits non-zero if Chrome produced no file.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
function opt(name, def) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
if (!out) {
  console.error("usage: node scripts/dev/shot.mjs <out.png> [--url /?skip=1] [--size WxH] [--dpr N] [--wait ms] [--mobile]");
  process.exit(2);
}
const mobile = args.includes("--mobile");
const size = opt("size", mobile ? "844x390" : "1280x720").replace("x", ",");
const dpr = opt("dpr", mobile ? "3" : "1");
const wait = opt("wait", "6000");
const base = opt("base", "http://localhost:3000");
let url = opt("url", "/?skip=1");
if (!/^https?:/.test(url)) url = base + (url.startsWith("/") ? url : `/${url}`);

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const chrome = candidates.find((p) => existsSync(p));
if (!chrome) {
  console.error("No Chrome/Edge found; set CHROME_PATH.");
  process.exit(2);
}

const target = resolve(out);
mkdirSync(dirname(target), { recursive: true });
// One profile per process so parallel captures never fight over a lock.
const profile = resolve(tmpdir(), `topkings-shot-${process.pid}-${Date.now()}`);
const flags = [
  "--headless=new",
  "--enable-gpu",
  "--use-angle=d3d11",
  "--ignore-gpu-blocklist",
  "--hide-scrollbars",
  "--mute-audio",
  "--no-first-run",
  "--disable-extensions",
  `--user-data-dir=${profile}`,
  `--window-size=${size}`,
  `--force-device-scale-factor=${dpr}`,
  `--virtual-time-budget=${wait}`,
  `--screenshot=${target}`,
  url,
];
const r = spawnSync(chrome, flags, { encoding: "utf8", timeout: 180000 });
if (!existsSync(target) || statSync(target).size === 0) {
  console.error("Screenshot failed.", r.error ?? "", (r.stderr ?? "").split("\n").slice(-5).join("\n"));
  process.exit(1);
}
console.log(`${target} (${size.replace(",", "x")} @${dpr}x, ${url})`);
