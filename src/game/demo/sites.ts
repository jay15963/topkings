/**
 * Fallback Nascente sites for the M0 demo, used only for a Nascente type the baked world does
 * not provide (e.g. while the bake is still in progress). Coordinates are geographic facts
 * (volcanoes, confluences, peaks, rifts, aurora belt, impact craters); names are never shown —
 * every on-screen name is procedural (core/names.ts).
 */
import type { Nascente, NascenteType } from "../core/types";

const RAW: Record<NascenteType, Array<[lon: number, lat: number, power: number]>> = {
  fornalha: [
    [15.0, 37.75, 0.9], [37.36, -3.07, 0.85], [138.73, 35.36, 0.8], [-98.62, 19.02, 0.75], [-19.67, 63.98, 0.7],
    [105.42, -6.1, 0.8], [-155.61, 19.48, 0.9], [-78.44, -0.68, 0.7], [40.67, 13.6, 0.65], [160.64, 56.06, 0.75],
    [110.44, -7.54, 0.6], [-71.93, -39.42, 0.6], [29.25, -1.52, 0.7], [14.43, 40.82, 0.6],
  ],
  encontro: [
    [-59.9, -3.13, 0.95], [32.53, 15.63, 0.9], [-90.12, 38.81, 0.8], [81.88, 25.42, 0.85], [20.45, 44.82, 0.6],
    [7.6, 50.36, 0.5], [-58.6, -27.3, 0.65], [114.3, 30.6, 0.8], [17.6, -0.6, 0.75], [69.0, 61.0, 0.6],
  ],
  agulha: [
    [86.92, 27.99, 1.0], [-70.01, -32.65, 0.85], [-151.01, 63.07, 0.75], [6.86, 45.83, 0.7], [42.44, 43.35, 0.65],
    [76.51, 35.88, 0.9], [137.16, -4.08, 0.6], [-78.82, -1.47, 0.7], [52.11, 35.95, 0.6], [-7.92, 31.06, 0.5],
  ],
  fenda: [
    [108.0, 53.5, 0.95], [35.5, 31.5, 0.8], [36.1, 3.6, 0.85], [29.6, -6.0, 0.75], [41.5, 12.5, 0.8],
    [-106.5, 34.5, 0.5], [8.0, 48.5, 0.45], [-21.1, 64.25, 0.6],
  ],
  veu: [
    [19.0, 69.6, 0.9], [-114.4, 62.5, 0.85], [-147.7, 64.8, 0.8], [33.1, 68.97, 0.7], [20.2, 67.85, 0.7],
    [129.7, 66.0, 0.75], [-95.0, 66.0, 0.8], [-45.0, 64.0, 0.7],
  ],
  cicatriz: [
    [-89.5, 21.3, 1.0], [27.5, -27.0, 0.9], [-81.18, 46.6, 0.8], [111.0, 71.7, 0.85], [-68.7, 51.38, 0.75],
    [135.45, -32.02, 0.6], [-111.02, 35.03, 0.5], [65.0, 69.1, 0.6], [14.87, 61.03, 0.5],
  ],
};

export const FALLBACK_NASCENTES: Nascente[] = (() => {
  const out: Nascente[] = [];
  let id = 9000;
  for (const type of Object.keys(RAW) as NascenteType[]) {
    for (const [lon, lat, power] of RAW[type]) out.push({ id: id++, type, lon, lat, power });
  }
  return out;
})();

/** Open-ocean points (facts) where sea Rascunhos can be sighted. */
export const SEA_POINTS: Array<[lon: number, lat: number]> = [
  [-38, 42], [-20, -25], [75, -15], [-160, 35], [-120, -30], [64, 15], [88, 14], [155, -18], [2, 68],
  [-75, 15], [18, 35], [132, 18], [160, -40], [2, 0], [-140, 10], [50, -35], [-30, 10], [170, 45],
];

/** Great steppes and plains (facts) for nomad / drought flavour. */
export const STEPPE_POINTS: Array<[lon: number, lat: number]> = [
  [68, 48], [105, 46], [38, 47], [-62, -36], [-100, 42], [55, 43], [24, -22], [135, -25],
];
