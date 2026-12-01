/**
 * Headless tuning harness (docs/M1-SPEC.md §1.15, §8). Runs the same Simulation the Worker runs.
 *
 *   npm run sim -- --seed A7F3 --years 4000
 *   node --import ./scripts/sim/register.mjs scripts/sim/run.ts --seed A7F3 --years 4000 [options]
 *
 * Options:
 *   --seed TEXT          world seed (default A7F3)
 *   --years N            years to simulate (default 4000 = the whole run to the Silêncio)
 *   --slice DAYS         days per advance() call (default 37) — determinism must not depend on it
 *   --snapshot DAYS      build a snapshot every DAYS sim days (default 18 ≈ 10 Hz at speed 5; 0 = off)
 *   --verify             run twice (slices 1 and 97 days, snapshots at different cadences) and compare
 *                        every yearly checksum
 *   --society probe      use the stand-in probe society (scripts/sim/probeSociety.ts) instead of sim-society
 *   --follow auto        follow the first follow candidate (exercises the fog writer)
 *   --checksums          print every yearly checksum
 *   --out FILE           write yearly checksums as JSON lines
 */
import { writeFileSync } from "node:fs";
import { Simulation, type SnapshotPool } from "../../src/game/sim/Simulation";
import { CIV_BIRTH_KINDS, POLITY_STAGES, SILENCE_DAY, type SettlementBlock, type SimSnapshot, type SimStats } from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";
import { createProbeSociety } from "./probeSociety";

const args = process.argv.slice(2);
const arg = (name: string, def: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : def;
};
const flag = (name: string) => args.includes(`--${name}`);

const seed = arg("seed", "A7F3");
const years = Math.max(1, Math.min(4000, Number(arg("years", "4000"))));
const slice = Math.max(1, Number(arg("slice", "37")));
const snapEvery = Math.max(0, Number(arg("snapshot", "18")));
const society = arg("society", "real");
const follow = arg("follow", "");
const printAll = flag("checksums");
const outFile = arg("out", "");

const now = () => performance.now();
const p95 = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
};
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const fmt = (v: number, d = 2) => v.toFixed(d);

/**
 * Snapshot buffer pool, as the worker keeps one (src/game/sim/worker.ts: the main thread returns
 * every snapshot's buffers through "release"); here a snapshot is returned as soon as it was read.
 */
function harnessPool(): SnapshotPool & { release(s: SimSnapshot): void } {
  const free = new Map<number, ArrayBuffer[]>();
  const blocks: SettlementBlock[] = [];
  const give = (buf: ArrayBuffer) => {
    const l = free.get(buf.byteLength) ?? [];
    l.push(buf);
    free.set(buf.byteLength, l);
  };
  return {
    take: (bytes) => free.get(bytes)?.pop() ?? new ArrayBuffer(bytes),
    give,
    takeSettlements: () => blocks.pop() ?? null,
    release(s) {
      give(s.field.buffer as ArrayBuffer);
      if (s.fog) give(s.fog.buffer as ArrayBuffer);
      if (s.culture) give(s.culture.buffer as ArrayBuffer);
      blocks.push(s.settlements);
    },
  };
}

interface RunResult {
  checksums: Map<number, number>;
  stats: SimStats;
  msPerDay: number;
  wallMs: number;
}

