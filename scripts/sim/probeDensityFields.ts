/** Old World cluster fields probe: density/rugged at sample places + where the 4000 a.S. bands start.
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeDensityFields.ts */
import { Simulation } from "../../src/game/sim/Simulation";
import { computeDensityFields } from "../../src/game/sim/society/density";
import { simCellOf, SETTLEMENT_FLAG } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";
const sim = await Simulation.create({ seed: "A7F3", source: fsDataSource() });
const f = computeDensityFields(sim.grid);
for (const [n, lo, la] of [["Athens",23.7,38],["Rome",12.5,41.9],["Paris",2.3,48.8],["Berlin",13.4,52.5],["London",-0.1,51.5],["Oslo",10.7,59.9],["Alps",9,46.5],["Baghdad",44.4,33.3],["Cairo",31.2,30],["Luxor",32.6,25.7],["Delhi",77,28.6],["Xian",108.9,34.3],["Kansas",-98,38],["Congo",20,0],["Moscow",37.6,55.7],["Sahara",10,25]] as [string,number,number][]) {
  const c = simCellOf(lo, la);
  console.log(n.padEnd(8), "dens", f.density[c].toFixed(2), "rug", f.rugged[c].toFixed(2), "fert", sim.grid.fertility[c].toFixed(2));
}
const s = sim.buildSnapshot(null, { fog: false }).settlements;
const box = (a:number,b:number,c:number,d:number)=>{let n=0;for(let i=0;i<s.count;i++)if(s.lon[i]>=a&&s.lon[i]<=b&&s.lat[i]>=c&&s.lat[i]<=d)n++;return n;};
console.log("bands", s.count, "Eur", box(-11,40,35,71), "ME", box(25,63,12,42), "NAf", box(-17,35,15,37), "Nile", box(29.5,33.5,22,31.6), "India", box(63,93,5,37), "China", box(97,125,18,45));
void SETTLEMENT_FLAG;
{
  const g = sim.grid;
  for (const [n, lo, la] of [["Alps",9,46.5],["Pyrenees",0.5,42.7],["Zagros",47,34],["Norway",7,61.5],["Athens",23.7,38],["Paris",2.3,48.8],["Tibet",88,31],["Andes",-70,-20]] as [string,number,number][]) {
    const c = simCellOf(lo, la);
    console.log(n, "slope°", (g.slope[c] / 4).toFixed(2), "cost", g.cost[c], "elev", g.elevM[c], "land", g.land[c]);
  }
}
