/**
 * Headless tuning harness (docs/M1-SPEC.md §1.15, §8; docs/M2-SPEC.md §12). Runs the same Simulation
 * the Worker runs.
 *
 *   npm run sim -- --seed A7F3 --years 4000
 *   node --import ./scripts/sim/register.mjs scripts/sim/run.ts --seed A7F3 --years 4000 [options]
 *
 * Options (M1):
 *   --seed TEXT          world seed (default A7F3)
 *   --years N            years to simulate (default 4000 = the whole run to the Silêncio)
 *   --slice DAYS         days per advance() call (default 37) — determinism must not depend on it
 *   --snapshot DAYS      build a snapshot every DAYS sim days (default 18 ≈ 10 Hz at speed 5; 0 = yearly)
 *   --verify             run twice (slices 1 and 97 days, snapshots at different cadences) and compare
 *                        every yearly checksum (with --crown bot: + a replay of run A's order log with
 *                        the player's AI switched off)
 *   --society probe      use the stand-in probe society (scripts/sim/probeSociety.ts) instead of sim-society
 *   --follow auto        follow the first follow candidate (exercises the fog writer)
 *   --checksums          print every yearly checksum
 *   --out FILE           write yearly checksums as JSON lines
 * Options (M2a, sim-crown):
 *   --crown bot          found a dynasty on the first follow candidate (or --dynasty ID) and let the war
 *                        AI play it (every order logged, like a human's)
 *   --dynasty ID         polity id for the dynasty (default: first follow candidate with ≥ 3 others within
 *                        600 km; "first" = the plain first candidate)
 *   --orders FILE        replay an order log (OrderRecord[] JSON, e.g. exported from the game)
 *   --record FILE        write the run's order log (JSON) at the end
 *   --save-at YEAR       take a checkpoint at the end of the yearly day of YEAR a.S. (e.g. 3500)
 *   --resume             with --save-at: resume that checkpoint in a NEW Simulation and compare every
 *                        later yearly checksum with the uninterrupted run (must be identical)
 *   --ckpt-out FILE      with --save-at: also write the checkpoint to FILE (.json + base64 state)
 *   --restore FILE       start from a checkpoint file (e.g. exported from the browser) and run on
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Simulation, type SnapshotPool } from "../../src/game/sim/Simulation";
import { CHECKPOINT_STEP_MS, CheckpointError, checkpointTimings } from "../../src/game/sim/save/checkpoint";
import { botGateStats, colonyAiStats } from "../../src/game/sim/ai/strategy";
import { landAiStats } from "../../src/game/sim/world/fog";
import { aiOrderStats } from "../../src/game/sim/crown/index";
import { UNIT_OF_CODE } from "../../src/game/sim/war/units";
import { SHIP_KINDS } from "../../src/game/sim/war/naval";
import { IDEAS } from "../../src/game/sim/ideas/catalog";
import { unitAllowed } from "../../src/game/sim/ideas/research";
import { REVOLT_CRIT } from "../../src/game/sim/society/tuning";
import { MAX_LOTS } from "../../src/game/sim/economy/types";
import { BUILDINGS } from "../../src/game/sim/economy/catalog";
import {
  ARMY_FLAG,
  CIV_BIRTH_KINDS,
  POLITY_STAGES,
  SILENCE_DAY,
  type ChronicleEventType,
  type OrderRecord,
  type SettlementBlock,
  type SimCheckpoint,
  type SimSnapshot,
  type SimStats,
} from "../../src/game/sim/types";
import { fsDataSource } from "./fsSource";
import { kmBetween } from "../../src/game/sim/society/dmath";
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
const crownMode = arg("crown", "");
const dynastyArgRaw = arg("dynasty", "");
const dynastyArg = Number(dynastyArgRaw) || 0;
/** Max km to the nearest other follow candidate for the bot's default people (not alone on a continent). */
const BOT_NEIGHBOUR_KM = 600;
/** …and at least this many of them (a cradle, not a lone pair on an empty coast). */
const BOT_NEIGHBOURS = 3;
const ordersFile = arg("orders", "");
const recordFile = arg("record", "");
const saveAtYear = Number(arg("save-at", "NaN"));
const resume = flag("resume");
const ckptOut = arg("ckpt-out", "");
const restoreFile = arg("restore", "");

const now = () => performance.now();
const p95 = (a: number[]) => {
  if (!a.length) return 0;
  const s = Float64Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
};
const maxOf = (a: number[]) => {
  let m = 0;
  for (const v of a) if (v > m) m = v;
  return m;
};
const countOver = (a: number[], t: number) => {
  let n = 0;
  for (const v of a) if (v > t) n++;
  return n;
};
/**
 * §12 Life targets are per seed over the whole 4000-year run; a shorter run is held to the pro-rata
 * share (e.g. --years 1000 → ≥ 10 real wars, ≥ 25 battles, ≥ 3 cessions).
 */
const lifeTarget = (per4000: number) => (years >= 4000 ? String(per4000) : `${Math.ceil((per4000 * years) / 4000)} pro rata; ${per4000} per 4000 y`);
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
      if (s.occupation) give(s.occupation.buffer as ArrayBuffer);
      blocks.push(s.settlements);
    },
  };
}

interface RunOpts {
  label: string;
  sliceDays: number;
  snapshotDays: number;
  verbose: boolean;
  /** The war AI plays the player's realm (headless bot). */
  bot: boolean;
  replay?: OrderRecord[];
  restore?: SimCheckpoint;
  /** Take a checkpoint when sim.day reaches this day (end of that day). */
  saveAtDay?: number;
}

interface RunResult {
  checksums: Map<number, number>;
  stats: SimStats;
  msPerDay: number;
  yearMs: Map<number, number>;
  wallMs: number;
  log: OrderRecord[];
  checkpoint: SimCheckpoint | null;
  checkpointError: string;
}

/** Copy a checkpoint (its state buffer is consumed by a restore). */
function cloneCheckpoint(cp: SimCheckpoint): SimCheckpoint {
  return { ...cp, state: cp.state.slice(0), log: cp.log.slice(), versions: cp.versions.slice() };
}

