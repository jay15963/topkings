// Natural Earth rivers → simplified, downstream-oriented polylines with rank/width (+ confluences for Encontros).
import fs from "node:fs";
import { neZip } from "../sources.mjs";
import { readShpZip, linesOf } from "../lib/shp.mjs";
import { loadGrid, blurKm, sampleLonLat } from "../lib/raster.mjs";
import { simplifyDP, splitAntimeridian, round3, haversineKm } from "../lib/geo.mjs";
import { ELEV_4096 } from "./etopo.mjs";
import { SDF_4096 } from "./sdf.mjs";
import { cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

export const CONFLUENCES = cache("confluences.json");
const LAYERS = ["ne_10m_rivers_lake_centerlines_scale_rank", "ne_10m_rivers_europe", "ne_10m_rivers_north_america"];
const TOL_FULL = 0.008; // ° (~0.9 km)
const TOL_COARSE = 0.04; // ° (~4.5 km)
const COARSE_MAX_RANK = 6;

/**
 * Orient segments by walking the river network upstream from its sea mouths: every segment reached
 * flows toward the node it was reached from, and tributaries joining a segment mid-course flow into it.
 * Segments never reached (endorheic basins) keep the elevation-based orientation.
 */
function orientNetwork(segs, sdf) {
  const TOL = 2.5; // km
  // cluster endpoints into nodes
  const nodes = []; // {lon, lat, segs: [[seg, isStart]]}
  const bucket = new Map();
  const bkey = (lon, lat) => `${Math.floor(lon * 4)},${Math.floor(lat * 4)}`;
  const nodeOf = (p) => {
    const [lon, lat] = p;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const n of bucket.get(`${Math.floor(lon * 4) + dx},${Math.floor(lat * 4) + dy}`) || [])
          if (haversineKm(lon, lat, n.lon, n.lat) < TOL) return n;
    const n = { lon, lat, segs: [], attached: [] };
    nodes.push(n);
    const k = bkey(lon, lat);
    if (!bucket.has(k)) bucket.set(k, []);
    bucket.get(k).push(n);
    return n;
  };
  for (const s of segs) {
    s.nA = nodeOf(s.pts[0]);
    s.nB = nodeOf(s.pts[s.pts.length - 1]);
    s.nA.segs.push(s);
    s.nB.segs.push(s);
    s.tribs = [];
  }
  // endpoints that touch another segment's interior → tributary attachments
  const vb = new Map();
  for (const s of segs)
    for (let i = 1; i < s.pts.length - 1; i++) {
      const k = bkey(s.pts[i][0], s.pts[i][1]);
      if (!vb.has(k)) vb.set(k, []);
      vb.get(k).push([s, i]);
    }
  for (const n of nodes) {
    let best = null;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const [s, i] of vb.get(`${Math.floor(n.lon * 4) + dx},${Math.floor(n.lat * 4) + dy}`) || []) {
          if (n.segs.includes(s)) continue;
          const d = haversineKm(n.lon, n.lat, s.pts[i][0], s.pts[i][1]);
          if (d < TOL && (!best || d < best.d)) best = { s, d };
        }
    if (best) best.s.tribs.push(n);
  }
  const oriented = new Set();
  const queue = [];
  let mouths = 0,
    flipped = 0;
  for (const n of nodes)
    // terminal endpoints at the coast are mouths (junctions near the coast, e.g. delta heads, are not)
    if (n.segs.length === 1 && sampleLonLat(sdf, n.lon, n.lat) < 8) {
      n.down = true;
      queue.push(n);
      mouths++;
    }
  const orientTo = (s, n) => {
    // make segment s end at node n
    if (s.nA === n && s.nB !== n) {
      s.pts.reverse();
      [s.nA, s.nB] = [s.nB, s.nA];
      flipped++;
    }
    oriented.add(s);
  };
  while (queue.length) {
    const n = queue.shift();
    for (const s of n.segs) {
      if (oriented.has(s)) continue;
      orientTo(s, n);
      // its upstream end and the tributaries joining it mid-course drain into it
      for (const up of [s.nA, ...s.tribs])
        if (!up.down) {
          up.down = true;
          queue.push(up);
        }
    }
  }
  for (const s of segs) {
    delete s.nA;
    delete s.nB;
    delete s.tribs;
  }
  return { mouths, reached: oriented.size, flipped };
}

