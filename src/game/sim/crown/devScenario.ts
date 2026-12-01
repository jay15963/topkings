/**
 * DEV scenarios on the real seed (docs/M2-SPEC.md §12 "scripted scenarios"; protocol `devScenario`):
 * force a rare dynasty moment so its sheets can be exercised and screenshotted in the real game.
 * Owned by sim-crown.
 *
 * The worker accepts the message only in development builds and turns it into a LOGGED order record
 * (`kind: "devScenario"`), applied at the day boundary like any player order: replays (`--orders`)
 * and resumes reproduce it exactly. Production builds never send it (SimClient and the worker both
 * drop it), so nothing here can run in a published game.
 *
 * - rulerDeath: the ruler dies today → "rulerDied" + "rulerCrowned" (Leis "succession").
 * - realmSplit: the realm's farthest settlements secede (a real M1 secession: daughter polity of the
 *   same lineage) → "Seguir o herdeiro?" (DynastyInfo.heirChoices, decision halt).
 * - realmFall: every realm of the lineage is taken by its strongest neighbour → "Fim da linhagem".
 * - aiPeace: an AI enemy at war with the player offers peace (a war is declared on the player first if
 *   there is none) → the peace letter (Aceitar/Recusar).
 */
import { createRng, mixSeed } from "../../core/names";
import { SIM_H, SIM_W, type PeaceTerms, type PolityId } from "../types";
import { kmBetween } from "../society/dmath";
import type { CrownShared } from "./shared";
import type { Diplomacy } from "./diplomacy";
import type { Dynasty } from "./dynasty";

export type DevScenarioKind = "rulerDeath" | "realmSplit" | "realmFall" | "aiPeace";

/** The logged record's order (not in the public Order union: dev only, replayed by the crown). */
export interface DevScenarioOrder {
  kind: "devScenario";
  polityId: PolityId;
  scenario: DevScenarioKind;
  targetId?: PolityId;
  terms?: PeaceTerms;
}

export function isDevScenarioOrder(o: unknown): o is DevScenarioOrder {
  return !!o && typeof o === "object" && (o as { kind?: unknown }).kind === "devScenario";
}

/** Society engine internals the split needs (M1 secession). Dev only: never on a production path. */
interface EngineSplit {
  livePolity(id: number): { id: number; settlements: { id: number; lon: number; lat: number; mobile?: boolean }[]; capital: { id: number; lon: number; lat: number } | null } | null;
  secede(m: unknown, grp: unknown[], day: number, year: number, rng: unknown): void;
}

export interface DevResult {
  ok: boolean;
  reason?: "invalid" | "noDynasty" | "notImplemented";
  createdId?: number;
}

export function runDevScenario(o: DevScenarioOrder, day: number, sh: CrownShared, dip: Diplomacy, dyn: Dynasty, player: PolityId): DevResult {
  const r = dyn.rec;
  if (!r || r.status === "extinct" || !player) return { ok: false, reason: "noDynasty" };
  const b = sh.bridge;
  if (!b) return { ok: false, reason: "notImplemented" };
  switch (o.scenario) {
    case "rulerDeath": {
      if (r.status !== "ruling") return { ok: false, reason: "invalid" };
      dyn.rulerDies(day);
      return { ok: true };
    }
    case "realmSplit":
      return realmSplit(day, sh, dyn, player);
    case "realmFall":
      return realmFall(day, sh, dyn);
    case "aiPeace":
      return aiPeace(o, day, sh, dip, player);
  }
  return { ok: false, reason: "invalid" };
}

function realmSplit(day: number, sh: CrownShared, dyn: Dynasty, player: PolityId): DevResult {
  const b = sh.bridge!;
  const eng = (sh.ctx.society as unknown as { engine?: EngineSplit }).engine;
  if (!eng || typeof eng.secede !== "function") return { ok: false, reason: "notImplemented" };
  let m = eng.livePolity(player);
  if (!m || !m.capital) return { ok: false, reason: "invalid" };
  // A one-settlement realm first gets a second village nearby (M1 placement rules decide where).
  if (m.settlements.length < 2) {
    const cap = b.settlement(m.capital.id);
    if (cap) {
      const cx = cap.cell % SIM_W;
      const cy = (cap.cell - cx) / SIM_W;
      let made = 0;
      for (let rad = 3; rad <= 8 && !made; rad++)
        for (let k = 0; k < 16 && !made; k++) {
          const dx = Math.round(rad * DIRS[k][0]);
          const dy = Math.round(rad * DIRS[k][1]);
          const y = cy + dy;
          if (y < 0 || y >= SIM_H) continue;
          const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
          const own = sh.ctx.field.owner[c];
          if (own && own !== player) continue;
          made = b.foundSettlement(player, c, Math.max(400, Math.floor(cap.pop * 0.3)), day);
        }
    }
    m = eng.livePolity(player);
    if (!m || m.settlements.length < 2) return { ok: false, reason: "invalid" };
  }
  const cap = m.capital!;
  // The farthest half of the provinces (at least one) rise together.
  const rest = m.settlements.filter((s) => s !== m!.capital && !s.mobile);
  rest.sort((a, c) => kmBetween(c.lon, c.lat, cap.lon, cap.lat) - kmBetween(a.lon, a.lat, cap.lon, cap.lat) || a.id - c.id);
  const grp = rest.slice(0, Math.max(1, Math.floor(rest.length / 2)));
  if (!grp.length) return { ok: false, reason: "invalid" };
  const year = 4000 - Math.floor(day / 365);
  eng.secede(m, grp, day, year, createRng(mixSeed(sh.ctx.world.seed, "devSplit", day)));
  sh.dirtyPolities();
  // The daughter is born now: offer "Seguir o herdeiro?" at once (the yearly check would wait).
  dyn.checkSplit(day);
  return { ok: true };
}