async function run(o: RunOpts): Promise<RunResult> {
  const { label, sliceDays, snapshotDays, verbose } = o;
  // Per-run AI colonist counters (module-level: --verify runs several games in one process).
  for (const k of Object.keys(colonyAiStats) as (keyof typeof colonyAiStats)[]) colonyAiStats[k] = 0;
  landAiStats.merges = 0;
  landAiStats.mergeBlocks = 0;
  landAiStats.scouted.clear();
  landAiStats.track = true;
  const t0 = now();
  const sim = await Simulation.create({
    seed,
    source: fsDataSource(),
    profile: true,
    societyFactory: society === "probe" ? createProbeSociety : undefined,
    replay: o.replay,
    restore: o.restore,
    bot: o.bot,
  });
  const loadMs = now() - t0;
  const checksums = new Map<number, number>();
  const lines: string[] = [];
  /** Wall ms spent on each simulated year (resume speed check: a restored world must run as fast). */
  const yearMs = new Map<number, number>();
  let yearT = now();
  sim.onYear = (yearAS, h) => {
    checksums.set(yearAS, h);
    const t = now();
    yearMs.set(yearAS, t - yearT);
    yearT = t;
    if (outFile) lines.push(JSON.stringify({ yearAS, checksum: h }));
    if (printAll && verbose) console.log(`  checksum ${yearAS} a.S. ${h.toString(16).padStart(8, "0")}`);
  };
  const audit = makeAiAudit(sim);
  const st = sim.staticInfo();
  if (verbose) {
    console.log(
      `\n== ${label}: mundo#${sim.seedText} (seed ${sim.seed >>> 0}) — society "${society}" — slice ${sliceDays} d, snapshot every ${snapshotDays || "365"} d${o.bot ? " — crown bot" : ""}${o.replay ? ` — replay ${o.replay.length} orders` : ""}${o.restore ? ` — resumed at day ${o.restore.day}` : ""}`,
    );
    console.log(`   world ready in ${fmt(loadMs, 0)} ms: ${st.bands} bands, ${st.cultures} cultures, ${st.ermos.length} Ermos, ${st.rascunhos.length} Rascunhos, ${st.followCandidates.length} follow candidates`);
  }
  if (follow === "auto" && st.followCandidates.length) sim.setFollow(st.followCandidates[0].polityId);
  else if (follow === "auto") {
    const first = sim.society.polities()[0];
    if (first) sim.setFollow(first.id);
  }
  // The bot founds its dynasty before day 0 through the logged player path (a replay has it in its log).
  let dynastyPolity = 0;
  if (o.bot && !o.restore) {
    // Default people: the first follow candidate with BOT_NEIGHBOURS others within BOT_NEIGHBOUR_KM (a player who
    // wants a war does not start alone in a continent: the first candidate is often the only people of
    // Iomar's far south-east or west for 150+ years, where no rule short of attacking bands finds a war).
    // "--dynasty first" keeps the plain first candidate; "--dynasty ID" picks one.
    const cands = st.followCandidates;
    const social = dynastyArgRaw === "first" ? null : cands.find((c) => cands.filter((d) => d !== c && kmBetween(c.lon, c.lat, d.lon, d.lat) <= BOT_NEIGHBOUR_KM).length >= BOT_NEIGHBOURS);
    dynastyPolity = dynastyArg || social?.polityId || cands[0]?.polityId || 0;
    const r = sim.submitOrder({ seq: 1, order: { kind: "foundDynasty", polityId: dynastyPolity } });
    if (verbose) console.log(`   dynasty: foundDynasty ${dynastyPolity} → ${r.ok ? "ok" : `rejected (${r.reason})`}`);
    sim.setFollow(dynastyPolity);
    // M4 experiment: "--econ-tax 12:-300" sets the player's per-good tax (logged order, replay-safe).
    const et = arg("econ-tax", "");
    if (et) {
      const [g, rate] = et.split(":").map(Number);
      const rr = sim.submitOrder({ seq: 2, order: { kind: "setGoodTax", polityId: dynastyPolity, good: g, rate } });
      console.log(`   econ-tax: setGoodTax good ${g} rate ${rate} → ${rr.ok ? "ok" : `rejected (${rr.reason})`}`);
    }
  }

  const endDay = Math.min(SILENCE_DAY, years * 365);
  const simStart = now();
  let centuryStart = simStart;
  let centuryDay = Math.max(0, sim.day);
  let nextSnap = Math.max(0, sim.day) + (snapshotDays || 365);
  let eventsSeen = 0;
  let transfersSeen = 0;
  let lastCentury = -1;
  let halts = 0;
  let checkpoint: SimCheckpoint | null = null;
  let checkpointError = "";
  let saveMs = 0;
  let saveSteps = 0;
  let saveStepMax = 0;
  const saveStepList: number[] = [];
  const evCount: Partial<Record<ChronicleEventType, number>> = {};
  const realmEvents: string[] = [];
  let extinctLine = "";
  let heirKey = "";
  const heirOffers: string[] = [];
  const letters = new Set<number>();
  const battleMen: number[] = [];
  const pool = harnessPool();
  const labelMs: number[] = [];
  const header = `   ${"ano".padStart(6)} │ ${POLITY_STAGES.map((s) => s.slice(0, 5).padStart(6)).join("")} │ civ-births │ ${"assent. 0-4".padEnd(28)} │ ${"pop".padStart(9)} │ ${"ativo".padStart(6)} │ ms/dia │ checksum`;
  if (verbose) console.log(header);
  const takeSnapshot = () => {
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
    for (const e of snap.events) {
      evCount[e.type] = (evCount[e.type] ?? 0) + 1;
      // The dynasty's last years (why the realm fell): kept for the end-of-run line.
      const dp = snap.dynasty?.polityId ?? 0;
      if (dp && e.actors.includes(dp)) {
        realmEvents.push(`${e.day}:${e.type}`);
        if (realmEvents.length > 8) realmEvents.shift();
      }
      if (e.type === "lineageExtinct") extinctLine = `day ${e.day} (${fmt(e.day / 365, 0)} y) after ${realmEvents.join(" ")}`;
    }
    for (const b of snap.battles ?? []) if (b.state === "ended") battleMen.push(b.attacker.menStart + b.defender.menStart);
    // Decisions shown to the player (scripted scenarios): "Seguir o herdeiro?", peace letters.
    const hc = snap.dynasty?.heirChoices ?? [];
    if (hc.length && heirKey !== hc.join(",")) {
      heirKey = hc.join(",");
      heirOffers.push(`day ${snap.day}: [${heirKey}]`);
    }
    for (const o of snap.peaceOffers ?? []) if (o.to === snap.dynasty?.polityId) letters.add(o.id);
    pool.release(snap);
  };
  const econTaxRaw = arg("econ-tax", "");
  const econTax = econTaxRaw ? econTaxRaw.split(":").map(Number) : null;
  let econTaxSeq = 100;
  while (sim.day < endDay && !sim.ended) {
    let to = Math.min(endDay, sim.day + sliceDays);
    if (o.saveAtDay !== undefined && !checkpoint && !checkpointError && sim.day < o.saveAtDay) to = Math.min(to, o.saveAtDay);
    sim.advance(to, 1e9, now);
    audit.sample();
    // M4 experiment: keep "--econ-tax G:RATE" on the current player realm (heirs move the dynasty).
    if (econTax) {
      const pp = sim.crown.playerPolity;
      const rv = pp ? sim.economy.realmView(pp) : null;
      if (rv && rv.goodTax[econTax[0]] !== econTax[1]) sim.submitOrder({ seq: ++econTaxSeq, order: { kind: "setGoodTax", polityId: pp, good: econTax[0], rate: econTax[1] } });
    }
    // Exact halts (breakpoints, player battles, decisions): the harness acknowledges at once.
    if (sim.halted) {
      halts++;
      sim.clearHalt();
    }
    if (o.saveAtDay !== undefined && !checkpoint && !checkpointError && sim.day === o.saveAtDay) {
      try {
        // The worker's path: steps of ≤ CHECKPOINT_STEP_MS (§2.12 "no worker step > 10 ms").
        const job = sim.beginCheckpoint();
        while (!checkpoint) {
          const t = now();
          checkpoint = job.step(CHECKPOINT_STEP_MS, now);
          const ms = now() - t;
          saveMs += ms;
          saveSteps++;
          saveStepList.push(ms);
          if (ms > saveStepMax) saveStepMax = ms;
        }
      } catch (err) {
        checkpointError = err instanceof CheckpointError ? `${err.code}: ${err.message}` : String(err);
      }
    }
    if (sim.day >= nextSnap) {
      takeSnapshot();
      nextSnap = sim.day + (snapshotDays || 365);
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
        console.log(`          ${landLine(sim)}`);
      }
    }
  }
  takeSnapshot();
  const wallMs = now() - simStart;
  const r = sim.query({ kind: "stats" });
  const stats = r.kind === "stats" ? r.stats : (null as never);
  const prof = sim.profile;
  const msPerDay = wallMs / Math.max(1, sim.day + 1 - Math.max(0, o.restore?.day ?? 0));
  if (verbose && prof) {
    const civ = CIV_BIRTH_KINDS.reduce((a, k) => a + (stats.births[k] ?? 0), 0);
    console.log(`\n   ── ${label}: ${sim.day + 1} days in ${fmt(wallMs / 1000, 1)} s ──`);
    console.log(`   perf: ${fmt(msPerDay, 4)} ms/day avg (budget ≤ 0.42) · ${fmt(msPerDay * 365, 1)} ms per simulated year`);
    console.log(
      `   influence tick: mean ${fmt(mean(prof.influence), 3)} · p95 ${fmt(p95(prof.influence), 3)} · max ${fmt(maxOf(prof.influence), 2)} ms · ${countOver(prof.influence, 3)} ticks > 3 ms (budget p95 ≤ 1.2, none > 3)`,
    );
    console.log(
      `     split p95/max: emitters ${fmt(p95(prof.tickEmit), 3)}/${fmt(maxOf(prof.tickEmit), 2)} · field.step ${fmt(p95(prof.tickField), 3)}/${fmt(maxOf(prof.tickField), 2)} · afterInfluence ${fmt(p95(prof.tickAfter), 3)}/${fmt(maxOf(prof.tickAfter), 2)} ms`,
    );
    console.log(
      `   yearly: mean ${fmt(mean(prof.yearly), 2)} · p95 ${fmt(p95(prof.yearly), 2)} ms (≤ 15) · monthly p95 ${fmt(p95(prof.monthly), 3)} ms · snapshot p95 ${fmt(p95(prof.snapshot), 2)} ms (≤ 3.5) · labels p95 ${fmt(p95(labelMs), 2)} ms (between snapshots, ≤ 4)`,
    );
    console.log(
      `   M2a: war.daily mean ${fmt(mean(prof.war), 4)} p95 ${fmt(p95(prof.war), 3)} ms (≤ 0.015 / 0.3) · crown.daily mean ${fmt(mean(prof.crownDaily), 4)} p95 ${fmt(p95(prof.crownDaily), 3)} ms (≤ 0.005 / 0.1) · war.monthly p95 ${fmt(p95(prof.warMonthly), 3)} ms (≤ 0.3) · crown.monthly mean ${fmt(mean(prof.crownMonthly), 3)} p95 ${fmt(p95(prof.crownMonthly), 3)} max ${fmt(maxOf(prof.crownMonthly), 2)} ms (crown + AI only, ≤ 1 / 1.5) · faith+ideas.monthly mean ${fmt(mean(prof.faithIdeasMonthly ?? []), 3)} p95 ${fmt(p95(prof.faithIdeasMonthly ?? []), 3)} ms`,
    );
    console.log(`   births: ${JSON.stringify(stats.births)} → civ births ${civ} (≥ 30)`);
    console.log(`   alive: ${JSON.stringify(stats.polities)} · settlements by stage ${JSON.stringify(stats.settlements)} · events ${eventsSeen} · transfers ${transfersSeen}`);
    console.log(`   ${arrivalLine(sim)}`);
    {
      // GDD §6g: total population per stage (calibrates CHIEFDOM_POP / KINGDOM_POP) + the start kingdoms.
      const eng = (sim.society as { engine?: { alive?: { stage: string; pop: number; id: number }[]; startKingdoms?: Set<number> } }).engine;
      const by = new Map<string, number[]>();
      for (const p of eng?.alive ?? []) (by.get(p.stage) ?? by.set(p.stage, []).get(p.stage)!).push(p.pop);
      const q = (a: number[], f: number) => (a.length ? Math.round(a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(f * a.length))] / 1000) : 0);
      const parts = [...by].map(([k, a]) => `${k} p10/p50/p90 ${q(a, 0.1)}k/${q(a, 0.5)}k/${q(a, 0.9)}k`);
      const sk = [...(eng?.startKingdoms ?? [])].map((id) => eng!.alive!.find((p) => p.id === id)).map((p) => (p ? `${p.stage} ${Math.round(p.pop / 1000)}k` : "dead"));
      console.log(`   stage pop: ${parts.join(" · ")} · start kingdoms ${sk.join(", ")}`);
    }
    for (const line of economyLines(sim)) console.log(line); // M4
    for (const line of audit.lines()) console.log(line); // 2026-12-05 AI audit
    const est = (sim.society as { engine?: { arrivalStats?: { insideInterior?: number } } }).engine?.arrivalStats;
    if (est?.insideInterior) {
      console.log(`   ASSERT FAILED: ${est.insideInterior} inside-arrival cells were not host edge cells`);
      process.exitCode = 1;
    }
    // ---- M2a war / crown metrics (§12 Life) ----
    const cs = sim.crown.stats();
    const dyn = sim.crown.dynasty();
    const ev = (t: ChronicleEventType) => evCount[t] ?? 0;
    if (dyn || cs.warsReal || cs.warsAbstract) {
      const big = battleMen.filter((m) => m >= 20000).length;
      console.log(
        `   wars: real ${cs.warsReal} (≥ ${lifeTarget(40)}) · abstract ${cs.warsAbstract} · declared ${ev("warDeclared")} · peaces ${JSON.stringify(cs.peaces)} (cede ≥ ${lifeTarget(10)}) · offers ${JSON.stringify(cs.offers ?? {})} · battles ${ev("battle")} (≥ ${lifeTarget(100)}; ${big} ≥ 20k men) · sieges fallen ${ev("siegeFell")} · colonies ${ev("colonyFounded")} · halts ${halts}`,
      );
      const intents = sim.crown.ai.intents();
      if (extinctLine) console.log(`   lineage extinct: ${extinctLine}`);
      console.log(`   AI: ${intents.size} war intents now · orders logged ${sim.crown.orderLog().length}`);
      const rs = (cs as { risings?: { risings: number; crushed: number; won: number; hosts: number } }).risings;
      if (rs) console.log(`   §6f levantes: ${rs.risings} (wars of independence) · rebel hosts ${rs.hosts} · crushed ${rs.crushed} · won ${rs.won}`);
      const ws = (sim.war as unknown as { engine?: { stats(): { scouts: number; scoutOrdered: number; scoutGone: number; scoutHome: number; scoutLost: number } } }).engine?.stats();
      const wp = (sim.war as unknown as { engine?: { prof: { kindWork: number[]; kindPlans: number[]; queuePeak: number; planWork: number; detours: number; detourFails: number; detourWork: number } } }).engine?.prof;
      if (wp) console.log(`   AI plan queue: work hosts/colonists/scouts ${wp.kindWork.map((w) => Math.round(w / 1000) + "k").join("/")} · plans ${wp.kindPlans.join("/")} · queue peak ${wp.queuePeak} · player detours ${wp.detours} (${wp.detourFails} failed, ${Math.round(wp.detourWork / 1000)}k work)`);
      {
        const c = colonyAiStats;
        console.log(`   AI colonos: ${c.rolls} yearly rolls passed · ${c.sent} columns sent (${c.refused} refused) · no Vila ${c.noSource} · no free green land ${c.noSite} · idle columns retargeted ${c.retargeted} / disbanded ${c.disbanded} / sent home ${c.sentHome}`);
      }
      if (ws) console.log(`   AI exploradores: ${ws.scouts} in the field now · ${ws.scoutOrdered} ordered · ${ws.scoutGone} gone (${ws.scoutHome} back home, ${ws.scoutLost} lost to attrition, ${ws.scoutGone - ws.scoutHome - ws.scoutLost} other)`);
      if (process.env.TK_REVOLT_DIAG) {
        // Mean revolt breakdown of the critical towns (GDD §6f balance diagnostics).
        const eng = (sim.society as unknown as { engine: { setl: { id: number; alive: boolean; mobile: boolean; lowMonths: number; loyalty: number }[]; revoltView(id: number, day: number): { factors: { key: string; pts: number }[]; isCapital: boolean } | null } }).engine;
        const acc = new Map<string, number>();
        let n = 0;
        let all = 0;
        const hist = [0, 0, 0, 0, 0];
        for (const st of eng.setl) {
          if (!st.alive || st.mobile) continue;
          const v = eng.revoltView(st.id, sim.day);
          if (!v || v.isCapital) continue;
          all++;
          hist[Math.min(4, Math.floor((100 - st.loyalty) / 20))]++;
          if (st.lowMonths < 12) continue;
          n++;
          for (const f of v.factors) acc.set(f.key, (acc.get(f.key) ?? 0) + f.pts);
        }
        const t0 = performance.now();
        for (let k = 0; k < 20; k++) (eng as unknown as { writeRevolt(d: number): unknown }).writeRevolt(sim.day);
        console.log(`   revolt layer write: ${((performance.now() - t0) / 20).toFixed(3)} ms`);
        console.log(`   revolt diag: ${all} towns, revolt hist 0-20-40-60-80: ${hist.join("/")} · critical ${n}: ` + [...acc].map(([k, v]) => `${k} ${(v / Math.max(1, n)).toFixed(1)}`).join(" · "));
      }
    }
    if (dyn) {
      const b2t = cs.bandToTribeDay >= 0 ? (cs.bandToTribeDay - dyn.foundedDay) / 365 : -1;
      console.log(
        `   dynasty: ${dyn.houseName || "(sem nome)"} · status ${dyn.status} · realm ${dyn.polityId} · rulers ${dyn.rulers} (${dyn.ruler?.name ?? "—"}) · band → tribe ${b2t >= 0 ? `${fmt(b2t, 1)} years` : "not yet"} (≤ 100) · events: founded ${ev("dynastyFounded")} · rulers died ${ev("rulerDied")} · heir followed ${ev("heirFollowed")} · extinct ${ev("lineageExtinct")}`,
      );
      const fw = cs.firstPlayerWarDay !== undefined ? (cs.firstPlayerWarDay - dyn.foundedDay) / 365 : -1;
      console.log(`   first war of the dynasty's realm: ${fw >= 0 ? `${fmt(fw, 1)} years after founding` : "none yet"} (≤ 100)`);
      const g = botGateStats;
      console.log(`   bot war gates (yearly thinks ${g.thinks}): not tribe ${g.stage} · cooldown ${g.cooldown} · roll ${g.roll} · no bordering realm ${g.noNeighbour} · neighbours too strong ${g.tooStrong} · picked ${g.picked} (first ${g.firstPickDay >= 0 ? `${fmt(g.firstPickDay / 365, 1)} years in` : "never"}; first tribe+ neighbour seen ${g.firstNeighbourDay >= 0 ? `${fmt(g.firstNeighbourDay / 365, 1)} years in` : "never"})`);
      if (fw > 100 || (fw < 0 && sim.day - dyn.foundedDay > 100 * 365)) console.log("   WARN: the dynasty's first war came after 100 years (§12)");
      if (b2t > 100 || (b2t < 0 && sim.day - dyn.foundedDay > 100 * 365)) console.log("   WARN: band → tribe took more than 100 years (Decision 4 metric)");
      console.log(`   decisions seen in snapshots: "Seguir o herdeiro?" ${heirOffers.length ? heirOffers.join(" · ") : "never"} · peace letters to the player ${cs.offers?.toPlayer ?? 0} (counted in the sim, cadence-independent; ${letters.size} caught by snapshots) · status at the end ${dyn.status}`);
    }
    if (checkpoint) {
      const per = Object.entries(checkpointTimings.save)
        .map(([m, ms]) => `${m} ${fmt(ms, 1)} ms / ${fmt((checkpointTimings.bytes[m] ?? 0) / 1024, 0)} KB`)
        .join(" · ");
      console.log(
        `   checkpoint at day ${checkpoint.day}: ${fmt(checkpoint.state.byteLength / 1048576, 2)} MB (≤ 6) in ${saveSteps} worker steps, max step ${fmt(saveStepMax, 1)} ms (≤ 10) [${saveStepList.map((v) => fmt(v, 1)).join(" ")}], total ${fmt(saveMs, 1)} ms incl. the state checksum — ${per}`,
      );
      // §2.12: no single worker step of the checkpoint may exceed 10 ms.
      if (saveStepMax > 10) {
        console.log(`   ASSERT FAILED: checkpoint worker step ${fmt(saveStepMax, 1)} ms > 10 ms`);
        process.exitCode = 1;
      } else console.log(`   checkpoint steps OK: every step ≤ 10 ms`);
    }
    if (o.restore) {
      const per = Object.entries(checkpointTimings.load).map(([m, ms]) => `${m} ${fmt(ms, 1)} ms`).join(" · ");
      console.log(`   restore: ${fmt(loadMs, 0)} ms total incl. world load (load alone ≤ 30) — ${per}`);
    }
    if (checkpointError) console.log(`   checkpoint FAILED: ${checkpointError}`);
    console.log(`   final checksum ${sim.lastChecksum.toString(16).padStart(8, "0")}`);
  }
  if (outFile) writeFileSync(outFile, lines.join("\n") + "\n");
  return { checksums, stats, msPerDay, yearMs, wallMs, log: sim.crown.orderLog().slice(), checkpoint, checkpointError };
}

