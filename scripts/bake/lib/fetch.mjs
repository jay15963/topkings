// Cached, retrying, checksummed downloads into data/raw/.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { RAW } from "./paths.mjs";
import { log, fmtBytes } from "./log.mjs";

const SUMS = path.join(RAW, "checksums.json");

function readSums() {
  try {
    return JSON.parse(fs.readFileSync(SUMS, "utf8"));
  } catch {
    return {};
  }
}

function writeSums(s) {
  fs.writeFileSync(SUMS, JSON.stringify(s, null, 2));
}

async function sha256(file) {
  const h = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), h);
  return h.digest("hex");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Download `url` to `dest` (absolute path inside data/raw) unless a verified copy exists.
 * @param {object} o
 * @param {number} [o.minBytes]  reject responses smaller than this (error pages)
 * @param {(file:string)=>void|Promise<void>} [o.validate]  throws if the file is incomplete/corrupt
 * @param {string} [o.md5]  expected md5 (figshare publishes it)
 */
export async function download(url, dest, o = {}) {
  const { minBytes = 1, validate, md5, retries = 5, timeoutMs = 15 * 60 * 1000 } = o;
  const key = path.relative(RAW, dest).replaceAll("\\", "/");
  const sums = readSums();
  if (fs.existsSync(dest) && sums[key] && sums[key].url !== url) {
    log.info(`source URL changed for ${key}; re-downloading`);
    fs.rmSync(dest, { force: true });
  }
  if (fs.existsSync(dest)) {
    const size = fs.statSync(dest).size;
    const rec = sums[key];
    if (rec && rec.bytes === size && size >= minBytes) return dest;
    // File exists but was not recorded (or size changed): verify then record.
    try {
      if (size < minBytes) throw new Error(`too small (${size} B)`);
      if (validate) await validate(dest);
      if (md5) await checkMd5(dest, md5);
      sums[key] = { url, bytes: size, sha256: await sha256(dest), fetchedAt: new Date().toISOString() };
      writeSums(sums);
      return dest;
    } catch (e) {
      log.warn(`cached ${key} invalid (${e.message}); re-downloading`);
      fs.rmSync(dest, { force: true });
    }
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      log.info(`↓ ${key}  (try ${attempt}) ${url.length > 140 ? url.slice(0, 140) + "…" : url}`);
      const res = await fetch(url, {
        signal: ctrl.signal,
        redirect: "follow",
        headers: { "User-Agent": "topkings-bake/1.0 (data pipeline)" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const expected = Number(res.headers.get("content-length") || 0);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
      const size = fs.statSync(part).size;
      if (expected && size !== expected) throw new Error(`truncated: ${size} of ${expected} B`);
      if (size < minBytes) throw new Error(`too small (${size} B): ${fs.readFileSync(part, "utf8").slice(0, 200)}`);
      if (validate) await validate(part);
      if (md5) await checkMd5(part, md5);
      fs.renameSync(part, dest);
      const s2 = readSums();
      s2[key] = { url, bytes: size, sha256: await sha256(dest), fetchedAt: new Date().toISOString() };
      writeSums(s2);
      log.info(`  ✓ ${key} ${fmtBytes(size)}`);
      return dest;
    } catch (e) {
      lastErr = e;
      fs.rmSync(part, { force: true });
      log.warn(`  ✗ ${key}: ${e.message}`);
      if (attempt < retries) await sleep(Math.min(60000, 2000 * 2 ** (attempt - 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`download failed after ${retries} tries: ${url}: ${lastErr?.message}`);
}

async function checkMd5(file, expected) {
  const h = crypto.createHash("md5");
  await pipeline(fs.createReadStream(file), h);
  const got = h.digest("hex");
  if (got !== expected) throw new Error(`md5 mismatch ${got} != ${expected}`);
}

/** Run async jobs with bounded concurrency. */
export async function pool(items, n, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      results[k] = await fn(items[k], k);
    }
  });
  await Promise.all(workers);
  return results;
}