function realmFall(day: number, sh: CrownShared, dyn: Dynasty): DevResult {
  const b = sh.bridge!;
  const lineage = dyn.rec!.lineageId;
  sh.dirtyPolities();
  const mine = sh.polities(day).filter((p) => p.lineageId === lineage && sh.isAlive(p.id));
  mine.sort((a, c) => a.id - c.id);
  const nb = new Set<number>();
  for (const p of mine) {
    // The conqueror: the most populous bordering realm of another lineage, else the nearest one.
    sh.neighboursOf(p.id, nb);
    let to = 0;
    let best = -1;
    for (const q of sh.polities(day)) {
      if (q.lineageId === lineage || !nb.has(q.id) || q.stage === "band") continue;
      if (q.pop > best || (q.pop === best && q.id < to)) {
        best = q.pop;
        to = q.id;
      }
    }
    if (!to) {
      let km = Infinity;
      for (const q of sh.polities(day)) {
        if (q.lineageId === lineage || !q.capitalId || q.stage === "band") continue;
        const k = kmBetween(p.capitalLon, p.capitalLat, q.capitalLon, q.capitalLat);
        if (k < km || (k === km && q.id < to)) {
          km = k;
          to = q.id;
        }
      }
    }
    if (!to) continue;
    const ids = b.settlementsOf(p.id).slice().sort((a, c) => a - c);
    for (const sid of ids) {
      const s = b.settlement(sid);
      if (!s) continue;
      b.transferSettlement(sid, to, day, "peace", true);
      b.pushTransfer({ kind: "stamp", day, polityId: to, fromIds: [p.id], lon: s.lon, lat: s.lat, radiusKm: 90, eventId: 0 });
    }
    sh.dirtyPolities();
  }
  dyn.checkRealm(day);
  return { ok: dyn.rec?.status === "extinct" || !sh.isAlive(mine[0]?.id ?? 0) };
}

function aiPeace(o: DevScenarioOrder, day: number, sh: CrownShared, dip: Diplomacy, player: PolityId): DevResult {
  let w = dip.wars.find((x) => (x.attackers.includes(player) || x.defenders.includes(player)) && (!o.targetId || x.attackers.includes(o.targetId) || x.defenders.includes(o.targetId))) ?? null;
  if (!w) {
    // No war: the nearest bordering realm (or targetId) declares one on the player first.
    let enemy = o.targetId && sh.isAlive(o.targetId) ? o.targetId : 0;
    if (!enemy) {
      const nb = sh.neighboursOf(player, new Set<number>());
      const me = sh.polity(player, day);
      let km = Infinity;
      for (const q of sh.polities(day)) {
        if (q.id === player || !nb.has(q.id) || q.stage === "band" || !q.capitalId) continue;
        const k = me ? kmBetween(me.capitalLon, me.capitalLat, q.capitalLon, q.capitalLat) : 0;
        if (k < km || (k === km && q.id < enemy)) {
          km = k;
          enemy = q.id;
        }
      }
    }
    if (!enemy || dip.atWar(enemy, player)) return { ok: false, reason: "invalid" };
    w = dip.declare(enemy, player, day, "real", player);
  }
  const enemy = w.attackers.includes(player) ? w.defenders[0] : w.attackers[0];
  for (const x of dip.offers.slice()) if (x.warId === w.id && x.from === enemy) dip.offers.splice(dip.offers.indexOf(x), 1);
  const offer = dip.offer(w.id, enemy, player, o.terms === "cede" ? "cede" : "white", day, true);
  return { ok: true, createdId: offer.id };
}

/** 16 compass directions (unit vectors, sim cell steps). */
const DIRS: [number, number][] = [];
for (let k = 0; k < 16; k++) {
  // Tabled (no Math.sin/cos in sim code): octagon points + midpoints, normalized by sqrt.
  const base = [
    [1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1],
    [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1],
  ][k];
  const n = Math.sqrt(base[0] * base[0] + base[1] * base[1]);
  DIRS.push([base[0] / n, base[1] / n]);
}