export async function runRivers({ force = false, stepFiles = [] } = {}) {
  const outs = [out("rivers.json"), out("rivers_coarse.json"), CONFLUENCES];
  if (!force && upToDate(outs, [...LAYERS.map(neZip), ELEV_4096, SDF_4096, ...stepFiles])) {
    log.info("rivers: up to date");
    return;
  }
  const elev = blurKm(loadGrid(ELEV_4096), 12);
  const sdf = loadGrid(SDF_4096);

  const segs = [];
  let rawPts = 0;
  for (const layer of LAYERS) {
    const feats = await readShpZip(neZip(layer));
    for (const { coords, props } of linesOf(feats)) {
      const cla = String(props.featurecla || "").replace(/\0/g, "").trim();
      if (/canal/i.test(cla)) continue;
      if (coords.length < 2) continue;
      rawPts += coords.length;
      const sr = Number.isFinite(props.scalerank) ? props.scalerank : 12;
      segs.push({
        pts: coords.map((c) => [c[0], c[1]]),
        rank: Math.max(0, Math.min(11, sr - 1)),
        width: Number.isFinite(props.strokeweig) && props.strokeweig > 0 ? props.strokeweig : 0.15,
        lake: /lake/i.test(cla),
        intermittent: /intermittent/i.test(cla),
        id: `${layer}:${props.rivernum ?? props.dissolve ?? props.ne_id ?? props.name ?? `seg${segs.length}`}`,
        layer,
      });
    }
  }
  log.info(`${segs.length} river segments, ${rawPts} raw points`);

  // Orient downstream: compare smoothed elevation at the ends; an end at the coast is a mouth.
  let flipped = 0;
  const endScore = ([lon, lat]) => {
    const z = sampleLonLat(elev, lon, lat);
    const d = sampleLonLat(sdf, lon, lat); // km, + inland
    return z + (d < 6 ? -5000 : 0);
  };
  for (const s of segs) {
    if (s.lake) continue;
    const a = endScore(s.pts[0]);
    const b = endScore(s.pts[s.pts.length - 1]);
    if (a < b) {
      s.pts.reverse();
      flipped++;
    }
  }
  const net = orientNetwork(segs, sdf);
  log.info(`oriented downstream: elevation pass reversed ${flipped}; network pass from ${net.mouths} sea mouths oriented ${net.reached} of ${segs.length} segments (${net.flipped} flipped)`);

  // Confluences: the downstream end of a river touching a different, larger-or-equal river.
  const big = segs.filter((s) => !s.lake && s.rank <= 4);
  const grid = new Map(); // 1° buckets of big-river vertices
  for (const s of big)
    for (let i = 0; i < s.pts.length; i++) {
      const k = `${Math.floor(s.pts[i][0])},${Math.floor(s.pts[i][1])}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([s, i]);
    }
  // Node degrees (oriented): a confluence has ≥ 2 inflows; a delta bifurcation has ≥ 2 outflows.
  const ends = new Map(); // 1° bucket → [{lon, lat, out}]
  for (const s2 of segs) {
    if (s2.lake) continue;
    for (const [p, isOut] of [
      [s2.pts[0], true],
      [s2.pts[s2.pts.length - 1], false],
    ]) {
      const k = `${Math.floor(p[0])},${Math.floor(p[1])}`;
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push({ lon: p[0], lat: p[1], out: isOut });
    }
  }
  const degreesAt = ([lon, lat]) => {
    let din = 0,
      dout = 0;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const e of ends.get(`${Math.floor(lon) + dx},${Math.floor(lat) + dy}`) || [])
          if (haversineKm(lon, lat, e.lon, e.lat) < 4) {
            if (e.out) dout++;
            else din++;
          }
    return { din, dout };
  };
  const conf = [];
  for (const t of segs) {
    if (t.lake || t.rank > 5) continue;
    const [lon, lat] = t.pts[t.pts.length - 1];
    let best = null;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const cand = grid.get(`${Math.floor(lon) + dx},${Math.floor(lat) + dy}`);
        if (!cand) continue;
        for (const [s, i] of cand) {
          if (s === t || s.id === t.id) continue;
          if (i === s.pts.length - 1 || i === 0) {
            // endpoint-to-endpoint joins only count if s continues downstream from here
            if (i === s.pts.length - 1) continue;
          }
          const d = haversineKm(lon, lat, s.pts[i][0], s.pts[i][1]);
          if (d < 3 && (!best || d < best.d)) best = { s, i, d };
        }
      }
    if (!best) continue;
    // touching another river's START: reject forks (one inflow, several outflows: deltas)
    if (best.i === 0) {
      const { din, dout } = degreesAt(best.s.pts[0]);
      if (dout > 1 && din < 2) continue; // a fork (delta), not a meeting
    }
    // a mouth at the sea is not a confluence
    if (sampleLonLat(sdf, lon, lat) < 15) continue;
    const main = best.s;
    const score = (12 - t.rank) * (t.width + 0.2) + (12 - main.rank) * (main.width + 0.2);
    conf.push({ lon, lat, tribRank: t.rank, mainRank: main.rank, tribWidth: t.width, mainWidth: main.width, score });
  }
  conf.sort((a, b) => b.score - a.score);
  fs.writeFileSync(CONFLUENCES, JSON.stringify(conf, null, 0));
  log.info(`${conf.length} confluence candidates`);

  // Simplify, split at the antimeridian, round.
  const build = (tol, maxRank) => {
    const res = [];
    let n = 0;
    for (const s of segs) {
      if (s.rank > maxRank) continue;
      const simp = simplifyDP(s.pts, tol);
      for (const part of splitAntimeridian(simp)) {
        const pts = part.map(([x, y]) => [round3(x), round3(y)]);
        // drop consecutive duplicates after rounding
        const clean = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
        if (clean.length < 2) continue;
        n += clean.length;
        const r = { rank: s.rank, width: s.width, points: clean };
        if (s.lake) r.lake = true;
        if (s.intermittent) r.intermittent = true;
        res.push(r);
      }
    }
    res.sort((a, b) => a.rank - b.rank || b.width - a.width);
    return { res, n };
  };
  const full = build(TOL_FULL, 11);
  const coarse = build(TOL_COARSE, COARSE_MAX_RANK);
  const meta = (tol, maxRank) => ({
    version: 1,
    note: "Polylines [lon,lat] ordered upstream→downstream (best effort from elevation; lake centerlines unoriented). rank 0 = largest (Natural Earth scalerank−1). width = Natural Earth stroke weight (0.15 thin … 2 great river). Split at the antimeridian.",
    toleranceDeg: tol,
    maxRank,
  });
  fs.writeFileSync(out("rivers.json"), JSON.stringify({ ...meta(TOL_FULL, 11), count: full.res.length, rivers: full.res }));
  fs.writeFileSync(out("rivers_coarse.json"), JSON.stringify({ ...meta(TOL_COARSE, COARSE_MAX_RANK), count: coarse.res.length, rivers: coarse.res }));
  log.info(
    `rivers.json: ${full.res.length} lines, ${full.n} pts, ${(fs.statSync(out("rivers.json")).size / 1e6).toFixed(2)} MB; rivers_coarse.json: ${coarse.res.length} lines, ${coarse.n} pts, ${(fs.statSync(out("rivers_coarse.json")).size / 1e3).toFixed(0)} KB`,
  );
}
