/**
 * Faith module (M3 "Profundidade", GDD §8 Numes): full pantheons, Cisma, sincretismo, Numes
 * Apagados and the coarse Fé field. Owned by sim-faith.
 *
 * Deterministic: integer field math, stateless seeded streams (`mixSeed(worldSeed, "faith", ...)`),
 * iteration by ascending id. Structure changes yearly; the field updates monthly on a 128×64 grid
 * (16 samples per faith cell, ~130k reads). Everything it holds is saved by its codec.
 */
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { createRng, mixSeed } from "../../core/names";
import { readJson, writeJson } from "../save/codec";
import { fnvWord } from "../world/math";
import {
  SIM_W,
  simLatOf,
  simLonOf,
  type ChronicleCause,
  type ChronicleEvent,
  type ChronicleEventType,
  type CultureInfo,
  type InfluenceField,
  type NumeInfo,
  type PolityId,
  type RGB,
  type SocietyApi,
  type SocietyBridge,
  type StateCodec,
} from "../types";
import {
  CONQUEST_ABSORB_YEARS,
  CONTACT_PER_YEAR,
  FAITH_CELLS,
  FAITH_EFFECT_MIN,
  FAITH_H,
  FAITH_LOYALTY_OTHER,
  FAITH_LOYALTY_SAME,
  FAITH_SCALE,
  FAITH_W,
  SCHISM_CHANCE,
  SCHISM_MIN_YEARS,
  SYNCRETISM_CHANCE,
  SYNCRETISM_CONTACT_YEARS,
  type FaithApi,
  type FaithSnapshot,
  type PantheonInfo,
} from "./types";

export * from "./types";

export interface FaithDeps {
  seed: number;
  society: SocietyApi;
  field: InfluenceField;
  bridge: SocietyBridge | null;
}

interface SavedState {
  nextId: number;
  pantheons: PantheonInfo[];
  numeP: [number, number][];
  dark: number[];
  darkCell: [number, number][];
  contactYears: [number, number][];
  zeroYears: [number, number][];
  lastCell: [number, number][];
}

const pairKey = (a: number, b: number) => (a < b ? a * 65536 + b : b * 65536 + a);
const yearAS = (day: number) => START_YEAR_AS - Math.floor(day / DAYS_PER_YEAR);
const yearPhrase = (day: number) => {
  const y = yearAS(day);
  return y <= 0 ? "No Ano 0" : `Em ${y} a.S.`;
};

