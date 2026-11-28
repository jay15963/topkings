// Veios: least-cost paths between nearby Nascentes on a coarse cost grid (cheap along rivers, valleys
// and ridgelines, expensive over open sea), assembled into a minimum spanning forest plus loops,
// then smoothed (Chaikin) and simplified. Output: public/data/veios.json.
import fs from "node:fs";
import { neZip } from "../sources.mjs";
import { readShpZip, linesOf } from "../lib/shp.mjs";
import { loadGrid, resampleArea, blurKm, kmPerPxX, kmPerPxY, latOfRow, lonOfCol, colOfLon, rowOfLat, clamp } from "../lib/raster.mjs";
import { distanceToKm } from "../lib/edt.mjs";
import { haversineKm, simplifyDP, chaikin, round3 } from "../lib/geo.mjs";
import { ELEV_2048 } from "./etopo.mjs";
import { LAND_4096, LAKE_4096, ICE_4096 } from "./masks.mjs";
import { cache, out, upToDate } from "../lib/paths.mjs";
import { log } from "../lib/log.mjs";

const W = 2048;
const H = 1024;
const MAX_SEA_RUN_KM = 260; // longest contiguous open-water stretch a Veio may cross (straits)
const MAX_SEA_TOTAL_KM = 420;
export const COST_GRID = cache("veios_cost_2048.f32");

// Deterministic value noise for organic variation of the cost field.
function hash(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x, y, cell, seed) {
  const gx = Math.floor(x / cell),
    gy = Math.floor(y / cell);
  const tx = x / cell - gx,
    ty = y / cell - gy;
  const sx = tx * tx * (3 - 2 * tx),
    sy = ty * ty * (3 - 2 * ty);
  const gw = Math.ceil(W / cell);
  const n = (i, j) => hash(((i % gw) + gw) % gw, j, seed);
  const a = n(gx, gy),
    b = n(gx + 1, gy),
    c = n(gx, gy + 1),
    d = n(gx + 1, gy + 1);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

function drawLine(mask, w, h, x0, y0, x1, y1) {
  const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) + 1;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = Math.round(x0 + (x1 - x0) * t);
    const y = Math.round(y0 + (y1 - y0) * t);
    if (y >= 0 && y < h) mask[y * w + (((x % w) + w) % w)] = 1;
  }
}

async function riverDistances() {
  const big = new Uint8Array(W * H);
  const mid = new Uint8Array(W * H);
  for (const layer of ["ne_10m_rivers_lake_centerlines_scale_rank"]) {
    const feats = await readShpZip(neZip(layer));
    for (const { coords, props } of linesOf(feats)) {
      const rank = Math.max(0, (props.scalerank ?? 12) - 1);
      if (rank > 7) continue;
      const m = rank <= 3 ? big : mid;
      for (let i = 1; i < coords.length; i++) {
        const [a, b] = [coords[i - 1], coords[i]];
        if (Math.abs(a[0] - b[0]) > 180) continue;
        drawLine(m, W, H, colOfLon(a[0], W) + 0.5, rowOfLat(a[1], H) + 0.5, colOfLon(b[0], W) + 0.5, rowOfLat(b[1], H) + 0.5);
      }
    }
  }
  return { big: distanceToKm(big, W, H, 1).dist, mid: distanceToKm(mid, W, H, 1).dist };
}

async function buildCost() {
  const z = loadGrid(ELEV_2048);
  const land = resampleArea(loadGrid(LAND_4096), W, H);
  const lake = resampleArea(loadGrid(LAKE_4096), W, H);
  const ice = resampleArea(loadGrid(ICE_4096), W, H);
  const zb = blurKm(z, 45);
  const rd = await riverDistances();
  const kx = kmPerPxX(W, H);
  const ky = kmPerPxY(H);
  const cost = new Float32Array(W * H);
  const sea = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const isLake = lake.data[i] > 0.5;
      if (land.data[i] < 0.5) {
        // open water: expensive, deeper = more expensive
        sea[i] = 1;
        cost[i] = 22 + 10 * clamp(-z.data[i] / 3000, 0, 1);
        continue;
      }
      if (isLake) {
        cost[i] = 3.5;
        continue;
      }
      let c = 1;
      // along great rivers
      c *= 1 - 0.55 * Math.exp(-rd.big[i] / 14) - 0.25 * Math.exp(-rd.mid[i] / 10);
      // ridges and valleys (relief relative to 45 km surroundings) are natural corridors
      const curv = z.data[i] - zb.data[i];
      c *= 1 - 0.35 * Math.tanh(Math.abs(curv) / 350);
      // generic slope: mild penalty
      const xe = (x + 1) % W,
        xw = (x - 1 + W) % W;
      const yn = Math.max(0, y - 1),
        ys = Math.min(H - 1, y + 1);
      const gx = (z.data[y * W + xe] - z.data[y * W + xw]) / (2000 * Math.max(kx[y], 0.5));
      const gy = (z.data[yn * W + x] - z.data[ys * W + x]) / (2000 * ky);
      c *= 1 + 0.6 * Math.tanh(Math.hypot(gx, gy) / 0.03);
      if (ice.data[i] > 0.5) c *= 1.5;
      // organic low-frequency variation
      c *= 0.8 + 0.4 * (0.65 * valueNoise(x, y, 24, 1) + 0.35 * valueNoise(x, y, 7, 2));
      cost[i] = Math.max(0.15, c);
    }
  return { cost, sea, kx, ky };
}

