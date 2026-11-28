// STUB — replaced by the renderer module (it owns how baked data is loaded). Keep the public API.
import type { Nascente } from "../core/types";

export interface WorldData {
  nascentes: Nascente[];
  /** Implementation-specific payload (textures, polylines…) owned by the renderer. */
  [key: string]: unknown;
}

export async function loadWorld(onProgress?: (p: number) => void): Promise<WorldData> {
  onProgress?.(1);
  return { nascentes: [] };
}