/** Faith colours: luminous, slightly pastel hues (golden-angle spread), distinct from realm inks. */
function faithColor(seed: number, id: number): RGB {
  const h = ((mixSeed(seed, "faithHue", id) % 3600) / 10 + id * 137.508) % 360;
  const s = 0.62;
  const l = 0.6;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export function createFaith(deps: FaithDeps): FaithApi {
  const { society, field } = deps;
  const seedBase = deps.seed;

  let nextId = 1;
  const pantheons = new Map<number, PantheonInfo>();
  const numeP = new Map<number, number>();
  const dark = new Set<number>();
  /** Dark Nume → faith cell of its last land (haunted ruins). */
  const darkCell = new Map<number, number>();
  const contactYears = new Map<number, number>();
  const zeroYears = new Map<number, number>();
  /** Pantheon → last faith cell it dominated. */
  const lastCell = new Map<number, number>();
  // Field (saved).
  const dom = new Uint16Array(FAITH_CELLS);
  const inten = new Uint8Array(FAITH_CELLS);
  // Transient (rebuilt monthly / yearly; not saved: recomputed before use).
  const contactMonth = new Map<number, number>();
  const polityP = new Map<number, number>();
  let rev = 1;
  let sentRev = 0;

  const rng = (...parts: Array<string | number>) => createRng(mixSeed(seedBase, "faith", ...parts));

  function freeSlot(): number {
    const used = new Uint8Array(256);
    for (const p of pantheons.values()) if (p.state === "vivo") used[p.slot] = 1;
    for (let s = 1; s < 256; s++) if (!used[s]) return s;
    return 255;
  }

  function newPantheon(name: string, rootCulture: number, foundingCulture: number, day: number, parentId: number): PantheonInfo {
    const id = nextId++;
    const p: PantheonInfo = {
      id,
      slot: freeSlot(),
      name,
      parentId,
      rootCulture,
      foundingCulture,
      bornDay: day,
      changedDay: day,
      numeIds: [],
      merged: [],
      color: faithColor(seedBase, id),
      state: "vivo",
      cells: 0,
    };
    pantheons.set(id, p);
    rev++;
    return p;
  }

  function emit(
    day: number,
    type: ChronicleEventType,
    importance: 0 | 1 | 2 | 3,
    actors: PolityId[],
    place: { lon: number; lat: number; name: string },
    causes: ChronicleCause[],
    title: string,
    text: string,
  ): void {
    const b = deps.bridge;
    if (!b) return;
    const lineages: number[] = [];
    const names: string[] = [];
    const pols = society.polities();
    for (const a of actors) {
      const l = society.lineageOf(a);
      if (l && !lineages.includes(l)) lineages.push(l);
      const info = pols.find((x) => x.id === a);
      names.push(info ? info.name : "");
    }
    const e: Omit<ChronicleEvent, "id"> = {
      day,
      yearAS: yearAS(day),
      type,
      actors: actors.slice(0, 4),
      actorNames: names.slice(0, 4),
      lineages,
      place,
      causes,
      title: title.length > 40 ? title.slice(0, 39) + "…" : title,
      text,
      importance,
      category: "omen",
    };
    b.emitEvent(e);
  }

  function rootOf(culture: number, cultures: Map<number, CultureInfo>): number {
    let c = cultures.get(culture);
    let guard = 0;
    while (c && c.parentId && cultures.has(c.parentId) && guard++ < 64) c = cultures.get(c.parentId);
    return c ? c.id : culture;
  }

  function isDescendant(culture: number, ancestor: number, cultures: Map<number, CultureInfo>): boolean {
    let c = cultures.get(culture);
    let guard = 0;
    while (c && guard++ < 64) {
      if (c.id === ancestor) return true;
      c = c.parentId ? cultures.get(c.parentId) : undefined;
    }
    return false;
  }

  function headName(p: PantheonInfo, numes: Map<number, NumeInfo>): string {
    for (const id of p.numeIds) if (!dark.has(id)) return numes.get(id)?.name ?? "";
    return numes.get(p.numeIds[0])?.name ?? "";
  }

  function placeOf(p: PantheonInfo, cultures: Map<number, CultureInfo>): { lon: number; lat: number; name: string } {
    const c = lastCell.get(p.id);
    if (c !== undefined) {
      const cell = (Math.floor(c / FAITH_W) * FAITH_SCALE + FAITH_SCALE / 2) * SIM_W + (c % FAITH_W) * FAITH_SCALE + FAITH_SCALE / 2;
      return { lon: simLonOf(cell), lat: simLatOf(cell), name: p.name };
    }
    const cu = cultures.get(p.foundingCulture);
    return { lon: cu?.hearthLon ?? 0, lat: cu?.hearthLat ?? 0, name: p.name };
  }

  function actorsOf(p: PantheonInfo): PolityId[] {
    const out: PolityId[] = [];
    for (const [pol, pid] of polityP) if (pid === p.id) out.push(pol);
    return out.sort((a, b) => a - b);
  }

  function rebuildPolityMap(): void {
    polityP.clear();
    for (const pol of society.polities()) {
      if (!pol.numeId) continue;
      const pid = numeP.get(pol.numeId);
      if (pid) polityP.set(pol.id, pid);
    }
  }

  function moveNumes(from: PantheonInfo, to: PantheonInfo, ids: number[]): void {
    for (const id of ids) {
      numeP.set(id, to.id);
      if (!to.numeIds.includes(id)) to.numeIds.push(id);
    }
    from.numeIds = from.numeIds.filter((id) => !ids.includes(id));
    to.numeIds.sort((a, b) => a - b);
  }

  function retire(p: PantheonInfo): void {
    p.state = "apagado";
    p.cells = 0;
    rev++;
  }

  // ------------------------------------------------------------------ yearly: structure + effects
  function yearly(day: number): void {
    const numeList = society.numes();
    if (!numeList.length && !pantheons.size) return;
    const numes = new Map<number, NumeInfo>();
    for (const n of numeList) numes.set(n.id, n);
    const cultures = new Map<number, CultureInfo>();
    for (const c of society.cultures()) cultures.set(c.id, c);

    // 1. Every Nume joins a pantheon: its parent's, else its culture family's, else a new one.
    const sorted = numeList.slice().sort((a, b) => a.id - b.id);
    for (const n of sorted) {
      if (numeP.has(n.id)) continue;
      let pid = n.parentId ? numeP.get(n.parentId) ?? 0 : 0;
      if (pid && pantheons.get(pid)?.state !== "vivo") pid = 0;
      const root = rootOf(n.cultureId, cultures);
      if (!pid) {
        for (const p of pantheons.values()) if (p.state === "vivo" && p.rootCulture === root) { pid = p.id; break; }
      }
      const p = pid ? pantheons.get(pid)! : newPantheon(`Panteão de ${n.name}`, root, n.cultureId, day, 0);
      p.numeIds.push(n.id);
      p.numeIds.sort((a, b) => a - b);
      numeP.set(n.id, p.id);
      rev++;
    }
    rebuildPolityMap();

    // 2. Numes Apagados: society's faded ones, and the forgotten (no people worships them any more).
    const worshipped = new Set<number>();
    for (const pol of society.polities()) if (pol.numeId) worshipped.add(pol.numeId);
    for (const n of sorted) {
      if (dark.has(n.id)) continue;
      const faded = n.state === "apagado";
      const forgotten = !worshipped.has(n.id) && day - n.bornDay > 30 * DAYS_PER_YEAR && !n.polityIds.some((id) => deps.bridge?.isAlive(id));
      if (!faded && !forgotten) continue;
      dark.add(n.id);
      const pid = numeP.get(n.id) ?? 0;
      const lc = lastCell.get(pid);
      if (lc !== undefined) darkCell.set(n.id, lc);
      rev++;
      if (forgotten && !faded) {
        const p = pantheons.get(pid);
        const pl = p ? placeOf(p, cultures) : { lon: 0, lat: 0, name: "" };
        emit(
          day,
          "numeFaded",
          1,
          [],
          { ...pl, name: n.name },
          [{ kind: "faith", text: "sem um povo que o chame", weight: 1 }],
          `${n.name} é esquecido`,
          `${yearPhrase(day)}, sem um povo que o chamasse, ${n.fullName} tornou-se um Nume Apagado; dizem que assombra as ruínas onde foi cultuado.`,
        );
      }
    }
    for (const p of pantheons.values()) {
      if (p.state === "vivo" && p.numeIds.length && p.numeIds.every((id) => dark.has(id))) retire(p);
    }

    // 3. Cisma: Numes of a diverged culture break away (≥ SCHISM_MIN_YEARS after the last change).
    const live = [...pantheons.values()].filter((p) => p.state === "vivo").sort((a, b) => a.id - b.id);
    for (const p of live) {
      if (day - p.changedDay < SCHISM_MIN_YEARS * DAYS_PER_YEAR) continue;
      const groups = new Map<number, number[]>();
      for (const id of p.numeIds) {
        const n = numes.get(id);
        // Only daughter cultures diverge from within; Numes taken in by sincretismo/conquest stay.
        if (!n || dark.has(id) || n.cultureId === p.foundingCulture || p.adopted?.includes(id)) continue;
        if (!isDescendant(n.cultureId, p.foundingCulture, cultures)) continue;
        const g = groups.get(n.cultureId) ?? [];
        g.push(id);
        groups.set(n.cultureId, g);
      }
      if (!groups.size) continue;
      const living = p.numeIds.filter((id) => !dark.has(id)).length;
      if (living < 2) continue;
      if (!rng("schism", p.id, day).chance(SCHISM_CHANCE)) continue;
      let best = 0;
      let bestIds: number[] = [];
      for (const c of [...groups.keys()].sort((a, b) => a - b)) {
        const g = groups.get(c)!;
        if (g.length > bestIds.length) { best = c; bestIds = g; }
      }
      // Every Nume of that culture or its daughters goes with the heresy.
      const ids = p.numeIds.filter((id) => {
        const n = numes.get(id);
        return n && !dark.has(id) && !p.adopted?.includes(id) && isDescendant(n.cultureId, best, cultures);
      });
      if (!ids.length || ids.length >= living) continue;
      const head = numes.get(ids[0])!;
      const np = newPantheon(`Panteão de ${head.name}`, p.rootCulture, best, day, p.id);
      moveNumes(p, np, ids);
      p.changedDay = day;
      const lc = lastCell.get(p.id);
      if (lc !== undefined) lastCell.set(np.id, lc);
      rebuildPolityMap();
      emit(
        day,
        "numeSplit",
        2,
        actorsOf(np),
        placeOf(np, cultures),
        [{ kind: "faith", text: "as preces já não soam iguais", weight: 1 }],
        `Cisma: nasce o ${np.name}`,
        `${yearPhrase(day)}, os fiéis de ${head.fullName} romperam com o ${p.name}. Para os antigos é heresia; para os novos, o ${np.name}.`,
      );
    }

    // 4. Sincretismo (long border contact) and conquest absorption.
    const yearContacts = new Map<number, number>();
    for (const [k, v] of contactMonth) yearContacts.set(k, v);
    contactMonth.clear();
    const keys = new Set<number>([...contactYears.keys(), ...yearContacts.keys()]);
    for (const k of [...keys].sort((a, b) => a - b)) {
      const v = yearContacts.get(k) ?? 0;
      const y = (contactYears.get(k) ?? 0) + (v >= CONTACT_PER_YEAR ? 1 : -1);
      if (y <= 0) contactYears.delete(k);
      else contactYears.set(k, y);
    }
    for (const k of [...contactYears.keys()].sort((a, b) => a - b)) {
      if ((contactYears.get(k) ?? 0) < SYNCRETISM_CONTACT_YEARS) continue;
      const a = pantheons.get(Math.floor(k / 65536));
      const b = pantheons.get(k % 65536);
      if (!a || !b || a.state !== "vivo" || b.state !== "vivo") { contactYears.delete(k); continue; }
      // Heresy never reconciles: a Cisma's two halves do not merge back.
      if (a.parentId === b.id || b.parentId === a.id) continue;
      if (!rng("syncretism", k, day).chance(SYNCRETISM_CHANCE)) continue;
      const [big, small] = a.cells >= b.cells ? [a, b] : [b, a];
      const na = headName(big, numes);
      const nb = headName(small, numes);
      const oldBig = big.name;
      const oldSmall = small.name;
      big.adopted = [...(big.adopted ?? []), ...small.numeIds];
      moveNumes(small, big, small.numeIds.slice());
      big.merged.push(small.id);
      big.name = `Panteão de ${na}-${nb}`;
      big.changedDay = day;
      retire(small);
      contactYears.delete(k);
      rebuildPolityMap();
      emit(
        day,
        "numeBorn",
        2,
        actorsOf(big),
        placeOf(big, cultures),
        [{ kind: "faith", text: "séculos de preces na mesma fronteira", weight: 1 }],
        `Sincretismo: ${na}-${nb}`,
        `${yearPhrase(day)}, depois de séculos lado a lado, o ${oldBig} e o ${oldSmall} se fundiram: ${na}-${nb} é invocado nos dois altares.`,
      );
    }
    for (const p of [...pantheons.values()].filter((x) => x.state === "vivo").sort((x, y) => x.id - y.id)) {
      const z = p.cells === 0 ? (zeroYears.get(p.id) ?? 0) + 1 : 0;
      if (z) zeroYears.set(p.id, z);
      else zeroYears.delete(p.id);
      const lc = lastCell.get(p.id);
      if (z < CONQUEST_ABSORB_YEARS || lc === undefined) continue;
      const conq = pantheons.get(dom[lc]);
      zeroYears.delete(p.id);
      if (!conq || conq.id === p.id || conq.state !== "vivo") continue;
      const victim = p.name;
      conq.adopted = [...(conq.adopted ?? []), ...p.numeIds];
      moveNumes(p, conq, p.numeIds.slice());
      conq.merged.push(p.id);
      retire(p);
      rebuildPolityMap();
      emit(
        day,
        "numeFaded",
        2,
        actorsOf(conq),
        placeOf(conq, cultures),
        [{ kind: "faith", text: "a terra dos seus fiéis foi tomada", weight: 1 }],
        `O ${victim} se curva`,
        `${yearPhrase(day)}, perdida a terra dos seus fiéis, o ${victim} foi absorvido pelo ${conq.name}: seus Numes agora servem a outros deuses.`,
      );
    }

    // 5. Effects: loyalty in same-faith land, unrest in other-faith land.
    const b = deps.bridge;
    if (b) {
      for (const pol of [...polityP.keys()].sort((x, y) => x - y)) {
        const own = polityP.get(pol)!;
        for (const sid of b.settlementsOf(pol)) {
          const s = b.settlement(sid);
          if (!s) continue;
          const fc = faithCellOf(s.cell);
          const d = dom[fc];
          if (!d || inten[fc] < FAITH_EFFECT_MIN) continue;
          b.addLoyalty(sid, d === own ? FAITH_LOYALTY_SAME : FAITH_LOYALTY_OTHER);
        }
      }
    }
  }

  function faithCellOf(cell: number): number {
    const x = (cell % SIM_W) >> 3;
    const y = Math.floor(cell / SIM_W) >> 3;
    return y * FAITH_W + x;
  }

  // ------------------------------------------------------------------ monthly: the Fé field
  // Perf (M3): dense polity → pantheon lookup and a 16-slot tally per faith cell (no Maps in the
  // 8192 × 16 sample loop). Same result as the Map version: max count, ties to the smaller id.
  let pidOf = new Int32Array(4096);
  const tallyId = new Int32Array(16);
  const tallyN = new Int32Array(16);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for the module API
  function monthly(_day: number): void {
    if (!pantheons.size) return;
    rebuildPolityMap();
    let maxPol = 0;
    for (const k of polityP.keys()) if (k > maxPol) maxPol = k;
    if (maxPol >= pidOf.length) pidOf = new Int32Array(Math.max(maxPol + 1, pidOf.length * 2));
    for (const [k, v] of polityP) pidOf[k] = v;
    const pidLen = pidOf.length;
    const owner = field.owner;
    let changed = false;
    for (const p of pantheons.values()) p.cells = 0;
    // Dead pantheons' faith passes to their absorber (resolved once per month, not per cell).
    const deadTo = new Map<number, number>();
    for (const q of pantheons.values()) {
      if (q.state === "vivo") continue;
      let to = 0;
      for (const p of pantheons.values()) if (p.state === "vivo" && p.merged.includes(q.id)) { to = p.id; break; }
      deadTo.set(q.id, to);
    }
    for (let fy = 0; fy < FAITH_H; fy++) {
      for (let fx = 0; fx < FAITH_W; fx++) {
        const fc = fy * FAITH_W + fx;
        let best = 0;
        let bestN = 0;
        let nt = 0;
        for (let sy = 1; sy < FAITH_SCALE; sy += 2) {
          const row = (fy * FAITH_SCALE + sy) * SIM_W + fx * FAITH_SCALE;
          for (let sx = 1; sx < FAITH_SCALE; sx += 2) {
            const o = owner[row + sx];
            if (!o || o >= pidLen) continue;
            const pid = pidOf[o];
            if (!pid) continue;
            let t = 0;
            while (t < nt && tallyId[t] !== pid) t++;
            if (t === nt) { tallyId[nt] = pid; tallyN[nt++] = 0; }
            const n = ++tallyN[t];
            if (n > bestN || (n === bestN && pid < best)) { best = pid; bestN = n; }
          }
        }
        const d0 = dom[fc];
        if (!best && !d0 && !inten[fc]) continue; // no faith here and none arriving: unchanged
        const target = Math.min(255, bestN * 16);
        const i0 = inten[fc];
        let d1 = d0;
        let i1 = i0;
        if (d0 && pantheons.get(d0)?.state !== "vivo") {
          // A merged pantheon's faith passes to its absorber; a dark one fades.
          const to = deadTo.get(d0) ?? 0;
          d1 = to;
          if (!to) i1 = i0 >> 1;
        }
        if (best === d1 || (!d1 && best)) {
          d1 = best;
          i1 = i1 + ((target - i1) >> 2) + (target > i1 ? 1 : 0);
        } else if (best) {
          // Fé atravessa fronteiras: the old faith lingers, eroding under the new rulers.
          i1 -= 6 + bestN * 2;
          if (i1 < 24) { d1 = best; i1 = target >> 1; }
        } else {
          i1 -= 3; // abandoned land: faith slowly fades
        }
        if (i1 <= 0) { i1 = 0; d1 = 0; }
        if (i1 > 255) i1 = 255;
        if (d1 !== d0 || i1 !== i0) changed = true;
        dom[fc] = d1;
        inten[fc] = i1;
        if (d1 && i1 >= 48) {
          const p = pantheons.get(d1);
          if (p) { p.cells++; lastCell.set(d1, fc); }
        }
      }
    }
    // Border contacts (sincretismo).
    for (let fy = 0; fy < FAITH_H; fy++) {
      for (let fx = 0; fx < FAITH_W; fx++) {
        const fc = fy * FAITH_W + fx;
        const a = dom[fc];
        if (!a || inten[fc] < 48) continue;
        const r = fy * FAITH_W + ((fx + 1) % FAITH_W);
        const b = dom[r];
        if (b && b !== a && inten[r] >= 48) { const k = pairKey(a, b); contactMonth.set(k, (contactMonth.get(k) ?? 0) + 1); }
        if (fy + 1 < FAITH_H) {
          const dn = fc + FAITH_W;
          const c = dom[dn];
          if (c && c !== a && inten[dn] >= 48) { const k = pairKey(a, c); contactMonth.set(k, (contactMonth.get(k) ?? 0) + 1); }
        }
      }
    }
    for (const k of polityP.keys()) pidOf[k] = 0;
    if (changed) rev++;
  }

  function checksum(h: number): number {
    if (!pantheons.size) return h;
    h = fnvWord(h, nextId);
    for (const p of [...pantheons.values()].sort((a, b) => a.id - b.id)) {
      h = fnvWord(h, p.id);
      h = fnvWord(h, p.slot | (p.state === "vivo" ? 256 : 0));
      h = fnvWord(h, p.changedDay);
      h = fnvWord(h, p.cells);
      for (const n of p.numeIds) h = fnvWord(h, n);
      h = fnvWord(h, p.adopted?.length ?? 0);
    }
    for (const d of [...dark].sort((a, b) => a - b)) h = fnvWord(h, d);
    for (const [k, v] of [...contactYears].sort((a, b) => a[0] - b[0])) h = fnvWord(fnvWord(h, k), v);
    for (let i = 0; i < FAITH_CELLS; i++) h = fnvWord(h, dom[i] | (inten[i] << 16));
    return h;
  }

  function pantheonOf(polity: PolityId): number {
    return polityP.get(polity) ?? 0;
  }

  function faithAt(cell: number) {
    const fc = faithCellOf(cell);
    return { pantheon: dom[fc], intensity: inten[fc] };
  }

  function drainSnapshot(force = false): FaithSnapshot | null {
    if (!force && rev === sentRev) return null;
    if (!pantheons.size) return null;
    sentRev = rev;
    const texture = new Uint8Array(FAITH_CELLS * 4);
    const palette = new Uint8Array(256 * 4);
    const slotOf = new Map<number, number>();
    for (const p of pantheons.values()) {
      if (p.state !== "vivo") continue;
      slotOf.set(p.id, p.slot);
      palette[p.slot * 4] = p.color[0];
      palette[p.slot * 4 + 1] = p.color[1];
      palette[p.slot * 4 + 2] = p.color[2];
      palette[p.slot * 4 + 3] = 255;
    }
    for (let fc = 0; fc < FAITH_CELLS; fc++) {
      const d = dom[fc];
      const o = fc * 4;
      texture[o] = slotOf.get(d) ?? 0;
      texture[o + 1] = texture[o] ? inten[fc] : 0;
      const x = fc % FAITH_W;
      const r = fc - x + ((x + 1) % FAITH_W);
      const dn = fc + FAITH_W < FAITH_CELLS ? fc + FAITH_W : fc;
      if (d && ((dom[r] && dom[r] !== d) || (dom[dn] && dom[dn] !== d))) texture[o + 3] = 255;
    }
    // Haunted ruins of Numes Apagados (radius 1 faith cell).
    for (const c of darkCell.values()) {
      const cx = c % FAITH_W;
      const cy = Math.floor(c / FAITH_W);
      for (let dy = -1; dy <= 1; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= FAITH_H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const o = (y * FAITH_W + ((cx + dx + FAITH_W) % FAITH_W)) * 4 + 2;
          texture[o] = Math.max(texture[o], dx || dy ? 140 : 255);
        }
      }
    }
    return {
      rev,
      w: FAITH_W,
      h: FAITH_H,
      texture,
      palette,
      pantheons: [...pantheons.values()].sort((a, b) => a.id - b.id).map((p) => ({ ...p, numeIds: p.numeIds.slice(), merged: p.merged.slice(), adopted: p.adopted?.slice(), color: [...p.color] as RGB })),
      darkNumes: [...dark].sort((a, b) => a - b),
    };
  }

  const codec: StateCodec = {
    version: 1,
    save(w) {
      const s: SavedState = {
        nextId,
        pantheons: [...pantheons.values()],
        numeP: [...numeP],
        dark: [...dark],
        darkCell: [...darkCell],
        contactYears: [...contactYears],
        zeroYears: [...zeroYears],
        lastCell: [...lastCell],
      };
      writeJson(w, s);
      w.array(dom);
      w.array(inten);
      writeJson(w, [...contactMonth]);
    },
    load(r) {
      const s = readJson<SavedState>(r);
      nextId = s.nextId;
      pantheons.clear();
      for (const p of s.pantheons) pantheons.set(p.id, p);
      numeP.clear();
      for (const [k, v] of s.numeP) numeP.set(k, v);
      dark.clear();
      for (const d of s.dark) dark.add(d);
      darkCell.clear();
      for (const [k, v] of s.darkCell) darkCell.set(k, v);
      contactYears.clear();
      for (const [k, v] of s.contactYears) contactYears.set(k, v);
      zeroYears.clear();
      for (const [k, v] of s.zeroYears) zeroYears.set(k, v);
      lastCell.clear();
      for (const [k, v] of s.lastCell) lastCell.set(k, v);
      r.arrayInto(dom);
      r.arrayInto(inten);
      contactMonth.clear();
      for (const [k, v] of readJson<[number, number][]>(r)) contactMonth.set(k, v);
      rebuildPolityMap();
      rev++;
      sentRev = 0;
    },
  };

  return { monthly, yearly, checksum, pantheonOf, faithAt, drainSnapshot, codec };
}