/**
 * Gentle deterministic meander: densify (~12 km), push points sideways by smooth 1-D noise
 * (wavelengths ~320 and ~110 km, amplitude ≤ 26 km, zero at both ends) so long straight runs read as hand-drawn.
 */
function meander(line, seed) {
  const KM = 111.2;
  const dense = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [x0, y0] = line[i - 1];
    const [x1, y1] = line[i];
    const k = Math.cos((((y0 + y1) / 2) * Math.PI) / 180);
    const d = Math.hypot((x1 - x0) * k, y1 - y0) * KM;
    const n = Math.max(1, Math.ceil(d / 12));
    for (let j = 1; j <= n; j++) dense.push([x0 + ((x1 - x0) * j) / n, y0 + ((y1 - y0) * j) / n]);
  }
  const cum = [0];
  for (let i = 1; i < dense.length; i++) {
    const k = Math.cos((dense[i][1] * Math.PI) / 180);
    cum.push(cum[i - 1] + Math.hypot((dense[i][0] - dense[i - 1][0]) * k, dense[i][1] - dense[i - 1][1]) * KM);
  }
  const L = cum[cum.length - 1];
  if (L < 60) return line;
  const noise = (t) => {
    const i = Math.floor(t);
    const f = t - i;
    const u = f * f * (3 - 2 * f);
    const h = (q) => hash(q, 17, seed) * 2 - 1;
    return h(i) * (1 - u) + h(i + 1) * u;
  };
  const amp = Math.min(26, 0.035 * L);
  return dense.map(([x, y], i) => {
    if (i === 0 || i === dense.length - 1) return [x, y];
    const a = dense[Math.max(0, i - 1)];
    const b = dense[Math.min(dense.length - 1, i + 1)];
    const k = Math.cos((y * Math.PI) / 180);
    let tx = (b[0] - a[0]) * k,
      ty = b[1] - a[1];
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const s = cum[i];
    const taper = Math.sin(Math.PI * Math.min(1, Math.max(0, s / L))) ** 0.7;
    const off = amp * taper * (0.7 * noise(s / 320) + 0.3 * noise(s / 110 + 31.7));
    // normal = (−ty, tx) in local km frame
    return [x + (-ty * off) / (KM * Math.max(0.1, k)), y + (tx * off) / KM];
  });
}