/** Povos que chegam: arrivals so far and alive crowns in isolated continents (Australia, Americas). */
/** GDD §6h.1 "Mapa conhecido da IA": mean known land per stage, map-share merges, colony sites by provenance, explorer legs. */
function landLine(sim: Simulation): string {
  const acc = new Map<string, [number, number]>();
  for (const p of sim.society.polities()) {
    if (p.stage === "band") continue;
    const f = sim.knowledge.landKnownFrac?.(p.id) ?? 0;
    const a = acc.get(p.stage) ?? [0, 0];
    a[0] += f;
    a[1]++;
    acc.set(p.stage, a);
  }
  const tiers = ["tribe", "chiefdom", "kingdom", "empire"].map((k) => {
    const a = acc.get(k);
    return `${k} ${a ? fmt((100 * a[0]) / a[1], 2) : "-"}%`;
  });
  const ws = (sim.war as unknown as { engine?: { stats(): { scoutLegsLand: number; scoutLegsTown: number } } }).engine?.stats();
  const c = colonyAiStats;
  return `mapa: known land ${tiers.join(" · ")} · map-share merges ${landAiStats.merges} (+${landAiStats.mergeBlocks} blocks) · colony sites scouted ${c.siteScouted} / known ${c.siteKnown} · wish retries ${c.wishRetries} · explorer legs to land ${ws?.scoutLegsLand ?? 0} / to towns ${ws?.scoutLegsTown ?? 0}`;
}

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

