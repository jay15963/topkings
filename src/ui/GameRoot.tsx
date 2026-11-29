"use client";

/**
 * Orchestrates the M0 game: loads the world, owns the single frame loop, and wires
 * time ↔ renderer ↔ audio ↔ HUD through the Bus. Modules never import each other directly
 * except through the contracts in src/game/core.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Bus } from "@/game/core/bus";
import { AudioEngine } from "@/game/audio/AudioEngine";
import { startClockFromQuery, TimeController } from "@/game/time/TimeController";
import type { Speed } from "@/game/core/types";
import { WorldRenderer } from "@/game/render/WorldRenderer";
import { loadWorld, type WorldData } from "@/game/world/WorldData";
import { OmenScheduler } from "@/game/demo/omens";
import { registerServiceWorker } from "@/game/pwa/registerSW";
import TitleScreen from "./TitleScreen";
import Astrolabe from "./hud/Astrolabe";
import TopBar from "./hud/TopBar";
import NoticeStack from "./hud/NoticeStack";
import { exposeDebugHandle } from "./hud/hudStore";
import styles from "./GameRoot.module.css";

type Phase = "loading" | "title" | "leaving" | "playing";

interface Core {
  bus: Bus;
  time: TimeController;
  audio: AudioEngine;
}

/**
 * Start-up URL params (harmless in production; used by screenshots and tests):
 * - `?skip=1` jumps straight into the map;
 * - `?run=1` starts the clock running at speed 1 (the game otherwise opens paused);
 * - `?speed=N` (1..5) sets the starting speed (with or without run);
 * - `?day=N` starts the calendar on game day N (the HUD date and the renderer's sun/seasons follow).
 */
interface StartParams {
  skip: boolean;
  run: boolean;
  speed: Speed | null;
  day: number | null;
}

function readStartParams(): StartParams {
  if (typeof window === "undefined") return { skip: false, run: false, speed: null, day: null };
  const q = new URLSearchParams(window.location.search);
  const dayRaw = q.get("day");
  const day = dayRaw !== null && dayRaw !== "" && Number.isFinite(Number(dayRaw)) ? Math.max(0, Number(dayRaw)) : null;
  const { run, speed } = startClockFromQuery(q);
  return { skip: q.has("skip"), run, speed, day };
}

function useCore(): Core {
  // Lazy state initialiser: created once per mount, stable across renders.
  const [core] = useState<Core>(() => {
    const bus = new Bus();
    const time = new TimeController(bus);
    const { day, speed } = readStartParams();
    if (day !== null) time.setDay(day);
    if (speed !== null) time.setSpeed(speed, false);
    return { bus, time, audio: new AudioEngine() };
  });
  return core;
}

async function enterFullscreenLandscape(): Promise<void> {
  try {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
  } catch {
    /* iOS Safari and some embeds refuse; the PWA install covers it. */
  }
  try {
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await orientation.lock?.("landscape");
  } catch {
    /* Not supported (iOS) or not fullscreen. */
  }
}