async function run(label: string, sliceDays: number, snapshotDays: number, verbose: boolean): Promise<RunResult> {
  const t0 = now();
  const sim = await Simulation.create({
    seed,
    source: fsDataSource(),
    profile: true,
    societyFactory: society === "probe" ? createProbeSociety : undefined,
  });
  const loadMs = now() - t0;
  const checksums = new Map<number, number>();
  const lines: string[] = [];
  sim.onYear = (yearAS, h) => {
    checksums.set(yearAS, h);
    if (outFile) lines.push(JSON.stringify({ yearAS, checksum: h }));
    if (printAll && verbose) console.log(`  checksum ${yearAS} a.S. ${h.toString(16).padStart(8, "0")}`);
  };
  const st = sim.staticInfo();
  if (verbose) {
    console.log(`\n== ${label}: mundo#${sim.seedText} (seed ${sim.seed >>> 0}) — society "${society}" — slice ${sliceDays} d, snapshot every ${snapshotDays || "∞"} d`);
    console.log(`   world ready in ${fmt(loadMs, 0)} ms: ${st.bands} bands, ${st.cultures} cultures, ${st.ermos.length} Ermos, ${st.rascunhos.length} Rascunhos, ${st.followCandidates.length} follow candidates`);
  }
  if (follow === "auto" && st.followCandidates.length) sim.setFollow(st.followCandidates[0].polityId);
  else if (follow === "auto") {
    const first = sim.society.polities()[0];
    if (first) sim.setFollow(first.id);
  }

  const endDay = Math.min(SILENCE_DAY, years * 365);
  const simStart = now();
  let centuryStart = simStart;
  let centuryDay = 0;
  let nextSnap = snapshotDays;
  let eventsSeen = 0;
  let transfersSeen = 0;
  let lastCentury = -1;
  const pool = harnessPool();
  const labelMs: number[] = [];
  const header = `   ${"ano".padStart(6)} │ ${POLITY_STAGES.map((s) => s.slice(0, 5).padStart(6)).join("")} │ civ-births │ ${"assent. 0-4".padEnd(28)} │ ${"pop".padStart(9)} │ ${"ativo".padStart(6)} │ ms/dia │ checksum`;
  if (verbose) console.log(header);
  while (sim.day < endDay && !sim.ended) {
    const to = Math.min(endDay, sim.day + sliceDays);
    sim.advance(to, 1e9, now);
    if (snapshotDays && sim.day >= nextSnap) {
      // As the worker: curved labels are recomputed between snapshots (own budget), the snapshot
      // itself reuses pooled buffers. Fog folds on every snapshot here (the worker: ≤ 2 Hz).
      if (sim.labelsStale) {
        const t = now();
        sim.refreshLabels();
        labelMs.push(now() - t);
      }
      const snap = sim.buildSnapshot(pool, { fog: true, labels: false });
      eventsSeen += snap.events.length;
      transfersSeen += snap.transfers.length;
      pool.release(snap);
      nextSnap = sim.day + snapshotDays;
    }
    const century = Math.floor(sim.day / 36500);
    if (century !== lastCentury && sim.day % 36500 < sliceDays && sim.day > 0) {
      lastCentury = century;
      const r = sim.query({ kind: "stats" });
      if (r.kind === "stats" && verbose) {
        const s = r.stats;
        const ms = (now() - centuryStart) / Math.max(1, sim.day - centuryDay);
        centuryStart = now();
        centuryDay = sim.day;
        const civ = CIV_BIRTH_KINDS.reduce((a, k) => a + (s.births[k] ?? 0), 0);
        const yearAS = 4000 - Math.floor(sim.day / 365);
        console.log(
          `   ${String(yearAS).padStart(6)} │ ${POLITY_STAGES.map((k) => String(s.polities[k]).padStart(6)).join("")} │ ${String(civ).padStart(10)} │ ${s.settlements.map((v) => String(v).padStart(5)).join(" ").padEnd(28)} │ ${String(Math.round(s.pop)).padStart(9)} │ ${String(sim.field.activeCount).padStart(6)} │ ${fmt(ms, 3).padStart(6)} │ ${sim.lastChecksum.toString(16).padStart(8, "0")}`,
        );
        console.log(`          ${arrivalLine(sim)}`);
      }
    }
  }
  const wallMs = now() - simStart;
  const r = sim.query({ kind: "stats" });
  const stats = r.kind === "stats" ? r.stats : (null as never);
  const prof = sim.profile;
  const msPerDay = wallMs / Math.max(1, sim.day + 1);
  if (verbose && prof) {
    const civ = CIV_BIRTH_KINDS.reduce((a, k) => a + (stats.births[k] ?? 0), 0);
    console.log(`\n   ── ${label}: ${sim.day + 1} days in ${fmt(wallMs / 1000, 1)} s ──`);
    console.log(`   perf: ${fmt(msPerDay, 4)} ms/day avg (budget ≤ 0.35) · ${fmt(msPerDay * 365, 1)} ms per simulated year`);
    console.log(
      `   influence tick: mean ${fmt(mean(prof.influence), 3)} · p95 ${fmt(p95(prof.influence), 3)} ms (budget p95 ≤ 1.2) · yearly: mean ${fmt(mean(prof.yearly), 2)} · p95 ${fmt(p95(prof.yearly), 2)} ms (≤ 15) · monthly p95 ${fmt(p95(prof.monthly), 3)} ms · snapshot p95 ${fmt(p95(prof.snapshot), 2)} ms (≤ 3) · labels p95 ${fmt(p95(labelMs), 2)} ms (between snapshots, ≤ 4)`,
    );
    console.log(`   births: ${JSON.stringify(stats.births)} → civ births ${civ} (≥ 30)`);
    console.log(`   alive: ${JSON.stringify(stats.polities)} · settlements by stage ${JSON.stringify(stats.settlements)} · events ${eventsSeen} · transfers ${transfersSeen}`);
    console.log(`   ${arrivalLine(sim)}`);
    const st = (sim.society as { engine?: { arrivalStats?: { insideInterior?: number } } }).engine?.arrivalStats;
    if (st?.insideInterior) {
      console.log(`   ASSERT FAILED: ${st.insideInterior} inside-arrival cells were not host edge cells`);
      process.exitCode = 1;
    }
    console.log(`   final checksum ${sim.lastChecksum.toString(16).padStart(8, "0")}`);
  }
  if (outFile) writeFileSync(outFile, lines.join("\n") + "\n");
  return { checksums, stats, msPerDay, wallMs };
}

