/**
 * M5 Teia selftest: node --import ./scripts/sim/register.mjs src/game/sim/economy/selftest-freight.ts
 * The shared freight formula (monotonic, superlinear, national ×4 with a per-line minimum) and the
 * build-goods sourcing order (own → same Feira → other Feiras only with "Usar estoque nacional").
 * Node-only; never bundled.
 */
import { freightCost, freightPerUnit, freightSelfCheck } from "./freight";

const errs = freightSelfCheck();
for (const km of [100, 300, 1000, 2000, 4000]) console.log(`  ${km} km: ${freightPerUnit(km).toFixed(3)} moedas/unid · 10 unid ${freightCost(10, km).toFixed(2)}`);
for (const e of errs) console.log(`  FALHA ${e}`);
console.log(errs.length ? `\n${errs.length} FALHA(S)` : "\nselftest-freight OK");
if (errs.length) process.exitCode = 1;