/** Bounded multi-target Dijkstra on the 8-connected wrapped grid. */
function makeSearch(cost, kx, ky) {
  const N = W * H;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  const touched = [];
  let hp = new Float64Array(1 << 22),
    hn = new Int32Array(1 << 22),
    hs = 0;
  const push = (p, n) => {
    if (hs >= hp.length) {
      const np = new Float64Array(hp.length * 2);
      np.set(hp);
      const nn = new Int32Array(hn.length * 2);
      nn.set(hn);
      hp = np;
      hn = nn;
    }
    let i = hs++;
    while (i > 0) {
      const pa = (i - 1) >> 1;
      if (hp[pa] <= p) break;
      hp[i] = hp[pa];
      hn[i] = hn[pa];
      i = pa;
    }
    hp[i] = p;
    hn[i] = n;
  };
  const pop = () => {
    const n = hn[0];
    const lp = hp[--hs];
    const ln = hn[hs];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= hs) break;
      if (c + 1 < hs && hp[c + 1] < hp[c]) c++;
      if (hp[c] >= lp) break;
      hp[i] = hp[c];
      hn[i] = hn[c];
      i = c;
    }
    hp[i] = lp;
    hn[i] = ln;
    return n;
  };
  // 16-neighbourhood (adds knight moves) so paths are not locked to rows/diagonals — matters at high
  // latitudes where cells are much narrower east–west than north–south.
  const NB = [];
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue;
      if (Math.abs(dx) === 2 && Math.abs(dy) === 2) continue;
      if ((Math.abs(dx) === 2 && dy === 0) || (Math.abs(dy) === 2 && dx === 0)) continue;
      NB.push([dx, dy]);
    }
  return function search(src, targets, limit) {
    for (const t of touched) {
      dist[t] = Infinity;
      prev[t] = -1;
      done[t] = 0;
    }
    touched.length = 0;
    hs = 0;
    dist[src] = 0;
    touched.push(src);
    push(0, src);
    const want = new Set(targets);
    let remaining = want.size;
    while (hs > 0 && remaining > 0) {
      const u = pop();
      if (done[u]) continue;
      done[u] = 1;
      if (want.has(u)) remaining--;
      const du = dist[u];
      if (du > limit) break;
      const ux = u % W,
        uy = (u / W) | 0;
      for (const [dx, dy] of NB) {
        const vy = uy + dy;
        if (vy < 0 || vy >= H) continue;
        const vx = (ux + dx + W) % W;
        const v = vy * W + vx;
        if (done[v]) continue;
        const ex = dx * 0.5 * (kx[uy] + kx[vy]);
        const ey = dy * ky;
        let c = 0.5 * (cost[u] + cost[v]);
        if (Math.abs(dx) === 2 || Math.abs(dy) === 2) {
          // knight move: also pay for the two cells the segment crosses
          const mx1 = (ux + Math.trunc(dx / 2) + W) % W,
            my1 = uy + Math.trunc(dy / 2);
          const mx2 = (ux + Math.sign(dx) + W) % W,
            my2 = uy + Math.sign(dy);
          c = 0.25 * (cost[u] + cost[v] + cost[my1 * W + mx1] + cost[my2 * W + mx2]);
        }
        const nd = du + Math.sqrt(ex * ex + ey * ey) * c;
        if (nd < dist[v]) {
          if (dist[v] === Infinity) touched.push(v);
          dist[v] = nd;
          prev[v] = u;
          push(nd, v);
        }
      }
    }
    return {
      cost: (t) => dist[t],
      path: (t) => {
        if (!Number.isFinite(dist[t])) return null;
        const p = [];
        for (let c = t; c !== -1; c = prev[c]) p.push(c);
        return p.reverse();
      },
    };
  };
}

