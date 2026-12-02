/**
 * M3 one-shots (cisma, elipse, era, letter, Lume moments) on the shared bus "sfx" channel. Their names
 * are not in core's SfxName union yet; AudioEngine.play routes them to playExtra (audio/engine/m3sounds).
 */
import type { Bus } from "@/game/core/bus";
import type { SfxName } from "@/game/core/types";
import type { M3SfxName } from "@/game/audio/engine/m3sounds";

export function m3Sfx(bus: Bus, name: M3SfxName): void {
  bus.emit("sfx", { name: name as unknown as SfxName });
}
