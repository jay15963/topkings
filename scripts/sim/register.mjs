// Node ESM resolve hook for the headless harness: lets `node scripts/sim/run.ts` load the game's
// TypeScript sources unchanged (extensionless and directory imports, as the bundler resolves them).
// Node ≥ 22.18 / 24 strips erasable TS types natively; no tsx/ts-node needed.
import { register } from "node:module";

register("./resolve-hooks.mjs", import.meta.url);
