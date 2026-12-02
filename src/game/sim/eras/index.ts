/**
 * M3 "Profundidade" — world eras on the a.S. calendar (GDD §8 "Calendário e contagem regressiva").
 * Owned by sim-eras.
 *
 * - Saara Verde: North Africa starts green (4000 a.S.) and dries between ~3500 and ~2500 a.S.
 *   (seeded ±60 years). Effect: the fertility of the Saara cells eases from a savanna value back to
 *   the baked desert value (grid.fertility is rewritten in place, once a year, before society.yearly).
 * - Minguante (500 a.S.): society fades the Nascentes; here, stored Lume evaporates 4%/year.
 * - Elipse (~300 a.S., seeded ±8): the sun is eaten for a day; Chronicle omen, one "ano sem colheita"
 *   (every cell's fertility ×0.88 for that year), every realm loses 20% of its Lume, and the sages
 *   draw the descent point (a cone that narrows until Year 0: snapshot `descent`).
 * - Século Calado (100 a.S.): oracles fall silent one per decade (Chronicle omens), Lume evaporates
 *   10%/year (20% in the last decade).
 *
 * Deterministic and stateless: every effect is a pure function of the day + world seed, so the codec
 * only stores the applied year (validated on load) and `sync(day)` re-derives the grid after a resume.
 */
import { DAYS_PER_YEAR, START_YEAR_AS } from "../../core/types";
import { createRng, mixSeed } from "../../core/names";
import { SIM_CELL_DEG, SIM_H, SIM_W, type ChronicleEvent, type PolityId, type PolityInfo, type SimGrid, type StateCodec, type StateReader, type StateWriter } from "../types";

export type EraKey = "auge" | "saaraSeca" | "plena" | "minguante" | "elipse" | "seculoCalado";

/** Era info for UI / render (snapshot `era`). */
export interface EraView {
  key: EraKey;
  /** pt-BR label ("" for the unnamed middle ages). */
  label: string;
  yearAS: number;
  /** 1 = Saara fully green, 0 = dry (render may tint the Saara cells). */
  saaraGreen: number;
  /** Fraction of stored Lume lost per year in this era (0..0.2). */
  lumeDecay: number;
  /** True during the Elipse year ("ano sem colheita"). */
  eclipse: boolean;
  /** Era colour grade for the renderer: [r, g, b, strength 0..1]. */
  tint: [number, number, number, number];
  /** After the Elipse: where the sages say the god will descend, and the cone radius (km) that narrows to 0 at Year 0. */
  descent: { lon: number; lat: number; radiusKm: number } | null;
  /** Oracles still speaking (Século Calado: 10 → 0); -1 before it. */
  oracles: number;
}

export interface ErasDeps {
  grid: SimGrid;
  seed: number;
  /** Chronicle emission (society bridge); null with stand-in societies. */
  emit(): ((e: Omit<ChronicleEvent, "id">) => number) | null;
  polities(): PolityInfo[];
  spendLume(p: PolityId, amount: number): boolean;
  placeName?(cell: number): string;
}

export interface ErasApi {
  /** Re-derive the grid for the year of `day` (construction, resume). Emits nothing. */
  sync(day: number): void;
  /** Year boundary (doy 0), BEFORE society.yearly: grid update, Lume decay, Chronicle events. */
  yearly(day: number): void;
  view(day: number): EraView;
  checksum(h: number): number;
  readonly codec: StateCodec;
}

const ELIPSE_FERT = 0.88;
const ELIPSE_LUME_LOSS = 0.2;
const MINGUANTE_AS = 500;
const CALADO_AS = 100;
const DESCENT_KM0 = 2600;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const yearOf = (day: number) => START_YEAR_AS - Math.floor(day / DAYS_PER_YEAR);
const fnv = (h: number, v: number) => Math.imul((h ^ (v | 0)) >>> 0, 16777619) >>> 0;

