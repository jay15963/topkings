/**
 * The in-memory Crônica (every notice, including silenced ones) as a React hook.
 * Re-renders only when a new entry arrives. Future Crônica UI (M1, key C) builds on this.
 */
import { useSyncExternalStore } from "react";
import type { ChronicleEntry, TimeController } from "@/game/time/TimeController";

export function useChronicle(time: TimeController): readonly ChronicleEntry[] {
  useSyncExternalStore(
    (fn) => time.onChronicle(fn),
    () => time.chronicleVersion,
    () => time.chronicleVersion,
  );
  return time.chronicle;
}

export type { ChronicleEntry };
