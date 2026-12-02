"use client";
/**
 * Mount once in the HUD: <CodexLayer bus={bus} />. Binds the bus for codex sfx and renders
 * the Enciclopédia window (opened by openEncyclopedia(entryId?) or F1).
 */
import { useEffect, type ReactNode } from "react";
import type { Bus } from "@/game/core/bus";
import { bindCodexBus, closeAllTips } from "./codexStore";
import { Encyclopedia } from "./Encyclopedia";

export function CodexLayer({ bus }: { bus: Bus }): ReactNode {
  useEffect(() => {
    bindCodexBus(bus);
    return () => {
      bindCodexBus(null);
      closeAllTips();
    };
  }, [bus]);
  return <Encyclopedia />;
}

export default CodexLayer;
