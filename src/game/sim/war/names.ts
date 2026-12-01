/**
 * pt-BR names of the war module (GDD §8 lore rules: no real names): hosts ("Hoste de Toruma",
 * "Segunda Hoste de Toruma"), colonist columns and battles ("Batalha do Vau de Toruma"). Owned by
 * sim-war. Pure text helpers (never feed sim state).
 */

const ORDINAL_F = ["", "Segunda", "Terceira", "Quarta", "Quinta", "Sexta", "Sétima", "Oitava", "Nona", "Décima"];

/** "Hoste de Toruma" (ordinal 1), "Segunda Hoste de Toruma"… */
export function hostName(shortName: string, ordinal: number): string {
  const o = ORDINAL_F[ordinal - 1] ?? `${ordinal}ª`;
  return o ? `${o} Hoste de ${shortName}` : `Hoste de ${shortName}`;
}

export function colonistsName(shortName: string): string {
  return `Colonos de ${shortName}`;
}

/** Contraction of "de" + the article of a place's head noun ("do Vau…", "das Colinas…"). */
const HEAD_ARTICLE: Record<string, string> = {
  Vau: "do",
  Margens: "das",
  Passo: "do",
  Garganta: "da",
  Colinas: "das",
  Outeiro: "do",
  Mata: "da",
  Bosque: "do",
  Brejos: "dos",
  Areias: "das",
  Dunas: "das",
  Praia: "da",
  Enseada: "da",
  Muros: "dos",
  Campos: "dos",
  Planície: "da",
};

/** "do Vau de Toruma" / "de Toruma" (unknown head). */
export function dePlace(place: string): string {
  const head = place.split(" ")[0];
  const a = HEAD_ARTICLE[head];
  return a ? `${a} ${place}` : `de ${place}`;
}

/** "no Vau de Toruma" / "em Toruma". */
export function emPlace(place: string): string {
  const head = place.split(" ")[0];
  const a = HEAD_ARTICLE[head];
  if (!a) return `em ${place}`;
  return `${a === "do" ? "no" : a === "da" ? "na" : a === "dos" ? "nos" : "nas"} ${place}`;
}

/** "Batalha do Vau de Toruma"; a later battle on the same field: "Segunda Batalha do Vau de Toruma". */
export function battleName(place: string, nth = 1): string {
  if (nth <= 1) return `Batalha ${dePlace(place)}`;
  return `${ORDINAL_F[nth - 1] ?? `${nth}ª`} Batalha ${dePlace(place)}`;
}

/** The place of a battle name ("Segunda Batalha das Margens de X" → "Margens de X"). */
export function battlePlace(name: string): string {
  return name.replace(/^(?:\S+ )?Batalha (?:do|da|dos|das|de) /, "");
}

/** "12 mil" / "800" (pt-BR, for Chronicle texts). */
export function menPt(n: number): string {
  if (n >= 1000) {
    const k = Math.round(n / 1000);
    return `${k} mil`;
  }
  return `${Math.round(n / 10) * 10}`;
}
