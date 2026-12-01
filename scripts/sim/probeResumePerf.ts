/**
 * Resume perf probe: is a RESTORED world slower than the same world reached by simulation?
 * Mode "fresh": bot run to the checkpoint day, then times (and CPU-profiles) the next --years.
 * Mode "restore": loads the checkpoint file (run.ts --ckpt-out), then times the same window.
 * --fastshape: restore through a patched GraphReader (fast-mode objects, packed arrays) to measure the fix.
 *
 *   node --import ./scripts/sim/register.mjs scripts/sim/probeResumePerf.ts --ckpt FILE --mode fresh|restore [--years 50] [--prof OUT.cpuprofile] [--fastshape]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { Simulation } from "../../src/game/sim/Simulation";
import type { SimCheckpoint } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";
import { GraphReader } from "../../src/game/sim/society/codec";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const mode = arg("mode", "restore");
const years = Number(arg("years", "50"));
const profOut = arg("prof", "");
const j = JSON.parse(readFileSync(arg("ckpt", ""), "utf8")) as Omit<SimCheckpoint, "state"> & { stateB64: string };
const b = Buffer.from(j.stateB64, "base64");
const { stateB64, ...rest } = j;
void stateB64;
const cp: SimCheckpoint = { ...rest, state: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer };
const now = () => performance.now();

// --fastshape: test patch of the society GraphReader (sim-war's file is NOT edited): objects are
// cloned from one fast template per shape and arrays are pushed (PACKED), instead of `{}` + keyed
// stores (dictionary mode past ~16 props) and `new Array(n)` (HOLEY).
if (args.includes("--fastshape")) {
  type Dec = { u8(): number; i32(): number; f64(): number; str(): string; bytesInto(u: Uint8Array): void };
  type G = { r: Dec; objs: unknown[]; strs: string[]; shapes: string[][]; tpls?: object[]; value(): unknown };
  const makeTyped = (kind: number, n: number) =>
    kind === 1 ? new Uint8Array(n) : kind === 2 ? new Uint16Array(n) : kind === 3 ? new Int32Array(n) : kind === 4 ? new Uint32Array(n) : kind === 5 ? new Float32Array(n) : kind === 6 ? new Float64Array(n) : kind === 7 ? new Int16Array(n) : new Int8Array(n);
  (GraphReader.prototype as unknown as { value: (this: G) => unknown }).value = function (this: G): unknown {
    const r = this.r;
    const t = r.u8();
    switch (t) {
      case 0: return undefined;
      case 1: return null;
      case 2: return false;
      case 3: return true;
      case 17: return r.u8();
      case 4: return r.i32();
      case 5: return r.f64();
      case 6: return r.str();
      case 13: { const v = r.str(); this.strs.push(v); return v; }
      case 14: return this.strs[r.i32()];
      case 15:
      case 16: {
        const tpls = (this.tpls ??= []);
        let si: number;
        if (t === 16) si = r.i32();
        else {
          const n = r.i32();
          const keys: string[] = [];
          for (let i = 0; i < n; i++) keys.push(r.str());
          si = this.shapes.length;
          this.shapes.push(keys);
          tpls[si] = JSON.parse(JSON.stringify(Object.fromEntries(keys.map((k) => [k, null]))));
        }
        const keys = this.shapes[si];
        const o: Record<string, unknown> = { ...tpls[si] };
        this.objs.push(o);
        for (let i = 0; i < keys.length; i++) o[keys[i]] = this.value();
        return o;
      }
      case 11: return this.objs[r.i32()];
      case 12: { const kind = r.u8(); const n = r.i32(); const a = makeTyped(kind, n); this.objs.push(a); r.bytesInto(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); return a; }
      case 7: { const n = r.i32(); const a: unknown[] = []; this.objs.push(a); for (let i = 0; i < n; i++) a.push(this.value()); return a; }
      case 9: { const n = r.i32(); const m = new Map(); this.objs.push(m); for (let i = 0; i < n; i++) { const k = this.value(); m.set(k, this.value()); } return m; }
      case 10: { const n = r.i32(); const st = new Set(); this.objs.push(st); for (let i = 0; i < n; i++) st.add(this.value()); return st; }
      default: throw new Error(`bad tag ${t}`);
    }
  };
}
let sim: Simulation;
if (mode === "fresh") {
  sim = await Simulation.create({ seed: cp.seed, source: fsDataSource(), bot: true });
  sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: sim.staticInfo().followCandidates[0].polityId } });
  while (sim.day < cp.day) {
    sim.advance(cp.day, 1e9, now);
    if (sim.halted) sim.clearHalt();
  }
  console.log(`fresh at day ${sim.day}: checksum ${sim.stateChecksum().toString(16)} (checkpoint ${(cp.checksum >>> 0).toString(16)})`);
} else {
  sim = await Simulation.create({ seed: cp.seed, source: fsDataSource(), bot: true, restore: cp });
  console.log(`restored at day ${sim.day}: checksum ${sim.stateChecksum().toString(16)}`);
}
const session = new Session();
if (profOut) {
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.start");
}
const end = sim.day + years * 365;
const t0 = now();
let snapMs = 0;
while (sim.day < end) {
  sim.advance(Math.min(end, sim.day + 18), 1e9, now);
  if (sim.halted) sim.clearHalt();
  const t = now();
  sim.buildSnapshot(null);
  snapMs += now() - t;
}
const ms = now() - t0;
console.log(`${mode}: ${years} years in ${ms.toFixed(0)} ms (${(ms / (years * 365)).toFixed(3)} ms/day; snapshots ${snapMs.toFixed(0)} ms) · checksum ${sim.stateChecksum().toString(16)}`);
if (profOut) {
  const { profile } = await session.post("Profiler.stop");
  writeFileSync(profOut, JSON.stringify(profile));
  // Self time by function (top 25).
  const self = new Map<string, number>();
  const nodes = profile.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const dt = profile.timeDeltas ?? [];
  (profile.samples ?? []).forEach((id, i) => {
    const n = byId.get(id);
    if (!n) return;
    const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber + 1}`;
    self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0) / 1000);
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25);
  for (const [k, v] of top) console.log(`  ${v.toFixed(0).padStart(6)} ms  ${k}`);
}
