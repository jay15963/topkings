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
 * - siege (M2a-2): a real war on the player (nearest bordering realm, or targetId) and an enemy host
 *   raised at its town nearest to the player, marching on the player's nearest town (the AI besieges it).
 * - occupation (M2a-2): the same war; the PLAYER raises a host at its town nearest to the enemy and it
 *   marches on the enemy's nearest town (siege card / occupation hatching on arrival).
 * - battle (M2a-3, Tormenta/Tremor from the battle card): both of the above at once, so the hosts meet.
 * - colonists (M2a-2): the player's largest town sends a column to the best free land 3–6 cells away.
 * Raising goes through war.applyOrder (manpower/Riqueza rules apply): a realm without men refuses.
 */
import { createRng, mixSeed } from "../../core/names";
import { MIN_ARMY_MEN, SIM_H, SIM_W, type PeaceTerms, type PolityId } from "../types";
import { kmBetween } from "../society/dmath";
import type { CrownShared } from "./shared";
import type { Diplomacy } from "./diplomacy";
import type { Dynasty } from "./dynasty";

export type DevScenarioKind = "rulerDeath" | "realmSplit" | "realmFall" | "aiPeace" | "siege" | "occupation" | "battle" | "colonists";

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
    case "siege":
    case "occupation":
    case "battle":
      return hostsMarch(o, day, sh, dip, player);
    case "colonists":
      return colonists(day, sh, player);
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

/** The player's enemy for the war scenarios: an existing war's, else the nearest bordering realm declares (real). */
function ensureWar(o: DevScenarioOrder, day: number, sh: CrownShared, dip: Diplomacy, player: PolityId): PolityId {
  const w = dip.wars.find((x) => (x.attackers.includes(player) || x.defenders.includes(player)) && (!o.targetId || x.attackers.includes(o.targetId) || x.defenders.includes(o.targetId)));
  if (w) {
    if (w.mode !== "real") w.mode = "real";
    return w.attackers.includes(player) ? w.defenders[0] : w.attackers[0];
  }
  let enemy = o.targetId && sh.isAlive(o.targetId) ? o.targetId : 0;
  if (!enemy) {
    const nb = sh.neighboursOf(player, new Set<number>());
    const me = sh.polity(player, day);
    let km = Infinity;
    for (const q of sh.polities(day)) {
      if (q.id === player || q.stage === "band" || !q.capitalId) continue;
      const k = me ? kmBetween(me.capitalLon, me.capitalLat, q.capitalLon, q.capitalLat) : 0;
      // Bordering realms first (+1e6 km for the others).
      const eff = nb.has(q.id) ? k : k + 1e6;
      if (eff < km || (eff === km && q.id < enemy)) {
        km = eff;
        enemy = q.id;
      }
    }
  }
  if (!enemy || dip.atWar(enemy, player)) return 0;
  dip.declare(enemy, player, day, "real", player);
  return enemy;
}

/** The settlement of `from` nearest to any settlement of `to`, and that settlement of `to`. */
function nearestPair(sh: CrownShared, from: PolityId, to: PolityId): [number, number] {
  const b = sh.bridge!;
  let best: [number, number] = [0, 0];
  let km = Infinity;
  for (const a of b.settlementsOf(from)) {
    const sa = b.settlement(a);
    // Hosts are raised only in fixed towns (stage >= 1); camps refuse with "invalid".
    if (!sa || sa.stage < 1) continue;
    for (const c of b.settlementsOf(to)) {
      const sc = b.settlement(c);
      if (!sc) continue;
      const k = kmBetween(sa.lon, sa.lat, sc.lon, sc.lat);
      if (k < km) {
        km = k;
        best = [a, c];
      }
    }
  }
  return best;
}

