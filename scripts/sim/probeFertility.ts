/**
 * sim-world probe: prints fertility / terrain / river along a few great river valleys.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeFertility.ts
 */
import { loadSimGrid } from "../../src/game/sim/world";
import { SIM_W, SIM_H } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";

const g = await loadSimGrid(fsDataSource());
const cell = (lon: number, lat: number) =>
  Math.floor(((90 - lat) / 180) * SIM_H) * SIM_W + (Math.floor(((lon + 180) / 360) * SIM_W) % SIM_W);
const pts: [string, number, number][] = [
  ["Nile delta", 31.0, 30.8], ["Nile Cairo", 31.25, 30.0], ["Nile Asyut", 31.2, 27.2], ["Nile Luxor", 32.6, 25.7],
  ["Nile Aswan", 32.9, 24.1], ["Nile Khartoum", 32.5, 15.6], ["Sahara", 25, 25], ["Tigris Baghdad", 44.4, 33.3],
  ["Euphrates S", 46.0, 31.0], ["Indus Sindh", 68.3, 26.0], ["Yellow R", 114.0, 34.8], ["Ganges", 82.0, 25.5],
  ["Paris basin", 2.3, 48.8], ["Po valley", 10.0, 45.1], ["Amu Darya", 60.5, 41.5],
];
const r = g as unknown as Record<string, ArrayLike<number>>;
for (const [n, lon, lat] of pts) {
  const c = cell(lon, lat);
  // best fertility within 2 cells (valleys are narrow)
  let best = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) best = Math.max(best, g.fertility[c + dy * SIM_W + dx]);
  console.log(`${n.padEnd(16)} fert=${g.fertility[c].toFixed(2)} best5x5=${best.toFixed(2)} terr=${g.terrain[c]} river=${r.river?.[c] ?? "?"} moist=${r.moisture?.[c] ?? "?"} temp=${r.tempC?.[c] ?? "?"} play=${g.playable[c]} ermo=${g.ermo[c]} kp=${g.koppen[c]} n1=[${[-1,1,-SIM_W,SIM_W].map((o)=>g.fertility[c+o].toFixed(2)).join(",")}]`);
}
