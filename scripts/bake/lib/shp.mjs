// Read shapefiles straight out of Natural Earth zips.
import AdmZip from "adm-zip";
import * as shapefile from "shapefile";

/** Returns GeoJSON features of the first .shp in the zip (or the one whose basename matches). */
export async function readShpZip(zipFile, match) {
  const zip = new AdmZip(zipFile);
  const entries = zip.getEntries();
  const shpE = entries.find((e) => e.entryName.endsWith(".shp") && (!match || e.entryName.includes(match)));
  if (!shpE) throw new Error(`${zipFile}: no .shp`);
  const base = shpE.entryName.slice(0, -4);
  const dbfE = entries.find((e) => e.entryName === `${base}.dbf`);
  const toAB = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  const src = await shapefile.open(toAB(shpE.getData()), dbfE ? toAB(dbfE.getData()) : undefined, {
    encoding: "utf-8",
  });
  const feats = [];
  for (;;) {
    const r = await src.read();
    if (r.done) break;
    if (r.value && r.value.geometry) feats.push(r.value);
  }
  return feats;
}

/** Iterate polygons (arrays of rings) of Polygon/MultiPolygon features. */
export function* polygonsOf(features) {
  for (const f of features) {
    const g = f.geometry;
    if (g.type === "Polygon") yield { rings: g.coordinates, props: f.properties };
    else if (g.type === "MultiPolygon") for (const p of g.coordinates) yield { rings: p, props: f.properties };
  }
}

/** Iterate line strings of LineString/MultiLineString features. */
export function* linesOf(features) {
  for (const f of features) {
    const g = f.geometry;
    if (g.type === "LineString") yield { coords: g.coordinates, props: f.properties };
    else if (g.type === "MultiLineString") for (const l of g.coordinates) yield { coords: l, props: f.properties };
  }
}
