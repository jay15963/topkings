// STUB — replaced by the time/HUD module. Keep the props.
"use client";

import type { Bus } from "@/game/core/bus";
import type { AudioEngine } from "@/game/audio/AudioEngine";
import type { TimeController } from "@/game/time/TimeController";

export interface TopBarProps {
  bus: Bus;
  time: TimeController;
  audio: AudioEngine;
}

export default function TopBar(_props: TopBarProps) {
  return null;
}