function compare(a: Map<number, number>, b: Map<number, number>, what: string, onlyAfterYearAS = Infinity): boolean {
  let mismatch = 0;
  let total = 0;
  let first = "";
  for (const [y, h] of a) {
    if (y >= onlyAfterYearAS) continue;
    total++;
    const hb = b.get(y);
    if (hb !== h) {
      mismatch++;
      if (!first) first = `${y} a.S.: ${h.toString(16)} ≠ ${hb?.toString(16)}`;
    }
  }
  if (!mismatch && total > 0) {
    console.log(`\n   ${what} OK: ${total} yearly checksums identical`);
    return true;
  }
  console.log(`\n   ${what} FAILED: ${mismatch} of ${total} years differ (first ${first})`);
  process.exitCode = 1;
  return false;
}

function readCheckpointFile(file: string): SimCheckpoint {
  const j = JSON.parse(readFileSync(file, "utf8")) as Omit<SimCheckpoint, "state"> & { stateB64: string };
  const b = Buffer.from(j.stateB64, "base64");
  const { stateB64, ...rest } = j;
  void stateB64;
  return { ...rest, state: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer };
}
function writeCheckpointFile(file: string, cp: SimCheckpoint): void {
  const { state, ...rest } = cp;
  writeFileSync(file, JSON.stringify({ ...rest, stateB64: Buffer.from(state).toString("base64") }));
}