/** Raise a host of `p` at `fromSid` and march it (Marcha) on `toSid`. Returns the army id (0 = refused). */
function raiseAndMarch(sh: CrownShared, p: PolityId, fromSid: number, toSid: number, day: number): number {
  const war = sh.ctx.war;
  const b = sh.bridge!;
  const eco = war.economy(p);
  // 60 % of the manpower, capped by what the treasury can pay (raiseCost = 10 Riqueza per 1000 men).
  const afford = Math.floor(((eco?.riqueza ?? 0) * 0.9 * 1000) / 10);
  const men = Math.max(MIN_ARMY_MEN, Math.min(Math.floor((eco?.maoDeObra ?? 0) * 0.6), afford));
  const r = war.applyOrder({ kind: "raiseArmy", polityId: p, settlementId: fromSid, men }, day, "ai");
  const id = r.ok ? (r.createdId ?? 0) : 0;
  const t = b.settlement(toSid);
  if (!id || !t) return 0;
  war.applyOrder({ kind: "setPosture", polityId: p, armyId: id, posture: "marcha" }, day, "ai");
  war.applyOrder({ kind: "move", polityId: p, armyId: id, toLon: t.lon, toLat: t.lat }, day, "ai");
  return id;
}

function hostsMarch(o: DevScenarioOrder, day: number, sh: CrownShared, dip: Diplomacy, player: PolityId): DevResult {
  const enemy = ensureWar(o, day, sh, dip, player);
  if (!enemy) return { ok: false, reason: "invalid" };
  sh.dirtyPolities();
  let made = 0;
  if (o.scenario === "siege" || o.scenario === "battle") {
    const [from, to] = nearestPair(sh, enemy, player);
    if (from && to) made = raiseAndMarch(sh, enemy, from, to, day) || made;
  }
  if (o.scenario === "occupation" || o.scenario === "battle") {
    const [from, to] = nearestPair(sh, player, enemy);
    if (from && to) made = raiseAndMarch(sh, player, from, to, day) || made;
  }
  return made ? { ok: true, createdId: made } : { ok: false, reason: "invalid" };
}

function colonists(day: number, sh: CrownShared, player: PolityId): DevResult {
  const b = sh.bridge!;
  let from = 0;
  let pop = -1;
  for (const sid of b.settlementsOf(player)) {
    const s = b.settlement(sid);
    if (s && (s.pop > pop || (s.pop === pop && sid < from))) {
      pop = s.pop;
      from = sid;
    }
  }
  const src = from ? b.settlement(from) : null;
  if (!src) return { ok: false, reason: "invalid" };
  const grid = sh.ctx.world.grid;
  const cx = src.cell % SIM_W;
  const cy = (src.cell - cx) / SIM_W;
  let best = -1;
  let bestF = -1;
  for (let dy = -6; dy <= 6; dy++)
    for (let dx = -6; dx <= 6; dx++) {
      const r2 = dx * dx + dy * dy;
      if (r2 < 9 || r2 > 36) continue;
      const y = cy + dy;
      if (y < 1 || y >= SIM_H - 1) continue;
      const c = y * SIM_W + ((cx + dx + SIM_W) % SIM_W);
      if (!grid.playable[c] || !grid.land[c]) continue;
      const own = sh.ctx.field.owner[c];
      if (own && own !== player) continue;
      let near = false;
      for (let ny = -1; ny <= 1 && !near; ny++)
        for (let nx = -1; nx <= 1 && !near; nx++) if (b.settlementAt((y + ny) * SIM_W + ((cx + dx + nx + SIM_W) % SIM_W))) near = true;
      if (near) continue;
      if (grid.fertility[c] > bestF) {
        bestF = grid.fertility[c];
        best = c;
      }
    }
  if (best < 0) return { ok: false, reason: "invalid" };
  const lon = -180 + ((best % SIM_W) + 0.5) * (360 / SIM_W);
  const lat = 90 - (Math.floor(best / SIM_W) + 0.5) * (360 / SIM_W);
  const r = sh.ctx.war.applyOrder({ kind: "sendColonists", polityId: player, settlementId: from, toLon: lon, toLat: lat }, day, "player");
  return r.ok ? { ok: true, createdId: r.createdId } : { ok: false, reason: r.reason === "notImplemented" ? "notImplemented" : "invalid" };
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
