// STUB — replaced by the time/HUD module. Keep the props.
"use client";

import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";

export interface NoticeStackProps {
  bus: Bus;
  time: TimeController;
}

export default function NoticeStack(_props: NoticeStackProps) {
  return null;
}
