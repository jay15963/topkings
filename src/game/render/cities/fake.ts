/**
 * Dev-only fake sim data for render-world2 (cities, fog, sky, Rascunhos) while the real worker is a
 * stub. Enabled with `?w2fake=1` (static showcase) or `?w2fake=grow` (a showcase town climbs one
 * stage every few seconds). Never used when the URL has no w2fake; production never reads it.
 * Render-side only: it may use wall time freely (it is not simulation).
 */
import type { RascunhoInfo, RGB, SettlementBlock } from "../../sim/types";
import { SETTLEMENT_FLAG, SETTLEMENT_STYLES } from "../../sim/types";

export type FakeMode = "static" | "grow" | null;

let cached: FakeMode | undefined;
/** ?w2fake=1 → "static", ?w2fake=grow → "grow", otherwise null. */
export function fakeMode(): FakeMode {
  if (cached !== undefined) return cached;
  cached = null;
  if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
    const v = new URLSearchParams(window.location.search).get("w2fake");
    if (v) cached = v === "grow" ? "grow" : "static";
  }
  return cached;
}

/** Optional numeric URL param (dev only). */
export function fakeParam(name: string): number | undefined {
  if (typeof window === "undefined" || process.env.NODE_ENV === "production") return undefined;
  const v = new URLSearchParams(window.location.search).get(name);
  return v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
}

const S = (s: string) => SETTLEMENT_STYLES.indexOf(s as (typeof SETTLEMENT_STYLES)[number]);

interface FakeSite {
  lon: number;
  lat: number;
  stage: number;
  polity: number;
  style: number;
  flags: number;
}

/** Hand-placed cradles: one cluster per style so every look is visible somewhere. */
const SITES: FakeSite[] = [
  // Nile delta, adobe: a full ladder of stages side by side
  { lon: 31.25, lat: 30.05, stage: 4, polity: 1, style: S("adobe"), flags: SETTLEMENT_FLAG.capital | SETTLEMENT_FLAG.temple | SETTLEMENT_FLAG.river },
  { lon: 31.05, lat: 29.62, stage: 3, polity: 1, style: S("adobe"), flags: SETTLEMENT_FLAG.temple | SETTLEMENT_FLAG.river },
  { lon: 30.78, lat: 30.32, stage: 2, polity: 1, style: S("adobe"), flags: SETTLEMENT_FLAG.temple },
  { lon: 31.62, lat: 30.38, stage: 1, polity: 1, style: S("adobe"), flags: 0 },
  { lon: 31.55, lat: 29.78, stage: 0, polity: 1, style: S("hide"), flags: SETTLEMENT_FLAG.mobile },
  { lon: 31.3, lat: 29.33, stage: 1, polity: 1, style: S("adobe"), flags: SETTLEMENT_FLAG.river },
  // Mesopotamia, adobe, another polity
  { lon: 44.4, lat: 33.1, stage: 4, polity: 2, style: S("adobe"), flags: SETTLEMENT_FLAG.capital | SETTLEMENT_FLAG.temple },
  { lon: 44.9, lat: 32.6, stage: 2, polity: 2, style: S("adobe"), flags: SETTLEMENT_FLAG.temple },
  { lon: 43.9, lat: 33.6, stage: 1, polity: 2, style: S("adobe"), flags: 0 },
  // Temperate timber (central Europe)
  { lon: 10.0, lat: 50.0, stage: 3, polity: 3, style: S("timber"), flags: SETTLEMENT_FLAG.temple | SETTLEMENT_FLAG.capital },
  { lon: 9.55, lat: 49.72, stage: 2, polity: 3, style: S("timber"), flags: 0 },
  { lon: 10.45, lat: 50.28, stage: 1, polity: 3, style: S("timber"), flags: 0 },
  { lon: 10.4, lat: 49.7, stage: 0, polity: 3, style: S("hide"), flags: SETTLEMENT_FLAG.mobile },
  // Wetland stilts (Mekong)
  { lon: 105.6, lat: 10.4, stage: 2, polity: 4, style: S("stilts"), flags: SETTLEMENT_FLAG.river },
  { lon: 105.9, lat: 10.15, stage: 1, polity: 4, style: S("stilts"), flags: 0 },
  // Mountain stone (Andes)
  { lon: -71.97, lat: -13.52, stage: 3, polity: 5, style: S("stone"), flags: SETTLEMENT_FLAG.temple | SETTLEMENT_FLAG.capital },
  { lon: -72.4, lat: -13.2, stage: 1, polity: 5, style: S("stone"), flags: 0 },
  // Reed (Mesopotamian marshes) and hide camps on the steppe
  { lon: 47.0, lat: 31.0, stage: 1, polity: 2, style: S("reed"), flags: 0 },
  { lon: 70.0, lat: 48.0, stage: 0, polity: 6, style: S("hide"), flags: SETTLEMENT_FLAG.mobile },
  { lon: 72.0, lat: 47.2, stage: 0, polity: 6, style: S("hide"), flags: SETTLEMENT_FLAG.mobile },
  // plan variety showcase: an Aegean harbour city, a river city on the Rhine, a herders' town in the
  // southern steppe, a hill town in the Apennines
  { lon: 23.66, lat: 37.95, stage: 4, polity: 5, style: S("stone"), flags: SETTLEMENT_FLAG.coastal | SETTLEMENT_FLAG.temple },
  { lon: 6.96, lat: 50.94, stage: 4, polity: 3, style: S("timber"), flags: SETTLEMENT_FLAG.river | SETTLEMENT_FLAG.temple },
  { lon: -69.2, lat: -45.5, stage: 3, polity: 6, style: S("hide"), flags: SETTLEMENT_FLAG.temple },
  { lon: 12.39, lat: 43.11, stage: 3, polity: 2, style: S("stone"), flags: SETTLEMENT_FLAG.temple },
];