export async function runVeios({ force = false, stepFiles = [] } = {}) {
  const outs = [out("veios.json"), COST_GRID];
  if (!force && upToDate(outs, [out("nascentes.json"), ELEV_2048, LAND_4096, LAKE_4096, ICE_4096, ...stepFiles])) {
    log.info("veios: up to date");
    return;
  }
  const nas = JSON.parse(fs.readFileSync(out("nascentes.json"), "utf8"));
  log.info(`cost grid ${W}×${H}`);
  const { cost, sea, kx, ky } = await buildCost();
  fs.writeFileSync(COST_GRID, Buffer.from(cost.buffer));
  const cellOf = (n) => {
    const x = clamp(Math.floor(colOfLon(n.lon, W) + 0.5), 0, W - 1);
    const y = clamp(Math.floor(rowOfLat(n.lat, H) + 0.5), 0, H - 1);
    return y * W + x;
  };
  const cells = nas.map(cellOf);

  // Candidate pairs: k nearest within range.
  const pairs = new Map();
  const key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  for (let i = 0; i < nas.length; i++) {
    const near = nas
      .map((m, j) => ({ j, d: haversineKm(nas[i].lon, nas[i].lat, m.lon, m.lat) }))
      .filter((o) => o.j !== i)
      .sort((a, b) => a.d - b.d);
    let k = 0;
    for (const o of near) {
      if (k >= 6) break;
      if (o.d > 2400 && k >= 2) break;
      if (o.d > 3600) break;
      pairs.set(key(i, o.j), { a: Math.min(i, o.j), b: Math.max(i, o.j), straight: o.d });
      k++;
    }
  }
  log.info(`${pairs.size} candidate pairs; searching least-cost paths`);
  const search = makeSearch(cost, kx, ky);
  const bySrc = new Map();
  for (const p of pairs.values()) {
    if (!bySrc.has(p.a)) bySrc.set(p.a, []);
    bySrc.get(p.a).push(p);
  }
  const edges = [];
  let rejectedSea = 0,
    rejectedWinding = 0;
  for (const [a, list] of bySrc) {
    const maxStraight = Math.max(...list.map((p) => p.straight));
    const r = search(
      cells[a],
      list.map((p) => cells[p.b]),
      maxStraight * 5 + 500,
    );
    for (const p of list) {
      const path = r.path(cells[p.b]);
      if (!path) continue;
      // sea crossing check
      let run = 0,
        maxRun = 0,
        total = 0,
        lenKm = 0;
      for (let k = 1; k < path.length; k++) {
        const u = path[k - 1],
          v = path[k];
        const uy = (u / W) | 0,
          vy = (v / W) | 0;
        let dx = (v % W) - (u % W);
        if (dx > W / 2) dx -= W;
        if (dx < -W / 2) dx += W;
        const step = Math.hypot(dx * 0.5 * (kx[uy] + kx[vy]), (vy - uy) * ky);
        lenKm += step;
        if (sea[v]) {
          run += step;
          total += step;
          maxRun = Math.max(maxRun, run);
        } else run = 0;
      }
      if (maxRun > MAX_SEA_RUN_KM || total > MAX_SEA_TOTAL_KM) {
        rejectedSea++;
        continue;
      }
      if (lenKm > p.straight * 2.6 + 150) {
        rejectedWinding++;
        continue;
      }
      edges.push({ ...p, cost: r.cost(cells[p.b]), path, lenKm, seaKm: total });
    }
  }
  log.info(`${edges.length} usable paths (${rejectedSea} rejected for open sea, ${rejectedWinding} too winding)`);

  // Minimum spanning forest (Kruskal on path cost).
  edges.sort((x, y) => x.cost - y.cost);
  const parent = nas.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const chosen = [];
  const adj = nas.map(() => []);
  for (const e of edges) {
    const ra = find(e.a),
      rb = find(e.b);
    if (ra === rb) continue;
    parent[ra] = rb;
    e.mst = true;
    chosen.push(e);
    adj[e.a].push([e.b, e.cost]);
    adj[e.b].push([e.a, e.cost]);
  }
  // Extra loops where the network detour is much longer than the direct Veio.
  const graphDist = (s, t) => {
    const d = new Map([[s, 0]]);
    const q = [[0, s]];
    while (q.length) {
      q.sort((x, y) => x[0] - y[0]);
      const [du, u] = q.shift();
      if (u === t) return du;
      if (du > (d.get(u) ?? Infinity)) continue;
      for (const [v, c] of adj[u]) {
        const nd = du + c;
        if (nd < (d.get(v) ?? Infinity)) {
          d.set(v, nd);
          q.push([nd, v]);
        }
      }
    }
    return Infinity;
  };
  let loops = 0;
  for (const e of edges) {
    if (e.mst) continue;
    if (e.lenKm > 1600) continue;
    if (adj[e.a].length >= 4 || adj[e.b].length >= 4) continue;
    const g = graphDist(e.a, e.b);
    if (g < 1.9 * e.cost) continue;
    chosen.push(e);
    adj[e.a].push([e.b, e.cost]);
    adj[e.b].push([e.a, e.cost]);
    loops++;
  }
  const isolated = nas.filter((_, i) => adj[i].length === 0).length;
  const comps = new Set(nas.map((_, i) => find(i))).size;
  log.info(`network: ${chosen.length} Veios (${chosen.length - loops} spanning + ${loops} loops), ${comps} components, ${isolated} isolated Nascentes`);

  // Geometry: cell centres → unwrapped lon/lat, staircase removal, Chaikin, simplification.
  const veios = [];
  let pts = 0;
  for (const e of chosen) {
    const A = nas[e.a],
      B = nas[e.b];
    let line = e.path.map((c) => [lonOfCol(c % W, W), latOfRow((c / W) | 0, H)]);
    // unwrap longitudes so the polyline is continuous (may exceed ±180 near the antimeridian)
    for (let k = 1; k < line.length; k++) {
      while (line[k][0] - line[k - 1][0] > 180) line[k][0] -= 360;
      while (line[k][0] - line[k - 1][0] < -180) line[k][0] += 360;
    }
    // exact endpoints (A in its own frame; B shifted to the unwrapped frame)
    line[0] = [A.lon, A.lat];
    let bl = B.lon;
    const last = line[line.length - 1][0];
    while (bl - last > 180) bl -= 360;
    while (bl - last < -180) bl += 360;
    line[line.length - 1] = [bl, B.lat];
    line = simplifyDP(line, 0.12);
    line = meander(line, e.a * 7919 + e.b * 104729);
    line = chaikin(line, 3);
    line = simplifyDP(line, 0.01);
    const avgP = (A.power + B.power) / 2;
    const strength = clamp((e.mst ? 0.5 : 0.28) + 0.45 * avgP - Math.min(0.15, e.lenKm / 12000), 0.15, 1);
    pts += line.length;
    veios.push({
      a: A.id,
      b: B.id,
      strength: Math.round(strength * 1000) / 1000,
      points: line.map(([x, y]) => [round3(x), round3(y)]),
    });
  }
  veios.sort((x, y) => y.strength - x.strength);
  fs.writeFileSync(out("veios.json"), JSON.stringify(veios));
  log.info(`veios.json: ${veios.length} Veios, ${pts} points, ${(fs.statSync(out("veios.json")).size / 1e3).toFixed(0)} KB`);
}
