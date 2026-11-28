// Every external input of the bake, with licence/credit metadata (copied into manifest.credits).
import { raw } from "./lib/paths.mjs";
import { download, pool } from "./lib/fetch.mjs";
import { validateNetcdf3 } from "./lib/netcdf3.mjs";
import { log } from "./lib/log.mjs";

const NE_BASE = "https://naciscdn.org/naturalearth/10m/physical";
export const NE_LAYERS = [
  "ne_10m_land",
  "ne_10m_minor_islands",
  "ne_10m_lakes",
  "ne_10m_lakes_europe",
  "ne_10m_lakes_north_america",
  "ne_10m_glaciated_areas",
  "ne_10m_antarctic_ice_shelves_polys",
  "ne_10m_rivers_lake_centerlines_scale_rank",
  "ne_10m_rivers_europe",
  "ne_10m_rivers_north_america",
];
export const neZip = (layer) => raw("naturalearth", `${layer}.zip`);

// ETOPO 2022 (15 arc-second) through NOAA CoastWatch ERDDAP, subsampled with stride 8 (= 2 arc-minutes,
// 10800 × 5400 samples), fetched as 12 latitude bands of NetCDF-3 (~19 MB each).
const ERDDAP = "https://coastwatch.pfeg.noaa.gov/erddap/griddap";
export const ETOPO = {
  dataset: "ETOPO_2022_v1_15s",
  stride: 8,
  offset: 4,
  nLat: 43200,
  nLon: 86400,
  bands: 12,
};
ETOPO.rows = ETOPO.nLat / ETOPO.stride; // 5400
ETOPO.cols = ETOPO.nLon / ETOPO.stride; // 10800
ETOPO.rowsPerBand = ETOPO.rows / ETOPO.bands; // 450
export const etopoBand = (b) => raw("etopo2022", `z_s${ETOPO.stride}_band${String(b).padStart(2, "0")}.nc`);
function etopoUrl(b) {
  const { stride, offset, rowsPerBand, nLon } = ETOPO;
  const i0 = offset + stride * rowsPerBand * b;
  const i1 = offset + stride * (rowsPerBand * (b + 1) - 1);
  const j0 = offset;
  const j1 = nLon - stride + offset;
  const q = `z[${i0}:${stride}:${i1}][${j0}:${stride}:${j1}]`;
  return `${ERDDAP}/${ETOPO.dataset}.nc?${encodeURIComponent(q).replace(/%3A/g, ":")}`;
}

// NOAA PSL climatologies (1991–2020 long-term monthly means) through THREDDS NCSS as NetCDF-3.
// PSL's server truncates responses after ~10 MB, so each is fetched as 4 latitude bands and merged by lat.
const PSL = "https://psl.noaa.gov/thredds/ncss/grid/Datasets";
export const PSL_BANDS = [
  [90, 45],
  [45, 0],
  [0, -45],
  [-45, -90],
];
const pslUrl = (p, v, [n, sth]) => `${PSL}/${p}?var=${v}&accept=netcdf3&temporal=all&north=${n}&south=${sth}&west=0&east=359.99`;
const pslSet = (p, v, name) => ({
  variable: v,
  parts: PSL_BANDS.map((b, i) => ({ url: pslUrl(p, v, b), file: raw("psl", `${name}_b${i}.nc`) })),
});
export const CLIMATE = {
  airLand: pslSet("ghcncams/Derived/air.mon.ltm.1991-2020.nc", "air", "ghcncams_air.ltm.1991-2020"),
  precipLand: pslSet("precl/0.5deg/precip.mon.ltm.0.5x0.5.1991-2020.nc", "precip", "precl_precip.ltm.1991-2020"),
  sst: pslSet("noaa.oisst.v2/sst.ltm.1991-2020.nc", "sst", "oisst_sst.ltm.1991-2020"),
  icec: pslSet("noaa.oisst.v2/icec.ltm.1991-2020.nc", "icec", "oisst_icec.ltm.1991-2020"),
};

export const KOPPEN = {
  url: "https://ndownloader.figshare.com/files/12407516",
  md5: "69594689d3cdd8323a0f74ce658125a1",
  file: raw("koppen", "Beck_KG_V1.zip"),
  member: "Beck_KG_V1_present_0p083.tif",
};

