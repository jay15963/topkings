/** What render-political consumes from a snapshot (a real SimSnapshot or the dev fake in ./fake.ts). */
import type { CultureInfo, PolityInfo, SimSnapshot, TransferFx } from "../../sim/types";

export type PolityLite = Pick<
  PolityInfo,
  "id" | "name" | "shortName" | "color" | "stage" | "cultureId" | "lume" | "unrest" | "label"
> &
  Partial<Pick<PolityInfo, "capitalLon" | "capitalLat" | "area" | "pop">>;

export interface PoliticalInput {
  /** Changes whenever new data arrives. */
  key: number;
  /** RGBA8 SIM_W×SIM_H (see FIELD_FLAG); only valid during the update that consumes it. */
  field: Uint8Array;
  dirty: [number, number, number, number] | null;
  polities: PolityLite[];
  transfers: TransferFx[];
  cultures: CultureInfo[] | null;
  /** Culture id per cell (SIM_W×SIM_H), null = unchanged; only valid during the update that consumes it. */
  culture?: Uint16Array | null;
}

export function inputFromSnapshot(s: SimSnapshot): PoliticalInput {
  return {
    key: s.seq,
    field: s.field,
    dirty: s.dirty,
    polities: s.polities,
    transfers: s.transfers,
    cultures: s.cultures,
    culture: s.culture,
  };
}