export default function GameRoot() {
  const { bus, time, audio } = useCore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WorldRenderer | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [progress, setProgress] = useState(0);
  const [portrait, setPortrait] = useState(false);

  // Debug: ?skip=1 jumps straight into the map, ?run=1 starts unpaused (see readStartParams).
  const [start] = useState(readStartParams);
  const skipTitle = start.skip;

  // Load the world and create the renderer behind the title screen.
  useEffect(() => {
    let cancelled = false;
    let renderer: WorldRenderer | null = null;
    let omens: OmenScheduler | null = null;
    let raf = 0;
    let last = performance.now();
    let sceneTimer = 0;

    loadWorld((p) => !cancelled && setProgress(p)).then((world: WorldData) => {
      if (cancelled || !canvasRef.current) return;
      renderer = new WorldRenderer(canvasRef.current, world, {
        onTwoFingerTap: () => time.togglePause("user"),
        onBandChange: (band, previous) => bus.emit("bandChange", { band, previous }),
        onCamera: (camera) => bus.emit("camera", camera),
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
      rendererRef.current = renderer;
      omens = new OmenScheduler(bus, time, world.nascentes);
      setPhase(skipTitle ? "playing" : "title");
      if (start.run) time.resume("user");

      const frame = (now: number) => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        time.update(dt);
        renderer!.update(dt, time.state);
        sceneTimer += dt;
        if (sceneTimer > 0.1) {
          sceneTimer = 0;
          const s = renderer!.getSceneStats();
          const t = time.state;
          audio.setScene({
            paused: t.paused,
            speed: t.speed,
            band: s.camera.band,
            widthKm: s.camera.widthKm,
            seaFraction: s.seaFraction,
            nightFraction: s.nightFraction,
            mountainFraction: s.mountainFraction,
          });
        }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      omens?.dispose();
      renderer?.dispose();
      rendererRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sound routing: the only place that maps game events to one-shot sounds.
  useEffect(() => {
    const offs = [
      bus.on("pauseChange", ({ paused, reason }) => {
        // Menu pauses are announced by the menu's own open/close sounds.
        if (reason === "visibility" || reason === "orientation" || reason === "menu") return;
        audio.play(paused ? (reason === "auto" ? "seal" : "pause") : "resume");
      }),
      bus.on("speedChange", ({ speed }) => audio.play("speed", { speed })),
      bus.on("notice", (n) => {
        if (!n.paused) audio.play("notice");
      }),
      bus.on("bandChange", () => audio.play("rustle")),
      bus.on("sfx", ({ name, speed }) => audio.play(name, { speed })),
      bus.on("flyTo", ({ lon, lat, widthKm }) => {
        rendererRef.current?.flyTo(lon, lat, widthKm);
        audio.play("flyTo");
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, audio]);

  // Pause when hidden; resize; portrait guard.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        time.pause("visibility");
        audio.suspend();
      } else {
        audio.resume();
      }
    };
    const onResize = () => {
      rendererRef.current?.resize();
      const isPortrait = window.innerHeight > window.innerWidth && window.innerWidth < 900;
      setPortrait(isPortrait);
      if (isPortrait) time.pause("orientation");
    };
    onResize();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, [time, audio]);

  // Dev handle: window.__topkings.{time,bus,resume,pause} (stripped in production).
  useEffect(
    () =>
      exposeDebugHandle({
        bus,
        time,
        resume: () => time.resume("user"),
        pause: () => time.pause("user"),
        setDay: (day: number) => time.setDay(day),
      }),
    [bus, time],
  );

  // Persist storage for the installed PWA (iOS evicts non-persisted sites after 7 days idle).
  useEffect(() => {
    navigator.storage?.persist?.().catch(() => {});
    registerServiceWorker();
  }, []);

  const onStart = useCallback(async () => {
    setPhase("leaving");
    await audio.unlock();
    audio.play("awaken");
    void enterFullscreenLandscape();
    window.setTimeout(() => {
      setPhase("playing");
      time.setSpeed(3);
    }, 1600);
  }, [audio, time]);

  // Skipped title: unlock audio on the first interaction anyway.
  useEffect(() => {
    if (!skipTitle) return;
    const unlock = () => void audio.unlock();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, [skipTitle, audio]);

  return (
    <div className={styles.root}>
      <canvas ref={canvasRef} className={styles.canvas} />
      {phase === "playing" && (
        <div className={styles.hud}>
          <TopBar bus={bus} time={time} audio={audio} />
          <NoticeStack bus={bus} time={time} />
          <Astrolabe bus={bus} time={time} />
        </div>
      )}
      {phase !== "playing" && (
        <TitleScreen progress={progress} ready={phase === "title"} leaving={phase === "leaving"} onStart={onStart} />
      )}
      {portrait && (
        <div className={styles.rotate}>
          <div className={styles.rotateIcon} aria-hidden />
          <p>Gire o aparelho</p>
        </div>
      )}
    </div>
  );
}