export function createEras(deps: ErasDeps): ErasApi {
  const { grid } = deps;
  const rng = createRng(mixSeed(deps.seed, "eras"));
  const dryStart = 3500 + rng.int(-60, 60);
  const dryEnd = 2500 + rng.int(-60, 60);
  const elipseYear = 300 + rng.int(-8, 8);
  const fert = grid.fertility as Float32Array;
  const base = new Float32Array(fert);

  // Saara cells: North Africa desert band, soft edges, greener to the south and near water courses.
  const sCells: number[] = [];
  const sGreen: number[] = [];
  const y0 = Math.floor(((90 - 34) / 180) * SIM_H);
  const y1 = Math.floor(((90 - 13) / 180) * SIM_H);
  const x0 = Math.floor(((-18 + 180) / 360) * SIM_W);
  const x1 = Math.floor(((36 + 180) / 360) * SIM_W);
  for (let y = y0; y <= y1; y++) {
    const lat = 90 - (y + 0.5) * SIM_CELL_DEG;
    const south = smooth((30 - lat) / 14); // 0 at 30°N, 1 at 16°N
    const edgeLat = smooth((34 - lat) / 3) * smooth((lat - 13) / 2.5);
    for (let x = x0; x <= x1; x++) {
      const c = y * SIM_W + x;
      if (grid.land[c] < 128 || base[c] >= 0.34) continue;
      const lon = -180 + (x + 0.5) * SIM_CELL_DEG;
      const edge = edgeLat * smooth((lon + 18) / 4) * smooth((36 - lon) / 4);
      let hh = Math.imul(c ^ deps.seed, 0x9e3779b1) >>> 0;
      hh = Math.imul(hh ^ (hh >>> 15), 0x85ebca6b) >>> 0;
      const n = ((hh >>> 8) & 0xffff) / 65535;
      const high = grid.elevM[c] > 1400 ? 0.6 : 1;
      const target = (0.3 + 0.2 * south + 0.1 * n) * high;
      if (target <= base[c]) continue;
      sCells.push(c);
      sGreen.push(base[c] + (target - base[c]) * edge);
    }
  }

  let appliedYear = Number.NaN;
  let appliedG = -1;
  let appliedEclipse = false;

  const greenAt = (y: number) => smooth((y - dryEnd) / Math.max(1, dryStart - dryEnd));

  function apply(y: number): void {
    const g = Math.round(greenAt(y) * 1000) / 1000;
    const ecl = y === elipseYear;
    if (ecl !== appliedEclipse) {
      const k = ecl ? ELIPSE_FERT : 1;
      for (let c = 0; c < fert.length; c++) fert[c] = base[c] * k;
      appliedEclipse = ecl;
      appliedG = -1;
    }
    if (g !== appliedG) {
      const k = ecl ? ELIPSE_FERT : 1;
      for (let i = 0; i < sCells.length; i++) {
        const c = sCells[i];
        fert[c] = (base[c] + (sGreen[i] - base[c]) * g) * k;
      }
      appliedG = g;
    }
    appliedYear = y;
  }

  const lumeDecayAt = (y: number) => (y <= 0 ? 0 : y <= 10 ? 0.2 : y <= CALADO_AS ? 0.1 : y <= MINGUANTE_AS ? 0.04 : 0);

  function descent(): { lon: number; lat: number } {
    const ns = grid.nascentes;
    if (!ns.length) return { lon: 35, lat: 31 };
    const r = createRng(mixSeed(deps.seed, "eras", "descent"));
    // Weighted by power: the god comes down where the Lume once ran strongest.
    let tot = 0;
    for (const n of ns) tot += n.power;
    let k = r.next() * tot;
    for (const n of ns) {
      k -= n.power;
      if (k <= 0) return { lon: n.lon, lat: n.lat };
    }
    const n = ns[ns.length - 1];
    return { lon: n.lon, lat: n.lat };
  }
  const desc = descent();

  function emit(day: number, y: number, type: ChronicleEvent["type"], importance: 0 | 1 | 2 | 3, lon: number, lat: number, name: string, title: string, text: string, cause: string): void {
    const e = deps.emit();
    if (!e) return;
    e({
      day,
      yearAS: y,
      type,
      actors: [],
      actorNames: [],
      lineages: [],
      place: { lon, lat, name },
      causes: [{ kind: "fate", text: cause, weight: 1 }],
      title,
      text,
      importance,
      category: "omen",
    });
  }

  function decayLume(rate: number): void {
    if (rate <= 0) return;
    const list = deps.polities();
    for (const p of list) {
      const loss = Math.floor(p.lume * rate);
      if (loss >= 1) deps.spendLume(p.id, loss);
    }
  }

  function yearly(day: number): void {
    const y = yearOf(day);
    apply(y);
    decayLume(y === elipseYear ? ELIPSE_LUME_LOSS : lumeDecayAt(y));
    if (y === dryStart) {
      emit(day, y, "saara", 2, 12, 23, "Saara Verde", "O Saara Verde começa a secar", `Em ${y} a.S., as chuvas do sul faltaram outra vez; os lagos do Saara Verde recuaram e a savana começou a virar areia.`, "as chuvas se afastaram");
    } else if (y === Math.round((dryStart + dryEnd) / 2)) {
      emit(day, y, "saara", 1, 12, 23, "Saara Verde", "O Saara se divide", `Em ${y} a.S., metade do Saara Verde já era deserto; os rebanhos desceram para os rios e os oásis.`, "a seca avança");
    } else if (y === dryEnd) {
      emit(day, y, "saara", 2, 12, 23, "Saara", "O Saara Verde é só memória", `Em ${y} a.S., o último lago do Saara secou. Onde houve capim e girafas, só o vento conta a história.`, "a areia venceu");
    } else if (y === MINGUANTE_AS - 1) {
      emit(day, y, "eraOmen", 1, desc.lon, desc.lat, "", "O Lume guardado evapora", `Em ${y} a.S., os tesouros de Lume começaram a se desfazer nas mãos dos reis, como orvalho ao sol.`, "o Minguante");
    } else if (y === elipseYear) {
      const nm = deps.placeName?.(Math.floor(((90 - desc.lat) / 180) * SIM_H) * SIM_W + (Math.floor(((desc.lon + 180) / 360) * SIM_W) % SIM_W)) ?? "";
      emit(day, y, "elipse", 3, desc.lon, desc.lat, nm, "A Elipse", `Em ${y} a.S., o sol foi engolido ao meio-dia. Naquele ano as colheitas falharam em toda parte, o Lume dos reis minguou, e os sábios traçaram no chão o lugar onde o deus vai descer${nm ? `: perto de ${nm}` : ""}.`, "o sol escureceu");
    } else if (y === CALADO_AS) {
      emit(day, y, "seculoCalado", 3, desc.lon, desc.lat, "", "Começa o Século Calado", `Em ${y} a.S., os oráculos baixaram a voz. Restam cem anos até o Silêncio, e cada década levará um deles.`, "o Silêncio se aproxima");
    } else if (y > 0 && y < CALADO_AS && y % 10 === 0) {
      const left = y / 10 - 1;
      const ns = grid.nascentes;
      const r = createRng(mixSeed(deps.seed, "eras", "oracle", y));
      const n = ns.length ? ns[r.int(0, ns.length - 1)] : null;
      emit(
        day,
        y,
        "oracleSilenced",
        2,
        n ? n.lon : desc.lon,
        n ? n.lat : desc.lat,
        "",
        left ? `Um oráculo se cala (restam ${left})` : "O último oráculo se cala",
        left
          ? `Em ${y} a.S., um oráculo parou no meio de uma frase e nunca mais falou. Restam ${left}.`
          : `Em ${y} a.S., o último oráculo se calou. Dez anos de silêncio antes do Silêncio.`,
        "o Século Calado",
      );
    }
  }

  function view(day: number): EraView {
    const y = yearOf(day);
    const g = greenAt(y);
    let key: EraKey;
    let label: string;
    let tint: [number, number, number, number];
    if (y <= CALADO_AS) {
      key = "seculoCalado";
      label = "O Século Calado";
      tint = [0.55, 0.6, 0.72, 0.18 + 0.22 * (1 - Math.max(0, y) / CALADO_AS)];
    } else if (y <= elipseYear) {
      key = "elipse";
      label = "A Elipse";
      tint = [0.62, 0.48, 0.28, y === elipseYear ? 0.45 : 0.12];
    } else if (y <= MINGUANTE_AS) {
      key = "minguante";
      label = "O Minguante";
      tint = [0.52, 0.42, 0.7, 0.1 + 0.08 * ((MINGUANTE_AS - y) / (MINGUANTE_AS - elipseYear))];
    } else if (y > dryStart) {
      key = "auge";
      label = "O Lume no auge";
      tint = [1, 0.86, 0.5, 0.08];
    } else if (y > dryEnd) {
      key = "saaraSeca";
      label = "O Saara Verde seca";
      tint = [0.95, 0.78, 0.5, 0.06];
    } else {
      key = "plena";
      label = "";
      tint = [1, 1, 1, 0];
    }
    const after = y <= elipseYear;
    return {
      key,
      label,
      yearAS: y,
      saaraGreen: Math.round(g * 1000) / 1000,
      lumeDecay: y === elipseYear ? ELIPSE_LUME_LOSS : lumeDecayAt(y),
      eclipse: y === elipseYear,
      tint,
      descent: after ? { lon: desc.lon, lat: desc.lat, radiusKm: Math.round((DESCENT_KM0 * Math.max(0, y)) / elipseYear) } : null,
      oracles: y <= CALADO_AS ? Math.max(0, Math.ceil(y / 10) - 1) : -1,
    };
  }

  const codec: StateCodec = {
    version: 1,
    save(w: StateWriter) {
      w.i32(Number.isNaN(appliedYear) ? -99999 : appliedYear);
    },
    load(r: StateReader) {
      const y = r.i32();
      if (y !== -99999) apply(y);
    },
  };

  apply(START_YEAR_AS);

  return {
    sync(day: number) {
      apply(yearOf(day));
    },
    yearly,
    view,
    checksum(h: number) {
      h = fnv(h, Number.isNaN(appliedYear) ? 0 : appliedYear);
      h = fnv(h, Math.round(appliedG * 1000));
      return fnv(h, appliedEclipse ? 1 : 0);
    },
    codec,
  };
}