// ---------------------------------------------------------------------------------------------
const bot = crownMode === "bot";
const replay = ordersFile ? (JSON.parse(readFileSync(ordersFile, "utf8")) as OrderRecord[]) : undefined;
const restore = restoreFile ? readCheckpointFile(restoreFile) : undefined;
const saveAtDay = Number.isFinite(saveAtYear) ? (4000 - saveAtYear) * 365 : undefined;

const a = await run({
  label: flag("verify") ? "run A" : "run",
  sliceDays: flag("verify") ? 1 : slice,
  snapshotDays: snapEvery,
  verbose: true,
  bot,
  replay,
  restore,
  saveAtDay,
});
if (recordFile) {
  writeFileSync(recordFile, JSON.stringify(a.log));
  console.log(`   order log (${a.log.length} records) → ${recordFile}`);
}
if (a.checkpoint && ckptOut) {
  writeCheckpointFile(ckptOut, a.checkpoint);
  console.log(`   checkpoint → ${ckptOut}`);
}
if (flag("verify")) {
  const b = await run({ label: "run B", sliceDays: 97, snapshotDays: snapEvery ? snapEvery * 3 + 1 : 0, verbose: true, bot, replay });
  compare(a.checksums, b.checksums, "DETERMINISM (slice 1 vs 97)");
  if (bot) {
    const c = await run({ label: "run C (replay of A's log, player AI off)", sliceDays: 37, snapshotDays: snapEvery, verbose: true, bot: false, replay: a.log });
    compare(a.checksums, c.checksums, "REPLAY (bot game vs its order log)");
  }
}
if (resume) {
  if (!a.checkpoint) {
    console.log(`\n   RESUME not possible: ${a.checkpointError || "no checkpoint (use --save-at YEAR)"}`);
    process.exitCode = 1;
  } else {
    const yearAS = 4000 - Math.floor(a.checkpoint.day / 365);
    // The order log after the checkpoint continues as a replay (the bot keeps playing live).
    const later = (replay ?? []).filter((r) => r.beforeDay > (a.checkpoint as SimCheckpoint).day);
    const b = await run({ label: `resumed at ${yearAS} a.S.`, sliceDays: 53, snapshotDays: snapEvery, verbose: true, bot, replay: later, restore: cloneCheckpoint(a.checkpoint) });
    compare(a.checksums, b.checksums, `RESUME (checkpoint at ${yearAS} a.S. vs uninterrupted)`, yearAS);
    // Speed of the resumed world over the same years (first resumed year skipped: JIT warm-up). A
    // restored graph must not be slower (critic r2: dictionary-mode objects from the society codec).
    let wa = 0;
    let wb = 0;
    for (const [y, ms] of b.yearMs) {
      if (y >= yearAS - 1) continue;
      const am = a.yearMs.get(y);
      if (am === undefined) continue;
      wa += am;
      wb += ms;
    }
    if (wa > 0) {
      const ratio = wb / wa;
      console.log(`   RESUME speed: resumed ${fmt(wb / 1000, 1)} s vs uninterrupted ${fmt(wa / 1000, 1)} s over the same years → ×${fmt(ratio, 2)} (≤ 1.25)`);
      if (ratio > 1.25) console.log(`   WARN: the resumed world runs ×${fmt(ratio, 2)} slower than the same world simulated (restored objects not in fast mode?)`);
    }
  }
}

