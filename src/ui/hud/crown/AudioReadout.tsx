"use client";

/**
 * Dev readout of the live audio (`?audiodebug=1`, never in production): AudioContext state, RMS level
 * of each bus and the master (dBFS), the war bed (scene war/battle and its two layer gains) and the
 * last sfx requests with what became of them (played / gap / locked / muted / suspended). Reads the
 * engine's dev handle `window.__topkingsAudio` (AudioEngine.levels() + .triggers).
 */
import { useEffect, useState } from "react";
import type { AudioEngine } from "@/game/audio/AudioEngine";

function engine(): AudioEngine | undefined {
  return (window as unknown as { __topkingsAudio?: AudioEngine }).__topkingsAudio;
}

export function audioReadoutRequested(): boolean {
  if (process.env.NODE_ENV === "production" || typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("audiodebug");
}

const db = (v: number) => (v <= -119 ? "  −∞" : v.toFixed(0).padStart(4));

export default function AudioReadout() {
  const [text, setText] = useState("áudio: aguardando…");
  useEffect(() => {
    const iv = window.setInterval(() => {
      const a = engine();
      if (!a) return setText("áudio: sem motor");
      const lv = a.levels();
      const last = a.triggers.slice(-7).map((t) => `${t.name}·${t.result}`);
      if (!lv) return setText(`áudio: bloqueado (sem gesto)\n${last.join("  ")}`);
      const b = lv.buses;
      const w = lv.warBed;
      setText(
        `ctx ${lv.state} · master ${db(b.master)} · música ${db(b.music)} · amb ${db(b.ambience)} · sfx ${db(b.sfx)} dBFS\n` +
          `guerra ${w.war.toFixed(2)} (drone ${w.drone.toFixed(3)}) · batalha ${w.battle.toFixed(2)} (rumor ${w.rumble.toFixed(3)})\n` +
          last.join("  "),
      );
    }, 250);
    return () => window.clearInterval(iv);
  }, []);
  return (
    <pre
      aria-hidden
      style={{
        position: "absolute",
        zIndex: 60,
        left: "50%",
        bottom: 4,
        translate: "-50% 0",
        margin: 0,
        padding: "4px 8px",
        maxWidth: "70vw",
        whiteSpace: "pre-wrap",
        font: "10px/1.35 ui-monospace, Consolas, monospace",
        color: "#e8f3d8",
        background: "rgba(10, 14, 8, 0.72)",
        borderRadius: 6,
        pointerEvents: "none",
      }}
    >
      {text}
    </pre>
  );
}
