/**
 * navy-path probe: sea grid build time, sample routes (Mediterranean, around Africa, Atlantic), zones.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeSeaPath.ts
 */
import { Simulation } from "../../src/game/sim/Simulation";
import { SeaRouter, SK_COAST, SK_OPEN, SK_RIVER } from "../../src/game/sim/war/seaPath";
import { fsDataSource } from "./fsSource";

const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource() });
const grid = sim.grid;
const t0 = performance.now();
const r = new SeaRouter(grid, { owner: sim.field.owner });
console.log("build ms", (performance.now() - t0).toFixed(1));
let nc = 0, no = 0, nr = 0, na = 0, nz = 0;
for (let c = 0; c < r.st.kind.length; c++) {
  const k = r.st.kind[c];
  if (k === SK_COAST) nc++;
  else if (k === SK_OPEN) no++;
  else if (k === SK_RIVER) nr++;
  if (r.st.access[c] === 1) na++;
  if (r.st.anchor[c] >= 0 && r.st.kind[c]) nz++;
}
console.log({ coast: nc, open: no, river: nr, coastalSites: na, zoneCells: nz });
const pts: [string, number, number, number, number][] = [
  ["Athens->Alexandria", 23.6, 37.9, 29.9, 31.2],
  ["Gibraltar->Tyre", -5.6, 36.0, 35.2, 33.3],
  ["Lisbon->Mumbai (Africa)", -9.2, 38.7, 72.8, 18.9],
  ["Lisbon->NewYork", -9.2, 38.7, -74.0, 40.6],
  ["Nile delta (river) ->Crete", 31.2, 30.3, 25.1, 35.4],
  ["Japan->Korea", 135.2, 34.6, 129.0, 35.1],
  ["Pacific wrap Tokyo->SF", 139.7, 35.6, -122.4, 37.8],
  ["Inland Madrid", -3.7, 40.4, 2.2, 41.4],
];
for (const [n, a, b, c, d] of pts) {
  for (const opts of [{}, { river: true }, { coastOnly: true }]) {
    const t = performance.now();
    const res = r.route({ lon: a, lat: b }, { lon: c, lat: d }, opts);
    const ms = performance.now() - t;
    const t2 = performance.now();
    r.route({ lon: a, lat: b }, { lon: c, lat: d }, opts);
    const ms2 = performance.now() - t2;
    console.log(n.padEnd(28), JSON.stringify(opts).padEnd(18), res.ok, res.reason, "km", res.km, "open", res.openKm, "river", res.riverKm, "wp", res.waypoints.length, "work", res.work, ms.toFixed(1) + "ms", "cached", ms2.toFixed(2) + "ms");
  }
}
console.log("coastal Athens", r.isCoastalSite(23.7, 37.95), "Madrid", r.isCoastalSite(-3.7, 40.4), "Cairo", r.hasSeaAccess({ lon: 31.2, lat: 30.0 }), "Rome", r.hasSeaAccess({ lon: 12.5, lat: 41.9 }));
// Zones: close everything (mayEnter false) for polity 9999 and route along a coast.
const sea = r.route({ lon: 23.6, lat: 37.9 }, { lon: 29.9, lat: 31.2 }, { polity: 65000, mayEnter: () => false });
console.log("closed test", sea.ok, sea.reason, sea.blockedBy, "work", sea.work);
// Fake owners: realm 7 owns Crete's coast (around 24-26E, 35-35.7N); realm 8 owns the Nile delta coast.
const fake = new Uint16Array(sim.field.owner.length);
for (let c = 0; c < fake.length; c++) {
  const lon = -180 + ((c % 1024) + 0.5) * (360 / 1024);
  const lat = 90 - (Math.floor(c / 1024) + 0.5) * (180 / 512);
  if (lon > 23 && lon < 27 && lat > 34.8 && lat < 35.9) fake[c] = 7;
  if (lon > 29 && lon < 33 && lat > 30 && lat < 31.8) fake[c] = 8;
}
const may = (_p: number, o: number) => o !== 7 && o !== 8;
for (const [n, a, b, c, d] of [["Athens->Rhodes (around Crete?)", 23.6, 37.9, 28.2, 36.4], ["Athens->Alexandria (closed goal)", 23.6, 37.9, 29.9, 31.2], ["Libya->Cyprus past Crete", 20.0, 32.5, 33.0, 34.6]] as [string, number, number, number, number][]) {
  const res = r.route({ lon: a, lat: b }, { lon: c, lat: d }, { polity: 3, owner: fake, mayEnter: may });
  const free = r.route({ lon: a, lat: b }, { lon: c, lat: d }, {});
  console.log(n.padEnd(34), res.ok, res.reason, res.blockedBy, "km", res.km, "vs free", free.km, "work", res.work);
}
console.log("closedZoneAt Crete", r.closedZoneAt(3, 25, 35.0, { owner: fake, mayEnter: may }), "stats", r.stats());
for (let c = 0; c < fake.length; c++) {
  const lon = -180 + ((c % 1024) + 0.5) * (360 / 1024);
  const lat = 90 - (Math.floor(c / 1024) + 0.5) * (180 / 512);
  if (lon > -7 && lon < -3 && lat > 34.5 && lat < 37.5) fake[c] = 9;
}
const g2 = r.route({ lon: 35.2, lat: 33.3 }, { lon: -9.2, lat: 38.7 }, { polity: 3, owner: fake, mayEnter: (_p, o) => o !== 9 });
console.log("Tyre->Lisbon with Gibraltar closed", g2.ok, g2.reason, g2.blockedBy, "work", g2.work);
const g3 = r.route({ lon: 35.2, lat: 33.3 }, { lon: -9.2, lat: 38.7 }, { polity: 3, owner: fake, mayEnter: () => true });
console.log("same, allowed", g3.ok, g3.km, "closedAt sea off Crete", r.closedZoneAt(3, 25, 34.7, { owner: fake, mayEnter: may }));
const ac = simCell(23.65, 37.94);
console.log("Athens coastKm", grid.coastKm[ac], "land", grid.land[ac], "access", r.st.access[ac], "Piraeus", r.isCoastalSite(23.63, 37.94));
function simCell(lon: number, lat: number) { return Math.floor(((90 - lat) / 180) * 512) * 1024 + Math.floor(((lon + 180) / 360) * 1024); }
import { navyPathHooks, seaRouter } from "../../src/game/sim/war/seaPath";
const hk = navyPathHooks(r, () => -1);
const sp = hk.seaPath(0, "gale", 23.6, 37.9, 29.9, 31.2);
console.log("hook gale", typeof sp === "object" && sp ? sp.lon.length + " pts last " + sp.lon[sp.lon.length - 1] + "," + sp.lat[sp.lat.length - 1] : sp, "rowboat", JSON.stringify(hk.seaPath(0, "barcoRemo", 23.6, 37.9, 29.9, 31.2))?.slice(0, 80));
console.log("installed router", !!seaRouter(), seaRouter()?.stats());