/**
 * AI audit lines (2026-12-05 "Auditoria da IA", GDD §6h.1): what the AI realms really built, fought and
 * signed over the run. Read-only: it wraps the war engine's and navy's build completions (counting only,
 * the original runs unchanged) and samples the war state every 10 days. Never touches the sim state.
 */
interface AuditBuildQ {
  sid: number;
  polity: number;
  k: number;
}
interface AuditEngine {
  S: { order: Iterable<number>; polity: ArrayLike<number>; kind: ArrayLike<number>; men: ArrayLike<number>; flags: ArrayLike<number>; routes: ArrayLike<unknown>; lon: ArrayLike<number>; lat: ArrayLike<number> };
  bridge: {
    raw(sid: number): { polity: number } | null;
    polityList(): readonly { id: number; died?: boolean; capital: unknown }[];
    settlementObjsOf(p: number): readonly { alive: boolean; mobile: boolean; loyalty: number; lowMonths: number; lon: number; lat: number }[];
    stageOf(p: number): string | null;
  } | null;
  completeBuild(q: AuditBuildQ, day: number): void;
  navy: { S: { fleets: { polity: number; ships: { k: number }[] }[] }; host: { town(sid: number): { polity: number } | null }; completeBuild(q: AuditBuildQ, day: number): void };
}
function makeAiAudit(sim: Simulation) {
  aiOrderStats.refused = {};
  const eng = (sim.war as unknown as { engine?: AuditEngine }).engine;
  const units: Record<string, number> = {};
  const ships: Record<string, number> = {};
  if (eng) {
    const ub = eng.completeBuild.bind(eng);
    eng.completeBuild = (q, day) => {
      const t = eng.bridge?.raw(q.sid);
      if (t && t.polity === q.polity && q.polity !== sim.crown.playerPolity) units[UNIT_OF_CODE[q.k]] = (units[UNIT_OF_CODE[q.k]] ?? 0) + 1;
      ub(q, day);
    };
    const nv = eng.navy;
    const sb = nv.completeBuild.bind(nv);
    nv.completeBuild = (q, day) => {
      const t = nv.host.town(q.sid);
      if (t && t.polity === q.polity && q.polity !== sim.crown.playerPolity) ships[SHIP_KINDS[q.k]] = (ships[SHIP_KINDS[q.k]] ?? 0) + 1;
      sb(q, day);
    };
  }
  const BUSY = ARMY_FLAG.moving | ARMY_FLAG.inBattle | ARMY_FLAG.besieging | ARMY_FLAG.embarked | ARMY_FLAG.retreating;
  const wars = new Map<number, { real: boolean; battles: number }>();
  let hostIdle = 0;
  let hostAll = 0;
  let critAll = 0;
  let critGuarded = 0;
  let next = 0;
  let nextYear = 0;
  const sample = () => {
    if (!eng || sim.day < next) return;
    next = sim.day + 10;
    const player = sim.crown.playerPolity;
    const realP = new Set<number>();
    for (const w of sim.crown.wars()) {
      wars.set(w.id, { real: w.mode === "real", battles: w.battles });
      if (w.mode === "real") for (const q of [...w.attackers, ...w.defenders]) realP.add(q);
    }
    const S = eng.S;
    for (const s of S.order) {
      if (S.kind[s] !== 0 || S.men[s] < 100 || S.polity[s] === player || !realP.has(S.polity[s])) continue;
      hostAll++;
      if (!(S.flags[s] & BUSY) && !S.routes[s]) hostIdle++;
    }
    const b = eng.bridge;
    if (!b || sim.day < nextYear) return;
    nextYear = sim.day + 365;
    const hosts = new Map<number, number[]>();
    for (const s of S.order) if (S.kind[s] === 0 && S.men[s] >= 100) (hosts.get(S.polity[s]) ?? hosts.set(S.polity[s], []).get(S.polity[s])!).push(s);
    for (const p of b.polityList()) {
      if (p.died || p.id === player) continue;
      const hs = hosts.get(p.id) ?? [];
      for (const t of b.settlementObjsOf(p.id)) {
        if (!t.alive || t.mobile || t === p.capital || t.lowMonths < 6 || 100 - t.loyalty < REVOLT_CRIT) continue;
        critAll++;
        if (hs.some((s) => kmBetween(S.lon[s], S.lat[s], t.lon, t.lat) <= 22)) critGuarded++;
      }
    }
  };
  const lines = (): string[] => {
    const out: string[] = [];
    const warn: string[] = [];
    if (!eng?.bridge) return out;
    const b = eng.bridge;
    const player = sim.crown.playerPolity;
    const e = sim.economy;
    const pct = (a: number, n: number) => `${fmt(n ? (100 * a) / n : 0, 0)}%`;
    const kv = (r: Record<string, number>) => Object.entries(r).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(" · ") || "none";
    // Ideas: known by AI realms (any) and mean per stage vs the player.
    let knownAny = 0;
    const galeIdx = IDEAS.find((d) => d.key === "gale")?.index ?? -1;
    let galeRealms = 0;
    const perStage = new Map<string, number[]>();
    for (const p of b.polityList()) {
      if (p.died || p.id === player) continue;
      const k = sim.ideas.known(p.id) >>> 0;
      knownAny |= k;
      if (galeIdx >= 0 && k & (1 << galeIdx)) galeRealms++;
      const st = b.stageOf(p.id) ?? "?";
      let n = 0;
      for (let x = k; x; x &= x - 1) n++;
      (perStage.get(st) ?? perStage.set(st, []).get(st)!).push(n);
    }
    const unitParts: string[] = [];
    for (const kind of UNIT_OF_CODE) {
      if (kind === "colono" || kind === "explorador") continue;
      const n = units[kind] ?? 0;
      const unlocked = unitAllowed(knownAny, kind);
      unitParts.push(`${kind} ${n}${unlocked ? "" : " (locked)"}`);
      if (unlocked && n === 0) warn.push(`unlocked unit kind ${kind} never built by the AI`);
    }
    out.push(`   AI units built (${Math.round(sim.day / 365)} y, by kind): ${unitParts.join(" · ")} · colono ${units.colono ?? 0} · explorador ${units.explorador ?? 0}`);
    // Buildings standing in AI towns (econ-core slots of tier 1+ realms).
    const st = e.state();
    const bk: Record<string, number> = {};
    let towns = 0;
    let empty = 0;
    for (let i = 0; i < st.n; i++) {
      if (st.sid[i] < 0 || st.pol[i] === player) continue;
      const rv = e.realmView(st.pol[i]);
      if (!rv || rv.tier < 1) continue;
      towns++;
      let used = 0;
      for (let l = 0; l < MAX_LOTS; l++) {
        const v = st.lotBuilding[i * MAX_LOTS + l];
        if (v < 0) continue;
        used++;
        bk[BUILDINGS[v].key] = (bk[BUILDINGS[v].key] ?? 0) + 1;
      }
      if (!used) empty++;
    }
    const shipsNow: Record<string, number> = {};
    for (const f of eng.navy.S.fleets) if (f.polity !== player) for (const sh of f.ships) shipsNow[SHIP_KINDS[sh.k]] = (shipsNow[SHIP_KINDS[sh.k]] ?? 0) + 1;
    out.push(`   AI ships built: ${kv(ships)} · afloat now: ${kv(shipsNow)} · estaleiros standing ${bk.estaleiro ?? 0} · AI realms knowing Galé ${galeRealms}`);
    if (!ships.gale && galeRealms >= 10) warn.push(`no Galé built though ${galeRealms} AI realms know the Galé idea`);
    out.push(`   AI buildings standing (${towns} towns of tier 1+ realms, ${pct(empty, towns)} with no building): ${kv(bk)}`);
    for (const k of ["escola", "mercado", "porto"]) if (!bk[k]) warn.push(`no ${k} standing in any AI town`);
    let realW = 0;
    let realNo = 0;
    for (const w of wars.values()) if (w.real) {
      realW++;
      if (!w.battles) realNo++;
    }
    out.push(`   AI at real war: hosts idle ${pct(hostIdle, hostAll)} of ${hostAll} host-samples (sampled every ≥ 10 days) · real wars without a battle ${realNo}/${realW} (${pct(realNo, realW)})`);
    if (hostAll && hostIdle / hostAll > 0.35) warn.push(`idle real-war hosts ${pct(hostIdle, hostAll)} > 35%`);
    if (realW && realNo / realW > 0.3) warn.push(`real wars without a battle ${pct(realNo, realW)} > 30%`);
    const refused: Record<string, number> = {};
    for (const [k, v] of Object.entries(aiOrderStats.refused)) refused[`crown ${k}`] = v;
    for (const [k, v] of Object.entries(e.stats.aiRefusedBy ?? {})) refused[`obra ${k}`] = v;
    out.push(`   AI orders refused (top 5): ${Object.entries(refused).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(" · ") || "none"}`);
    out.push(`   AI critical-revolt towns garrisoned (yearly samples, 6+ critical months): ${critGuarded}/${critAll} (${pct(critGuarded, critAll)})`);
    const ex = e as unknown as { crownRouteCount?: () => number };
    out.push(`   trade: treaties signed ${e.stats.treatiesSigned} · Rotas da Coroa ${ex.crownRouteCount ? ex.crownRouteCount() : 0} · famines ${e.stats.famines}`);
    if (e.stats.treatiesSigned < 10) warn.push(`only ${e.stats.treatiesSigned} trade treaties signed (< 10)`);
    const pk = player ? sim.ideas.known(player) >>> 0 : 0;
    let pn = 0;
    for (let x = pk; x; x &= x - 1) pn++;
    out.push(`   ideas known (mean per AI realm by stage): ${POLITY_STAGES.filter((s) => perStage.has(s)).map((s) => `${s} ${fmt(mean(perStage.get(s)!), 1)} (${perStage.get(s)!.length})`).join(" · ")} · player ${player ? pn : "—"}`);
    for (const w of warn) out.push(`   WARN: AI audit: ${w}`);
    return out;
  };
  return { sample, lines };
}

