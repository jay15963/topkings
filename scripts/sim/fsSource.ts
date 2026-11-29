/**
 * Node data source for the headless harness: reads public/<path> from disk (same files the worker
 * fetches under basePath). Node-only — never imported by the game bundle.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SimDataSource } from "../../src/game/sim/world";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function fsDataSource(publicDir = path.join(ROOT, "public")): SimDataSource {
  const file = (p: string) => path.join(publicDir, p.replace(/^\//, ""));
  return {
    async bytes(p) {
      const b = await readFile(file(p));
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    },
    async json<T>(p: string) {
      return JSON.parse(await readFile(file(p), "utf8")) as T;
    },
  };
}