/** Povos que chegam: arrivals so far and alive crowns in isolated continents (Australia, Americas). */
function arrivalLine(sim: { society: unknown }): string {
  const soc = sim.society as { engine?: { arrivalStats?: Record<string, number>; alive?: { died: number; capital: { lon: number; lat: number } | null }[] } };
  const st = soc.engine?.arrivalStats;
  let aus = 0;
  let am = 0;
  let gr = 0;
  for (const p of soc.engine?.alive ?? []) {
    if (p.died || !p.capital) continue;
    const { lon, lat } = p.capital;
    if (lon > 112 && lon < 155 && lat < -10 && lat > -45) aus++;
    if (lon > -170 && lon < -30) am++;
    if (lon > 19 && lon < 28 && lat > 36 && lat < 42) gr++;
  }
  return `arrivals ${st ? `spawned ${st.spawned} · inside ${st.inside} · outside ${st.outside} · far ${st.far} · inside off-edge ${st.insideInterior ?? 0}${st.insideInterior ? " FAIL" : " OK"}` : "n/a"} · alive in Australia ${aus} · Americas ${am} · Greece ${gr}`;
}

const a = await run(flag("verify") ? "run A" : "run", flag("verify") ? 1 : slice, snapEvery, true);
if (flag("verify")) {
  const b = await run("run B", 97, snapEvery ? snapEvery * 3 + 1 : 0, true);
  let mismatch = 0;
  let first = "";
  for (const [y, h] of a.checksums) {
    const hb = b.checksums.get(y);
    if (hb !== h) {
      mismatch++;
      if (!first) first = `${y} a.S.: ${h.toString(16)} ≠ ${hb?.toString(16)}`;
    }
  }
  const total = a.checksums.size;
  if (!mismatch && b.checksums.size === total) console.log(`\n   DETERMINISM OK: ${total} yearly checksums identical across slice sizes 1 / 97 days`);
  else {
    console.log(`\n   DETERMINISM FAILED: ${mismatch} of ${total} years differ (first ${first})`);
    process.exitCode = 1;
  }
}