/** M4 econ-integration harness lines: perf, goods produced/consumed, prices, budget, famines, sinks. */
function economyLines(sim: Simulation): string[] {
  const e = sim.economy;
  const out: string[] = [];
  const ms = e.perfMsPerDay();
  out.push(`   M4 economy: ${fmt(ms, 4)} ms/day (target ≤ 0.06, fail > 0.08)${ms > 0.08 ? " ASSERT FAILED" : ""} · of which econ-core ${fmt(e.coreMsPerDay(), 4)} · famines ${e.stats.famines} · price spikes ${e.stats.spikes} · treaties signed ${e.stats.treatiesSigned} · orders ${e.stats.ordersApplied}`);
  { const b = e.perfBreakdown(); out.push(`     econ split (ms/day, last year): settlements ${fmt(b.settlements, 4)} (core ${fmt(b.core, 4)}) · baseline daily ${fmt(b.baseDaily, 4)} · realm months ${fmt(b.realms, 4)} (baseline ${fmt(b.baseRealm, 4)}, AI ${fmt(b.ai, 4)}) · treaties ${fmt(b.treaties, 4)} · Feira net ${fmt(b.net, 4)}`); }
  // World totals over every realm ledger (last month).
  const st = e.state();
  const prod = new Float64Array(30);
  const cons = new Float64Array(30);
  const priceSum = new Float64Array(30);
  let realms = 0;
  const seen = new Set<number>();
  for (let i = 0; i < st.n; i++) {
    if (st.sid[i] < 0 || seen.has(st.pol[i])) continue;
    seen.add(st.pol[i]);
    const t = e.realmTotals(st.pol[i]);
    if (!t) continue;
    realms++;
    for (let g = 0; g < 30; g++) {
      prod[g] += t.prod[g];
      cons[g] += t.cons[g];
      priceSum[g] += t.price[g];
    }
  }
  const names = ["grao", "peixe", "gado", "frutas", "sal", "madeira", "pedra", "argila", "la", "linho", "cobre", "estanho", "ferro", "ouro", "cavalos", "piche", "bronze", "ferramentas", "armas", "moveis", "tecidos", "ceramica", "pao", "vinho", "papel", "incenso", "seda", "tinturas", "joias", "especiarias"];
  const cells: string[] = [];
  const dead: string[] = [];
  for (let g = 0; g < 30; g++) {
    if (prod[g] > 0 || cons[g] > 0) cells.push(`${names[g]} ${fmt(prod[g], 0)}/${fmt(cons[g], 0)} @${fmt(realms ? priceSum[g] / realms : 0, 2)}`);
    if (prod[g] > 1 && cons[g] < prod[g] * 0.05) dead.push(names[g]);
    else if (prod[g] <= 0) dead.push(`${names[g]}(no source)`);
  }
  out.push(`   M4 goods (produced/consumed per month, mean price, ${realms} realms, ${st.n} slots): ${cells.join(" · ")}`);
  out.push(`   M4 goods without a working sink/source: ${dead.length ? dead.join(", ") : "none"}`);
  // Balance table: every good, world produced / consumed per month and mean price; none may be zero.
  const zero: string[] = [];
  const rows: string[] = [];
  for (let g = 0; g < 30; g++) {
    rows.push(`${names[g]} ${fmt(prod[g], 1)}/${fmt(cons[g], 1)}@${fmt(realms ? priceSum[g] / realms : 0, 2)}`);
    if (!(prod[g] > 0) || !(cons[g] > 0)) zero.push(names[g]);
  }
  out.push(`   M4 balance (world prod/cons per month @ mean price): ${rows.join(" | ")}`);
  out.push(`   M4 balance assert: ${zero.length ? `ASSERT FAILED (zero prod or cons: ${zero.join(", ")})` : "OK (all 30 goods produced and consumed)"}`);
  // Army consumption (§8) and LOD tiers (§9).
  let armed = 0;
  let supSum = 0;
  let supMin = 1;
  let starved = 0;
  const tiers = [0, 0, 0];
  let aiLots = 0;
  for (const pid of seen) {
    const rv = e.realmView(pid);
    if (!rv) continue;
    tiers[rv.tier] = (tiers[rv.tier] ?? 0) + 1;
    if (rv.armyPerKPop > 0) {
      armed++;
      supSum += rv.armySupply;
      if (rv.armySupply < supMin) supMin = rv.armySupply;
      if (rv.armySupply < 0.7) starved++;
    }
  }
  for (let i = 0; i < st.n; i++) {
    if (st.sid[i] < 0 || st.pol[i] === sim.crown.playerPolity) continue;
    const rv = e.realmView(st.pol[i]);
    if (!rv || rv.tier < 1) continue;
    for (let l = 0; l < 12; l++) if (st.lotBuilding[i * 12 + l] >= 0) aiLots++;
  }
  out.push(`   M4 army supply: ${armed} realms with hosts · mean supply ${fmt(armed ? supSum / armed : 1, 2)} · min ${fmt(supMin, 2)} (quality ×${fmt(0.7 + 0.3 * supMin, 2)}) · ${starved} under 0.7 · LOD tiers 0/1/2 = ${tiers[0]}/${tiers[1]}/${tiers[2]} · AI neighbour lots built ${aiLots}`);
  {
    const m = e.marketStats();
    out.push(`   M4 market: ${m.feiras} Feiras over ${realms} realms · ${m.routes} routes (${m.blocked} closed by war) · last month ${m.flows} organic flows, ${fmt(m.volume, 1)} units, tariffs ${fmt(m.tariffs, 2)}`);
    // M5 Teia: web size, multi-hop flows, transit and tolls, hubs; Rotas da Coroa and AI build refusals.
    const ex = e as unknown as { crownRouteCount?: () => number; stats?: { aiBuildRefused?: number } };
    out.push(`     Teia: ${m.nodes ?? m.feiras} nodes · ${m.edges ?? m.routes} edges (${m.closed ?? m.blocked} closed) · multi-hop flows ${m.multiHop ?? 0} · transit ${fmt(m.transit ?? 0, 1)} units · tolls ${fmt(m.tolls ?? 0, 2)} · hubs ${m.hubs ?? 0} · rotas da Coroa ${ex.crownRouteCount ? ex.crownRouteCount() : 0} · IA obras recusadas ${ex.stats?.aiBuildRefused ?? 0}`);
  }
  const p = sim.crown.playerPolity;
  if (p) {
    const pt = e.realmTotals(p);
    if (pt) out.push(`   M4 player output: ferro ${fmt(pt.prod[12], 2)} · armas ${fmt(pt.prod[18], 2)} · ferramentas ${fmt(pt.prod[17], 2)} · grão ${fmt(pt.prod[0], 1)} · comércio (tarifas) ${fmt(pt.budget.income.comercio, 2)}`);
    const t = e.realmTotals(p);
    if (t) {
      const b = t.budget;
      out.push(`   M4 player budget: Tesouro ${fmt(b.treasury, 0)} · capitação ${fmt(b.income.capitacao, 1)} · bens ${fmt(b.income.bens, 1)} · produção ${fmt(b.income.producao, 1)} · terra ${fmt(b.income.terra, 1)} · tratados ${fmt(b.income.tratados - b.expense.tratados, 1)} · subsídios −${fmt(b.expense.subsidios, 1)} · exército −${fmt(b.expense.exercito, 1)} · net ${fmt(b.net, 1)} · armySupply ${fmt(e.armySupply(p), 2)}`);
    }
  }
  return out;
}
