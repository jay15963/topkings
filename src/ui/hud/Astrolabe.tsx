// STUB — replaced by the time/HUD module. Keep the props.
"use client";

import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";

export interface AstrolabeProps {
  bus: Bus;
  time: TimeController;
  leftHanded?: boolean;
}

export default function Astrolabe({ time }: AstrolabeProps) {
  return (
    <button
      style={{ position: "absolute", right: 24, bottom: 20, width: 72, height: 72, borderRadius: "50%" }}
      onClick={() => time.togglePause()}
    >
      ⏸
    </button>
  );
}
