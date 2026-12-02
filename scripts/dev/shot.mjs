#!/usr/bin/env node
/**
 * Headless screenshot of the running dev server with real GPU WebGL (Chrome, ANGLE/D3D11),
 * driven over the DevTools protocol (Node's built-in WebSocket, no npm deps).
 *
 *   node scripts/dev/shot.mjs <out.png (first arg)> [--url /?skip=1] [--size 1280x720] [--dpr 1]
 *        [--mobile] [--wait 45000] [--settle 2500] [--run] [--eval "<js>"] [--base http://localhost:3000]
 *
 * Flow: launch Chrome (per-process profile, --remote-debugging-port=0) -> set device metrics ->
 * navigate -> poll until the world is ready (window.__topkingsRender exists, layers finished
 * loading, title screen gone) for at most --wait ms -> run --eval (if any) -> wait --settle ms of
 * real time -> capture -> close Chrome and delete the profile. Chrome is always killed on exit.
 *
 * --mobile = 844x390 landscape at DPR 2 with mobile + touch emulation (a mid-size phone).
 *   DPR 2, not the phone's real 3: headless Chrome at 2532x1170 with the full post chain often
 *   loses the GPU process and the DevTools socket ("CDP socket closed"). The game caps its own
 *   pixel ratio (core/quality.ts DPR_CAP) anyway, so DPR 2 shows what a phone draws. `--dpr 3`
 *   still works; any crash is retried (--retries, default 2) at a lower DPR each time.
 * --run appends `run=1` (the game opens PAUSED, which desaturates the map; run=1 starts the clock
 *   at speed 1, or at `&speed=N` if the url gives one).
 * URL params are passed through, e.g. `&cam=12.5,41.9,2500&day=120&hour=14`.
 * --eval runs in the page after ready, e.g. --eval "__topkingsRender.setSpeed(5)"; a returned
 * promise is awaited. Exits non-zero on failure (timeout still captures, but exits 3).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
function opt(name, def) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
}
if (!out) {
  console.error(
    "usage: node scripts/dev/shot.mjs <out.png> [--url /?skip=1] [--size WxH] [--dpr N] [--mobile] [--wait maxMs] [--settle ms] [--run] [--eval js] [--base url]",
  );
  process.exit(2);
}
const mobile = args.includes("--mobile");
const [width, height] = opt("size", mobile ? "844x390" : "1280x720")
  .split("x")
  .map((n) => Math.max(1, parseInt(n, 10) || 0));
let dpr = Number(opt("dpr", mobile ? "2" : "1")) || 1;
const retries = Math.max(0, Number(opt("retries", "2")) || 0);
const maxWait = Number(opt("wait", "45000")) || 45000;
const settle = Number(opt("settle", "2500")) || 0;
const evalJs = opt("eval", undefined);
const base = opt("base", "http://localhost:3000");
let url = opt("url", "/?skip=1");
if (!/^https?:/.test(url)) url = base + (url.startsWith("/") ? url : `/${url}`);
if (args.includes("--run") && !/[?&]run=/.test(url)) url += (url.includes("?") ? "&" : "?") + "run=1";

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const chromePath = candidates.find((p) => existsSync(p));
if (!chromePath) {
  console.error("No Chrome/Edge found; set CHROME_PATH.");
  process.exit(2);
}

const target = resolve(out);
mkdirSync(dirname(target), { recursive: true });
// One profile per attempt so captures never fight over a lock.
let profile = "";
const newProfile = (attempt) => resolve(tmpdir(), `topkings-shot-${process.pid}-${Date.now()}-${attempt}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ Chrome lifecycle
let chrome = null;
let ws = null;
let cleaned = false;
let nextId = 1;
const pending = new Map();

/** Kill this attempt's Chrome and delete its profile (safe to call repeatedly). */
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const { reject } of pending.values()) reject(new Error("attempt aborted"));
  pending.clear();
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      try {
        chrome.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }
  }
  // Chrome may hold profile files for a moment after exit.
  for (let i = 0; profile && i < 10; i++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      break;
    } catch {
      const until = Date.now() + 200;
      while (Date.now() < until) {
        /* brief sync wait (exit handlers cannot await) */
      }
    }
  }
}
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
  process.on(sig, () => {
    cleanup();
    process.exit(130);
  });
}
process.on("uncaughtException", (err) => {
  console.error("shot: fatal:", err?.message ?? err);
  cleanup();
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  // Stray rejections from an aborted attempt (its socket closed); run() handles real failures.
  console.error("shot: (ignored) rejection:", err?.message ?? err);
});

function launchChrome() {
  cleaned = false;
  const flags = [
    "--headless=new",
    "--enable-gpu",
    "--use-angle=d3d11",
    "--ignore-gpu-blocklist",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    "about:blank",
  ];
  chrome = spawn(chromePath, flags, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  return new Promise((resolveWs, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome did not expose DevTools in 20 s. ${stderr.slice(-400)}`)), 20000);
    const done = (wsUrl) => {
      clearTimeout(timer);
      clearInterval(poll);
      resolveWs(wsUrl);
    };
    chrome.stderr.setEncoding("utf8");
    chrome.stderr.on("data", (chunk) => {
      stderr += chunk;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (m) done(m[1]);
    });
    // Fallback: DevToolsActivePort file in the profile (port on line 1, browser path on line 2).
    const poll = setInterval(() => {
      try {
        const [port, path] = readFileSync(resolve(profile, "DevToolsActivePort"), "utf8").trim().split(/\r?\n/);
        if (port && path) done(`ws://127.0.0.1:${port}${path}`);
      } catch {
        /* not yet */
      }
    }, 250);
    chrome.on("exit", (code) => {
      clearTimeout(timer);
      clearInterval(poll);
      reject(new Error(`Chrome exited early (code ${code}). ${stderr.slice(-400)}`));
    });
  });
}