export const FAKE_COLORS: Record<number, RGB> = {
  1: [196, 64, 58],
  2: [54, 108, 186],
  3: [70, 140, 82],
  4: [214, 150, 40],
  5: [128, 72, 160],
  6: [180, 96, 140],
};

const block: SettlementBlock = {
  count: SITES.length,
  id: new Uint32Array(SITES.length),
  lon: new Float32Array(SITES.length),
  lat: new Float32Array(SITES.length),
  stage: new Uint8Array(SITES.length),
  pop: new Float32Array(SITES.length),
  polityId: new Uint16Array(SITES.length),
  cultureId: new Uint16Array(SITES.length),
  style: new Uint8Array(SITES.length),
  flags: new Uint8Array(SITES.length),
  foundedDay: new Float64Array(SITES.length),
};

/**
 * The fake settlement block at wall time `t` seconds. In "grow" mode the Nile capital climbs from
 * camp to capital (one stage every 7 s) and the steppe camps wander.
 */
export function fakeSettlements(t: number, mode: FakeMode): SettlementBlock {
  SITES.forEach((s, i) => {
    block.id[i] = i + 1;
    let lon = s.lon;
    let lat = s.lat;
    let stage = s.stage;
    let flags = s.flags;
    if (s.flags & SETTLEMENT_FLAG.mobile) {
      // camps drift slowly along a loop (band migration)
      lon += 0.18 * Math.sin(t * 0.05 + i);
      lat += 0.1 * Math.cos(t * 0.04 + i * 2);
    }
    if (mode === "grow" && i === 0) {
      stage = Math.min(4, Math.floor(t / 7));
      flags |= SETTLEMENT_FLAG.grew;
    }
    block.lon[i] = lon;
    block.lat[i] = lat;
    block.stage[i] = stage;
    // ?w2fill=0..1: how far each town has grown inside its stage (lots fill in, suburbs line the roads)
    const P = [200, 1000, 5000, 20000, 80000, 200000];
    block.pop[i] = P[stage] + (fakeParam("w2fill") ?? 0.5) * (P[stage + 1] - P[stage]);
    block.polityId[i] = s.polity;
    block.cultureId[i] = s.polity;
    block.style[i] = s.style;
    block.flags[i] = flags;
    block.foundedDay[i] = 0;
  });
  return block;
}

/** Fake Rascunhos fixed in the four Ermos. */
export const FAKE_RASCUNHOS: RascunhoInfo[] = [
  { id: 1, kind: "serpe", name: "Oshera, a Serpe-Abissal", lon: -62.0, lat: -4.0, ermoId: 1, headingDeg: 30, sizeKm: 40 },
  { id: 2, kind: "colosso", name: "Durum, o Colosso de Basalto", lon: 22.0, lat: 0.5, ermoId: 2, headingDeg: 200, sizeKm: 30 },
  { id: 3, kind: "vurme", name: "Kael, o Vurme Ígneo", lon: 12.0, lat: 23.0, ermoId: 3, headingDeg: 110, sizeKm: 36 },
  { id: 4, kind: "lobos", name: "Vessir, os Lobos-Tormenta", lon: 100.0, lat: 62.0, ermoId: 4, headingDeg: 300, sizeKm: 32 },
  { id: 5, kind: "ilhamar", name: "Thalo, a Ilhamar", lon: -60.5, lat: -3.2, ermoId: 1, headingDeg: 80, sizeKm: 38 },
];

/** Fake explored mask: a disc around the Nile that widens over time (bleeding edge). */
export function fakeFog(t: number, out: Uint8Array, W: number, H: number): void {
  // ?w2fog=0: everything explored (inspect towns anywhere with the fake data)
  if (fakeParam("w2fog") === 0) {
    out.fill(255);
    return;
  }
  const cLon = 31;
  const cLat = 29;
  const rad = 9 + 6 * (0.5 + 0.5 * Math.sin(t * 0.35));
  for (let y = 0; y < H; y++) {
    const lat = 90 - ((y + 0.5) * 180) / H;
    for (let x = 0; x < W; x++) {
      const lon = ((x + 0.5) * 360) / W - 180;
      const dl = (lon - cLon) * Math.cos((lat * Math.PI) / 180);
      const d = Math.hypot(dl, lat - cLat);
      // a second explored lobe up the Levant
      const d2 = Math.hypot((lon - 36) * 0.85, lat - 34) * 1.3;
      out[y * W + x] = Math.min(d, d2) < rad ? 255 : 0;
    }
  }
}
