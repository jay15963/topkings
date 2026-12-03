/**
 * M5 Teia — optional tails of the economy codec (docs/M5-TEIA-SPEC.md §10). The economy codec stays
 * v6 so older saves keep loading: new state is APPENDED after the legacy layout, each block opened by a
 * magic word, and read only when the reader still has bytes. A save from before the Teia simply ends
 * after the legacy Feira net → defaults (web rebuilt on the next slot 0, no Rotas da Coroa).
 * Order (always both, written by new code): net legacy → TEIA tail (market.ts) → ROTA tail (index.ts).
 */
import type { StateReader } from "../types";

/** "TEIA" little-endian: the web tail written by the Feira net (market.ts). */
export const TEIA_TAIL_MAGIC = 0x41494554;
/** "ROTA": Rotas da Coroa + per-realm freight accumulators (crownRoutes.ts via index.ts). */
export const ROTA_TAIL_MAGIC = 0x41544f52;

/** Bytes left in the reader (BufferReader exposes `remaining`; any other reader = 0 → defaults). */
export function readerRemaining(r: StateReader): number {
  const n = (r as unknown as { remaining?: number }).remaining;
  return typeof n === "number" && n > 0 ? n : 0;
}