// ------------------------------------------------------------------ CDP client
function connect(wsUrl) {
  return new Promise((res, rej) => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => res();
    ws.onerror = (e) => rej(new Error(`CDP socket error: ${e?.message ?? "unknown"}`));
    ws.onclose = () => {
      for (const { reject } of pending.values()) reject(new Error("CDP socket closed"));
      pending.clear();
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      }
    };
  });
}
function send(method, params = {}, sessionId, timeoutMs = 30000) {
  const id = nextId++;
  return new Promise((res, rej) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      rej(new Error(`${method}: timed out`));
    }, timeoutMs);
    pending.set(id, {
      method,
      resolve: (v) => (clearTimeout(timer), res(v)),
      reject: (e) => (clearTimeout(timer), rej(e)),
    });
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
}

// ------------------------------------------------------------------ readiness probe
// Ready = dev hooks installed, layers (and post, if any) finished loading and stable,
// title screen gone (with ?skip=1 the HUD replaces it), at least a few frames drawn.
const PROBE = `(() => {
  const r = window.__topkingsRender;
  if (!r) return { ready: false, why: "no __topkingsRender" };
  let s;
  try { s = r.stats(); } catch (e) { return { ready: false, why: "stats threw: " + e.message }; }
  return {
    ready: true,
    layers: (s.layers || []).length,
    post: !!s.post,
    textures: s.textures,
    drawCalls: s.drawCalls,
    title: !!document.querySelector('[class*="TitleScreen"]'),
  };
})()`;

async function main() {
  const wsUrl = await launchChrome();
  await connect(wsUrl);

  // Attach to the initial page target.
  const { targetInfos } = await send("Target.getTargets");
  let page = targetInfos.find((t) => t.type === "page");
  if (!page) page = { targetId: (await send("Target.createTarget", { url: "about:blank" })).targetId };
  const { sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
  const S = (method, params, timeoutMs) => send(method, params, sessionId, timeoutMs);

  await S("Page.enable");
  await S("Runtime.enable");
  await S("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile,
    screenOrientation: mobile ? { type: "landscapePrimary", angle: 90 } : undefined,
  });
  if (mobile) await S("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });

  const t0 = Date.now();
  const nav = await S("Page.navigate", { url });
  if (nav.errorText) throw new Error(`navigate failed: ${nav.errorText} (${url}) — is the dev server running?`);

  let ready = false;
  let last = null;
  let stableSince = 0;
  let sig = "";
  while (Date.now() - t0 < maxWait) {
    await sleep(400);
    let v;
    try {
      const r = await S("Runtime.evaluate", { expression: PROBE, returnByValue: true }, 10000);
      v = r.result?.value;
    } catch (err) {
      if (!ws || ws.readyState !== 1) throw new Error(`CDP socket closed (${err?.message ?? err})`);
      continue; // page navigating / busy
    }
    last = v;
    if (!v?.ready || v.title) {
      stableSince = 0;
      continue;
    }
    // Wait for layer count / post / textures to stop changing for ~1.2 s (async decode finished).
    const s = `${v.layers}|${v.post}|${v.textures}`;
    if (s !== sig) {
      sig = s;
      stableSince = Date.now();
      continue;
    }
    if (v.layers > 0 && Date.now() - stableSince >= 1200) {
      ready = true;
      break;
    }
  }
  if (!ready) console.error(`shot: world not ready after ${maxWait} ms (last probe: ${JSON.stringify(last)}); capturing anyway.`);

  if (evalJs) {
    const r = await S("Runtime.evaluate", { expression: evalJs, awaitPromise: true, returnByValue: true }, Number(opt("eval-timeout", "30000")));
    if (r.exceptionDetails) console.error("shot: --eval threw:", r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  }
  if (settle > 0) await sleep(settle);

  const { data } = await S("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, 60000);
  writeFileSync(target, Buffer.from(data, "base64"));
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`${target} (${width}x${height} @${dpr}x${mobile ? " mobile" : ""}, ${secs}s, ${url})${ready ? "" : " [NOT READY]"}`);

  try {
    await send("Browser.close", {}, undefined, 3000);
  } catch {
    /* killed below */
  }
  // Give Chrome a moment to exit by itself before the forced cleanup.
  for (let i = 0; i < 20 && chrome.exitCode === null; i++) await sleep(100);
  return ready ? 0 : 3;
}

// Crashes of the headless GPU/DevTools pipe are transient: retry with a fresh Chrome, stepping the
// DPR down (3 → 2 → 1.5 …) so a heavy mobile capture still produces an image.
async function run() {
  for (let attempt = 0; ; attempt++) {
    profile = newProfile(attempt);
    try {
      const code = await main();
      cleanup();
      return code;
    } catch (err) {
      cleanup();
      const msg = err?.message ?? String(err);
      const transient = /CDP socket|socket closed|socket error|Chrome exited early|timed out|Target closed|attempt aborted/i.test(msg);
      if (!transient || attempt >= retries) {
        console.error("shot: failed:", msg);
        return 1;
      }
      const next = Math.max(1, dpr > 2 ? 2 : dpr - 0.5);
      console.error(`shot: attempt ${attempt + 1} failed (${msg}); retrying at DPR ${next}.`);
      dpr = next;
      await sleep(800);
    }
  }
}

run().then((code) => process.exit(code));