export const CREDITS = [
  {
    id: "naturalearth",
    source: "Natural Earth — 1:10m physical vectors (land, minor islands, lakes + regional supplements, glaciated areas, Antarctic ice shelves, rivers + lake centerlines with scale rank + regional supplements)",
    license: "Public domain",
    url: "https://www.naturalearthdata.com/",
    citation: "Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.",
    usedFor: ["masks.webp", "coast_sdf.webp", "rivers.json", "landmask_small.png", "nascentes.json (encontro)"],
  },
  {
    id: "etopo2022",
    source: "NOAA NCEI ETOPO 2022 15 arc-second Global Relief Model (ice surface), subsampled to 2 arc-minutes via NOAA CoastWatch ERDDAP (dataset ETOPO_2022_v1_15s)",
    license: "Public domain (U.S. Government work; NOAA)",
    url: "https://www.ncei.noaa.gov/products/etopo-global-relief-model",
    citation:
      "NOAA National Centers for Environmental Information. 2022: ETOPO 2022 15 Arc-Second Global Relief Model. NOAA National Centers for Environmental Information. https://doi.org/10.25921/fd45-gt74",
    usedFor: ["elevation.webp", "relief.webp", "elevation_small.png", "nascentes.json (agulha)", "veios.json"],
  },
  {
    id: "koppen",
    source: "Köppen-Geiger climate classification, present day (1980–2016), 0.0833° — Beck et al. (2018), Beck_KG_V1",
    license: "CC BY 4.0",
    url: "https://doi.org/10.6084/m9.figshare.6396959",
    citation:
      "Beck, H.E., N.E. Zimmermann, T.R. McVicar, N. Vergopolan, A. Berg, E.F. Wood: Present and future Köppen-Geiger climate classification maps at 1-km resolution, Scientific Data 5:180214, doi:10.1038/sdata.2018.214 (2018).",
    usedFor: ["koppen.png", "climate.webp (moisture blend)"],
  },
  {
    id: "ghcn_cams",
    source: "GHCN_CAMS Gridded 2 m Temperature (Land), 0.5°, monthly long-term mean 1991–2020 — NOAA PSL",
    license: "Public domain (NOAA); please cite",
    url: "https://psl.noaa.gov/data/gridded/data.ghcncams.html",
    citation:
      "Fan, Y., and H. van den Dool (2008), A global monthly land surface air temperature analysis for 1948-present, J. Geophys. Res., 113, D01103, doi:10.1029/2007JD008470. Data provided by the NOAA PSL, Boulder, Colorado, USA, https://psl.noaa.gov",
    usedFor: ["climate.webp", "snow.png"],
  },
  {
    id: "precl",
    source: "NOAA's PRECipitation REConstruction over Land (PREC/L), 0.5°, monthly long-term mean 1991–2020 — NOAA PSL",
    license: "Public domain (NOAA); please cite",
    url: "https://psl.noaa.gov/data/gridded/data.precl.html",
    citation:
      "Chen, M., P. Xie, J. E. Janowiak, and P. A. Arkin, 2002: Global Land Precipitation: A 50-yr Monthly Analysis Based on Gauge Observations, J. of Hydrometeorology, 3, 249-266. Data provided by the NOAA PSL, Boulder, Colorado, USA, https://psl.noaa.gov",
    usedFor: ["climate.webp (moisture)"],
  },
  {
    id: "oisst",
    source: "NOAA OI SST V2 — monthly long-term means 1991–2020 of sea surface temperature and sea-ice concentration, 1° — NOAA PSL",
    license: "Public domain (NOAA); please cite",
    url: "https://psl.noaa.gov/data/gridded/data.noaa.oisst.v2.html",
    citation:
      "Reynolds, R.W., N.A. Rayner, T.M. Smith, D.C. Stokes, and W. Wang, 2002: An Improved In Situ and Satellite SST Analysis for Climate. J. Climate, 15, 1609-1625. Data provided by the NOAA PSL, Boulder, Colorado, USA, https://psl.noaa.gov",
    usedFor: ["ocean.png", "snow.png (sea-ice bits)"],
  },
  {
    id: "volcanoes",
    source: "Coordinates of prominent volcanoes (geographic facts, curated; cross-checked against the Smithsonian Global Volcanism Program catalogue)",
    license: "Facts (not copyrightable); curated list by the TopKings bake",
    url: "https://volcano.si.edu/",
    citation: "Global Volcanism Program, Smithsonian Institution (reference for coordinates).",
    usedFor: ["nascentes.json (fornalha)"],
  },
  {
    id: "craters",
    source: "Coordinates and diameters of large confirmed impact structures (geographic facts, curated; reference: Earth Impact Database)",
    license: "Facts (not copyrightable); curated list by the TopKings bake",
    url: "http://www.passc.net/EarthImpactDatabase/",
    citation: "Earth Impact Database, Planetary and Space Science Centre, University of New Brunswick (reference for coordinates).",
    usedFor: ["nascentes.json (cicatriz)"],
  },
];

/** Download everything (idempotent). */
export async function fetchAll() {
  log.step("fetch: Natural Earth");
  await pool(NE_LAYERS, 4, (l) => download(`${NE_BASE}/${l}.zip`, neZip(l), { minBytes: 10000 }));

  log.step("fetch: NOAA PSL climatologies");
  const parts = Object.values(CLIMATE).flatMap((c) => c.parts);
  await pool(parts, 2, (c) =>
    download(c.url, c.file, { minBytes: 100000, validate: validateNetcdf3, timeoutMs: 5 * 60 * 1000 }),
  );

  log.step("fetch: Köppen-Geiger (Beck et al. 2018)");
  await download(KOPPEN.url, KOPPEN.file, { minBytes: 1e6, md5: KOPPEN.md5 });

  log.step(`fetch: ETOPO 2022 (${ETOPO.cols}×${ETOPO.rows}, ${ETOPO.bands} bands)`);
  const bands = Array.from({ length: ETOPO.bands }, (_, b) => b);
  await pool(bands, 3, (b) =>
    download(etopoUrl(b), etopoBand(b), { minBytes: 1e6, validate: validateNetcdf3, timeoutMs: 20 * 60 * 1000 }),
  );
}
