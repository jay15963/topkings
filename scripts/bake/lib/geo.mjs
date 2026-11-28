// Small geodesy & polyline helpers (degrees in, km out).
const R_KM = 6371.0088;
const RAD = Math.PI / 180;

export function haversineKm(lon1, lat1, lon2, lat2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Douglas–Peucker on [lon,lat] points with tolerance in degrees (x scaled by cos(lat) locally). */
export function simplifyDP(pts, tolDeg) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  const tol2 = tolDeg * tolDeg;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const k = Math.cos(((ay + by) / 2) * RAD);
    const dx = (bx - ax) * k;
    const dy = by - ay;
    const L2 = dx * dx + dy * dy;
    let best = -1;
    let bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = (pts[i][0] - ax) * k;
      const py = pts[i][1] - ay;
      let d2;
      if (L2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / L2));
        const ex = px - t * dx;
        const ey = py - t * dy;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > bestD) {
        bestD = d2;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Chaikin corner cutting (keeps endpoints). */
export function chaikin(pts, iterations = 2) {
  let p = pts;
  for (let it = 0; it < iterations; it++) {
    if (p.length < 3) return p;
    const q = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const [x0, y0] = p[i];
      const [x1, y1] = p[i + 1];
      q.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
      q.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}

/** Split a polyline wherever consecutive points jump across the antimeridian. */
export function splitAntimeridian(pts) {
  const parts = [];
  let cur = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    if (Math.abs(x1 - x0) > 180) {
      // interpolate the crossing latitude and close both parts on the seam
      const x1u = x1 + (x0 > 0 ? 360 : -360);
      const edge = x0 > 0 ? 180 : -180;
      const t = (edge - x0) / (x1u - x0);
      const yc = y0 + t * (y1 - y0);
      cur.push([edge, yc]);
      parts.push(cur);
      cur = [[-edge, yc], pts[i]];
    } else cur.push(pts[i]);
  }
  parts.push(cur);
  return parts.filter((p) => p.length >= 2);
}

export const round3 = (v) => Math.round(v * 1000) / 1000;
