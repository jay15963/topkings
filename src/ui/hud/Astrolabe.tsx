"use client";

/**
 * O Astrolábio (GDD §2): the time HUD in the right thumb zone.
 *
 * - 72 px pause button: a turning sun while time runs; when paused the moon slides over it and
 *   the centre becomes an eclipse with a slowly pulsing gold corona.
 * - Calendar ring with the four seasons in watercolour (rotates half a turn when the camera
 *   crosses into the southern hemisphere) and a gold hand that turns with the year.
 * - Arc of five moons (48 px targets, 90°, r 110) from the left (1) to the top (5).
 *   Tap = choose speed and resume; drag from the centre to a moon = choose; long-press = Leis do Tempo.
 * - Keyboard: Space, 1–5, +/−, Tab (next notice), F (fullscreen).
 *
 * Per-frame motion never touches React state: the bus 'time' event writes CSS transforms of
 * small, separately composited layers (hand, sun) through refs.
 */
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Bus } from "@/game/core/bus";
import { SPEED_DAYS_PER_SECOND, type PauseReason, type Speed } from "@/game/core/types";
import type { TimeController } from "@/game/time/TimeController";
import { MONTH_START_DAY, SEASON_START_DAY, SEASONS, type Season } from "@/game/time/calendar";
import { createRng } from "@/game/core/names";
import { GoldDefs } from "./GoldDefs";
import { annularSector, arcPath, moonLitPath, SPEED_PHASE, svgId } from "./glyphs";
import { exposeDebugHandle, haptic, hud, prefersReducedMotion, shortcutsBlocked, toggleFullscreen, useLeftHanded, useMenuOpen } from "./hudStore";
import { SPEED_NAME, SPEED_RHYTHM } from "./labels";
import styles from "./Astrolabe.module.css";

export interface AstrolabeProps {
  bus: Bus;
  time: TimeController;
  leftHanded?: boolean;
}

// Geometry (px; the instrument centre is the origin).
const BOX = 320;
const C = BOX / 2;
const R_FACE = 33;
const R_BEZEL = 36.5;
const R_RING_IN = 37.5;
const R_RING_OUT = 50;
const R_RIM = 54;
const R_MOONS = 110;
const R_MOON = 18;
const BAND = 26;
const CLEAR = 24;
const LONG_PRESS_MS = 560;
const LONG_CIRC = 2 * Math.PI * (R_BEZEL + 3.2);
const SPEEDS: Speed[] = [1, 2, 3, 4, 5];

/** Moon angle in maths degrees (0 = right, 90 = up): 180 (left) for speed 1 … 90 (top) for 5. */
const moonMathAngle = (s: Speed) => 180 - (s - 1) * 22.5;

function moonXY(s: Speed, dir: number) {
  const a = (moonMathAngle(s) * Math.PI) / 180;
  return { x: dir * Math.cos(a) * R_MOONS, y: -Math.sin(a) * R_MOONS };
}

/** Screen-angle (SVG, clockwise from +x) of the moon arc ends for a handedness. */
function arcScreenAngles(dir: number, pad: number): [number, number] {
  return dir > 0 ? [180 - pad, 270 + pad] : [-90 - pad, 0 + pad];
}

const SEASON_COLOR: Record<Season, { wash: string; edge: string }> = {
  primavera: { wash: "#78b98f", edge: "#2f7d5b" },
  verao: { wash: "#efc45e", edge: "#b07a1e" },
  outono: { wash: "#d0703f", edge: "#8e2f14" },
  inverno: { wash: "#86a9d9", edge: "#2c4f9a" },
};

const SPECKS = (() => {
  const rng = createRng("astrolabio-pirita");
  return Array.from({ length: 22 }, () => {
    const a = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(rng.next()) * (R_FACE - 3);
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, r: rng.range(0.35, 0.95), o: rng.range(0.35, 0.9), tw: rng.chance(0.35) };
  });
})();

const dayToScreenDeg = (d: number) => (d / 365) * 360 - 90;

type Region = "disc" | "moon" | "clear";

interface Gesture {
  id: number;
  region: Region;
  startX: number;
  startY: number;
  cx: number;
  cy: number;
  moved: boolean;
  longFired: boolean;
  moon: Speed | null;
  timer: number;
  showTimer: number;
}

export default function Astrolabe({ bus, time, leftHanded }: AstrolabeProps) {
  const uid = svgId(useId());
  const left = useLeftHanded(leftHanded);
  const menuOpen = useMenuOpen();
  const dir = left ? -1 : 1;

  const [speed, setSpeed] = useState<Speed>(() => time.state.speed);
  /** M2a: speed cap (GDD §2 "vel. máx. 1 durante a batalha"); moons above it are chained. */
  const [cap, setCap] = useState<number>(() => time.maxSpeed);
  const [paused, setPaused] = useState(() => time.state.paused);
  const [reason, setReason] = useState<PauseReason | null>(() => time.pauseReason);
  const [southern, setSouthern] = useState(false);
  const [hover, setHover] = useState<Speed | null>(null);
  const [pressed, setPressed] = useState<Speed | null>(null);
  const [dragTarget, setDragTarget] = useState<Speed | null>(null);
  const [dragging, setDragging] = useState(false);
  const [longPress, setLongPress] = useState(false);
  const [sealPulse, setSealPulse] = useState(0);
  const [flare, setFlare] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const handRef = useRef<HTMLDivElement>(null);
  const sunRef = useRef<HTMLDivElement>(null);
  const sparkRef = useRef<HTMLDivElement>(null);
  const dragLineRef = useRef<SVGLineElement>(null);
  const dragDotRef = useRef<SVGCircleElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const dirRef = useRef(dir);
  const hoverRef = useRef<Speed | null>(null);
  const dragTargetRef = useRef<Speed | null>(null);
  const lastTickRef = useRef(0);

  useEffect(() => {
    dirRef.current = dir;
  }, [dir]);

  useEffect(() => exposeDebugHandle({ bus, time, hud }), [bus, time]);

  // ------------------------------------------------------------------ bus → visuals
  useEffect(() => {
    const reduced = prefersReducedMotion();
    let last = performance.now();
    let sunAngle = 0;
    let lagging = false;
    let capNow = time.maxSpeed;
    const offs = [
      bus.on("time", (t) => {
        const now = performance.now();
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        const hand = handRef.current;
        if (hand) hand.style.transform = `rotate(${(t.yearFrac * 360).toFixed(2)}deg)`;
        if (!t.paused && !reduced) {
          sunAngle = (sunAngle + dt * (5 + t.speed * 9)) % 360;
          const sun = sunRef.current;
          if (sun) sun.style.transform = `rotate(${sunAngle.toFixed(2)}deg)`;
        }
        const mx = time.maxSpeed;
        if (mx !== capNow) {
          capNow = mx;
          setCap(mx);
        }
        const lag = !t.paused && t.effectiveDaysPerSecond < SPEED_DAYS_PER_SECOND[t.speed] * 0.85;
        if (lag !== lagging) {
          lagging = lag;
          rootRef.current?.toggleAttribute("data-lagging", lag);
        }
      }),
      bus.on("speedChange", ({ speed: s, previous }) => {
        setSpeed(s);
        setFlare((n) => n + 1);
        haptic(12);
        if (!reduced) runSpark(sparkRef.current, previous, s, dirRef.current);
      }),
      bus.on("pauseChange", ({ paused: p, reason: r }) => {
        setPaused(p);
        setReason(p ? r : null);
        if (p && r === "auto") setSealPulse((n) => n + 1);
      }),
      bus.on("camera", (c) => setSouthern(c.lat < 0)),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, time]);

  // ------------------------------------------------------------------ keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e) || hud.getMenuOpen()) return;
      const k = e.key;
      if (k === " " || e.code === "Space") {
        e.preventDefault();
        // Space is the clock only: it never presses the card button that happens to have focus.
        const f = document.activeElement as HTMLElement | null;
        if (f && f.tagName === "BUTTON") f.blur();
        if (!e.repeat) time.togglePause("user");
      } else if (/^[1-5]$/.test(k)) {
        time.setSpeed(Number(k) as Speed);
      } else if (k === "+" || k === "=" || e.code === "NumpadAdd") {
        time.stepSpeed(1);
      } else if (k === "-" || k === "_" || e.code === "NumpadSubtract") {
        time.stepSpeed(-1);
      } else if (k === "Tab" && !e.shiftKey) {
        e.preventDefault();
        hud.signal({ type: "nextNotice" });
      } else if (k === "f" || k === "F") {
        void toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [time]);

  // ------------------------------------------------------------------ pointer
  const tick = () => {
    const now = performance.now();
    if (now - lastTickRef.current < 70) return;
    lastTickRef.current = now;
    bus.emit("sfx", { name: "tick" });
  };

  const locate = (clientX: number, clientY: number) => {
    const rect = rootRef.current!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    // Root may be CSS-scaled on short screens: convert to instrument px.
    const scale = rect.width / BOX;
    const dx = (clientX - cx) / scale;
    const dy = (clientY - cy) / scale;
    const dist = Math.hypot(dx, dy);
    let ang = (Math.atan2(-dy, dx * dirRef.current) * 180) / Math.PI;
    if (ang < -90) ang += 360;
    const nearest = Math.max(1, Math.min(5, Math.round((180 - ang) / 22.5) + 1)) as Speed;
    const inArc = ang > 90 - 16 && ang < 180 + 16;
    return { dx, dy, dist, ang, nearest, inArc, cx, cy, scale };
  };

  // On short landscape screens the instrument is CSS-scaled (~0.8): the moon band grows outward in
  // instrument px so each moon's touch wedge stays ≥ 44 px on screen (CLEAR zone still bounds it).
  const regionAt = (dist: number, inArc: boolean, scale = 1): Region => {
    if (dist <= R_RIM + 6) return "disc";
    const outer = BAND + Math.max(0, 1 / Math.max(scale, 0.5) - 1) * 60;
    if (inArc && dist - R_MOONS >= -BAND && dist - R_MOONS <= outer) return "moon";
    return "clear";
  };

  const clearTimers = (g: Gesture) => {
    window.clearTimeout(g.timer);
    window.clearTimeout(g.showTimer);
  };

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const l = locate(e.clientX, e.clientY);
    const region = regionAt(l.dist, l.inArc, l.scale);
    if (region === "clear") return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    const g: Gesture = {
      id: e.pointerId,
      region,
      startX: e.clientX,
      startY: e.clientY,
      cx: l.cx,
      cy: l.cy,
      moved: false,
      longFired: false,
      moon: region === "moon" ? l.nearest : null,
      timer: 0,
      showTimer: 0,
    };
    g.showTimer = window.setTimeout(() => setLongPress(true), 150);
    g.timer = window.setTimeout(() => {
      g.longFired = true;
      setLongPress(false);
      setPressed(null);
      haptic([18, 40, 18]);
      hud.signal({ type: "openMenu", tab: "leis" });
    }, LONG_PRESS_MS);
    gestureRef.current = g;
    if (region === "moon") setPressed(l.nearest);
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const g = gestureRef.current;
    const l = locate(e.clientX, e.clientY);
    if (!g || g.id !== e.pointerId) {
      // Mouse hover over the moons (desktop): glow + quill tick.
      if (e.pointerType === "mouse") {
        const h = regionAt(l.dist, l.inArc, l.scale) === "moon" ? l.nearest : null;
        if (h !== hoverRef.current) {
          hoverRef.current = h;
          setHover(h);
          if (h) tick();
        }
      }
      return;
    }
    if (g.longFired) return;
    const movedPx = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
    if (!g.moved && movedPx > 10) {
      g.moved = true;
      clearTimers(g);
      setLongPress(false);
      if (g.region === "disc") setDragging(true);
    }
    if (g.region === "disc" && g.moved) {
      const line = dragLineRef.current;
      const dot = dragDotRef.current;
      const target = l.inArc && l.dist > R_MOONS - 46 ? l.nearest : null;
      let x = l.dx;
      let y = l.dy;
      if (target) {
        const p = moonXY(target, dirRef.current);
        x = p.x;
        y = p.y;
      }
      if (line) {
        line.setAttribute("x2", x.toFixed(1));
        line.setAttribute("y2", y.toFixed(1));
      }
      if (dot) {
        dot.setAttribute("cx", x.toFixed(1));
        dot.setAttribute("cy", y.toFixed(1));
      }
      if (dragTargetRef.current !== target) {
        dragTargetRef.current = target;
        setDragTarget(target);
        if (target) tick();
      }
    } else if (g.region === "moon") {
      const still = regionAt(l.dist, l.inArc, l.scale) === "moon" ? l.nearest : null;
      g.moon = still;
      setPressed(still);
    }
  };

  const endGesture = (e: ReactPointerEvent<SVGSVGElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    if (!g || g.id !== e.pointerId) return;
    gestureRef.current = null;
    clearTimers(g);
    const target = dragTargetRef.current;
    dragTargetRef.current = null;
    setLongPress(false);
    setPressed(null);
    setDragging(false);
    setDragTarget(null);
    if (cancelled || g.longFired) return;
    if (g.region === "disc") {
      if (g.moved) {
        if (target) time.setSpeed(target);
      } else {
        time.togglePause("user");
        haptic(8);
      }
    } else if (g.region === "moon" && g.moon) {
      time.setSpeed(g.moon);
    }
  };

  const onPointerLeave = () => {
    if (hoverRef.current !== null) {
      hoverRef.current = null;
      setHover(null);
    }
  };

  // ------------------------------------------------------------------ render
  const [a0, a1] = arcScreenAngles(dir, 10);
  const [c0, c1] = arcScreenAngles(dir, 16);
  const moonStates = SPEEDS.map((s) => {
    const p = moonXY(s, dir);
    const state = s === speed ? "active" : s < speed ? "lit" : "dim";
    return { s, ...p, state };
  });
  const showDrag = dragging;
  const layer = (size: number) => ({ left: C - size / 2, top: C - size / 2, width: size, height: size });
  const vb = (size: number) => `${-size / 2} ${-size / 2} ${size} ${size}`;

  return (
    <div
      ref={rootRef}
      className={styles.root}
      style={{ pointerEvents: "none" }}
      data-left={left || undefined}
      data-paused={paused || undefined}
      data-reason={reason ?? undefined}
      data-southern={southern || undefined}
      data-dragging={dragging || undefined}
      data-menu={menuOpen || undefined}
      role="group"
      aria-label="Astrolábio: controle do tempo"
    >
      {/* Drop shadow + calendar ring (watercolour seasons). Static; turns for the hemisphere. */}
      <div className={`${styles.layer} ${styles.ring}`} style={layer(128)}>
        <svg viewBox={vb(128)} width="128" height="128" aria-hidden>
          <defs>
            <GoldDefs id={uid} />
            <filter id={`${uid}-shadow`} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.2" />
            </filter>
            <filter id={`${uid}-wc`} x="-10%" y="-10%" width="120%" height="120%">
              <feTurbulence type="fractalNoise" baseFrequency="0.11" numOctaves="3" seed="11" result="n" />
              <feDisplacementMap in="SourceGraphic" in2="n" scale="2.6" xChannelSelector="R" yChannelSelector="G" result="w" />
              <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.1 1.45" result="grain" />
              <feComposite in="w" in2="grain" operator="in" />
            </filter>
          </defs>
          <circle cy={2.5} r={R_RIM + 1} fill="rgba(8,6,4,0.55)" filter={`url(#${uid}-shadow)`} />
          <path d={annularSector(R_RING_IN - 1, R_RING_OUT + 1, -90, 269.99)} fill={`url(#${uid}-parch)`} />
          <g filter={`url(#${uid}-wc)`}>
            {SEASONS.map((s, i) => {
              const start = SEASON_START_DAY[s];
              const end = i === 3 ? 365 : SEASON_START_DAY[SEASONS[i + 1]];
              const d0 = dayToScreenDeg(start) - 1.5;
              const d1 = dayToScreenDeg(end) + 1.5;
              return (
                <g key={s}>
                  <path d={annularSector(R_RING_IN + 0.6, R_RING_OUT - 0.6, d0, d1)} fill={SEASON_COLOR[s].wash} opacity={0.78} />
                  <path
                    d={annularSector(R_RING_IN + 0.6, R_RING_OUT - 0.6, d0, d1)}
                    fill="none"
                    stroke={SEASON_COLOR[s].edge}
                    strokeWidth={1.1}
                    opacity={0.45}
                  />
                  <path d={annularSector(R_RING_OUT - 4, R_RING_OUT - 0.8, d0 + 3, d1 - 3)} fill={SEASON_COLOR[s].edge} opacity={0.18} />
                </g>
              );
            })}
          </g>
          {MONTH_START_DAY.map((d) => {
            const a = (dayToScreenDeg(d) * Math.PI) / 180;
            const major = (Object.values(SEASON_START_DAY) as number[]).includes(d);
            const r0 = major ? R_RING_IN : R_RING_OUT - 4;
            return (
              <line
                key={d}
                x1={Math.cos(a) * r0}
                y1={Math.sin(a) * r0}
                x2={Math.cos(a) * R_RING_OUT}
                y2={Math.sin(a) * R_RING_OUT}
                stroke="#3b2a1a"
                strokeWidth={major ? 1.1 : 0.7}
                opacity={major ? 0.75 : 0.55}
              />
            );
          })}
          {Array.from({ length: 52 }, (_, i) => {
            const a = ((i / 52) * 360 - 90) * (Math.PI / 180);
            return (
              <circle key={i} cx={Math.cos(a) * (R_RING_OUT - 1.6)} cy={Math.sin(a) * (R_RING_OUT - 1.6)} r={0.32} fill="#3b2a1a" opacity={0.5} />
            );
          })}
          <circle r={R_RING_OUT} fill="none" stroke="#3b2a1a" strokeWidth={0.6} opacity={0.6} />
          <circle r={R_RING_IN} fill="none" stroke="#3b2a1a" strokeWidth={0.6} opacity={0.6} />
        </svg>
      </div>

      {/* Gold hand of the year. Rotated per frame via CSS (compositor only). */}
      <div ref={handRef} className={`${styles.layer} ${styles.hand}`} style={layer(110)}>
        <svg viewBox={vb(110)} width="110" height="110" aria-hidden>
          <defs>
            <linearGradient id={`${uid}-hand`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#8a6421" />
              <stop offset="0.45" stopColor="#fff1c0" />
              <stop offset="0.6" stopColor="#e2b85a" />
              <stop offset="1" stopColor="#7d5719" />
            </linearGradient>
            <filter id={`${uid}-hglow`} x="-200%" y="-20%" width="500%" height="140%">
              <feGaussianBlur stdDeviation="1.4" />
            </filter>
          </defs>
          <path d="M0 -52.5 L2.6 -45 L1.2 -35 L-1.2 -35 L-2.6 -45 Z" fill="#000" opacity={0.45} filter={`url(#${uid}-hglow)`} transform="translate(0.8 0.8)" />
          <path d="M0 -52.5 L2.6 -45 L1.2 -35 L-1.2 -35 L-2.6 -45 Z" fill={`url(#${uid}-hand)`} stroke="#5c3f12" strokeWidth={0.45} />
          <path d="M0 -52.5 L0 -35" stroke="#fff6d8" strokeWidth={0.4} opacity={0.7} />
          <circle cy={-44.4} r={1.75} fill="#c2381f" stroke="#5c1a0c" strokeWidth={0.4} />
          <circle cx={-0.5} cy={-44.9} r={0.55} fill="#ffd9c8" opacity={0.9} />
        </svg>
      </div>

      {/* Frame: outer pearled gold rim, bezel and lapis face with pyrite flecks. Static. */}
      <div className={styles.layer} style={layer(128)}>
        <svg viewBox={vb(128)} width="128" height="128" aria-hidden>
          <defs>
            <GoldDefs id={`${uid}f`} />
          </defs>
          <path
            d={`M0 ${-R_RIM} A${R_RIM} ${R_RIM} 0 1 1 0 ${R_RIM} A${R_RIM} ${R_RIM} 0 1 1 0 ${-R_RIM} Z M0 ${-R_RING_OUT} A${R_RING_OUT} ${R_RING_OUT} 0 1 0 0 ${R_RING_OUT} A${R_RING_OUT} ${R_RING_OUT} 0 1 0 0 ${-R_RING_OUT} Z`}
            fill={`url(#${uid}f-gold)`}
            fillRule="evenodd"
          />
          <circle r={R_RIM - 0.4} fill="none" stroke="#fff3c4" strokeWidth={0.6} opacity={0.8} />
          <circle r={R_RING_OUT + 0.3} fill="none" stroke="#5c3f12" strokeWidth={0.7} />
          {Array.from({ length: 40 }, (_, i) => {
            const a = (i / 40) * Math.PI * 2;
            const r = (R_RIM + R_RING_OUT) / 2;
            return (
              <g key={i}>
                <circle cx={Math.cos(a) * r + 0.35} cy={Math.sin(a) * r + 0.45} r={0.95} fill="#5c3f12" opacity={0.55} />
                <circle cx={Math.cos(a) * r} cy={Math.sin(a) * r} r={0.9} fill="#fff3c8" />
              </g>
            );
          })}
          {[0, 90, 180, 270].map((deg) => (
            <path
              key={deg}
              d="M0 -57.5 L2.2 -53.6 L0 -51.2 L-2.2 -53.6 Z"
              transform={`rotate(${deg})`}
              fill={`url(#${uid}f-goldV)`}
              stroke="#5c3f12"
              strokeWidth={0.4}
            />
          ))}
          <circle r={R_BEZEL} fill={`url(#${uid}f-goldV)`} />
          <circle r={R_BEZEL - 0.3} fill="none" stroke="#fff3c4" strokeWidth={0.5} opacity={0.7} />
          {Array.from({ length: 60 }, (_, i) => {
            const a = (i / 60) * Math.PI * 2;
            return (
              <line
                key={i}
                x1={Math.cos(a) * (R_FACE + 0.9)}
                y1={Math.sin(a) * (R_FACE + 0.9)}
                x2={Math.cos(a) * (R_BEZEL - 1.1)}
                y2={Math.sin(a) * (R_BEZEL - 1.1)}
                stroke="#5c3f12"
                strokeWidth={0.45}
                opacity={0.45}
              />
            );
          })}
          <circle r={R_FACE} fill={`url(#${uid}f-lapis)`} />
          <circle r={R_FACE} fill="none" stroke="#4d360f" strokeWidth={0.8} />
          <circle r={R_FACE - 3.2} fill="none" stroke="#d4a94a" strokeWidth={0.4} opacity={0.35} />
          {SPECKS.filter((p) => !p.tw).map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={p.r} fill="#f3d27c" opacity={p.o} />
          ))}
        </svg>
      </div>

      {/* Twinkling pyrite flecks: own tiny layer so their animation repaints nothing else. */}
      <div className={`${styles.layer} ${styles.specks}`} style={layer(68)}>
        <svg viewBox={vb(68)} width="68" height="68" aria-hidden>
          {SPECKS.filter((p) => p.tw).map((p, i) => (
            <circle
              key={i}
              cx={p.x}
              cy={p.y}
              r={p.r + 0.15}
              fill="#fff0b8"
              className={styles.twinkle}
              style={{ animationDelay: `${(i * 0.73) % 3.4}s` }}
            />
          ))}
        </svg>
      </div>

      {/* Light sweeping around the rim. */}
      <div className={`${styles.layer} ${styles.sheen}`} style={layer(118)}>
        <svg viewBox={vb(118)} width="118" height="118" aria-hidden>
          <defs>
            <linearGradient id={`${uid}-sheen`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#fffbe8" stopOpacity="0" />
              <stop offset="0.5" stopColor="#fffbe8" stopOpacity="0.95" />
              <stop offset="1" stopColor="#fffbe8" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={arcPath(52, -125, -55)} stroke={`url(#${uid}-sheen)`} strokeWidth={3.6} fill="none" strokeLinecap="round" />
          <path d={arcPath(34.7, 55, 125)} stroke={`url(#${uid}-sheen)`} strokeWidth={2.6} fill="none" strokeLinecap="round" opacity={0.7} />
        </svg>
      </div>

      {/* The sun (running). Rotated per frame. */}
      <div ref={sunRef} className={`${styles.layer} ${styles.sun}`} style={layer(58)}>
        <svg viewBox={vb(58)} width="58" height="58" aria-hidden>
          <defs>
            <radialGradient id={`${uid}-sun`} cx="0.42" cy="0.38" r="0.7">
              <stop offset="0" stopColor="#fffdf0" />
              <stop offset="0.45" stopColor="#f9df93" />
              <stop offset="1" stopColor="#c8952f" />
            </radialGradient>
            <GoldDefs id={`${uid}s`} />
          </defs>
          {Array.from({ length: 16 }, (_, i) => {
            const a = (i / 16) * Math.PI * 2;
            if (i % 2 === 0) {
              const w = 0.15;
              const p = (r: number, da: number) => `${(Math.cos(a + da) * r).toFixed(2)} ${(Math.sin(a + da) * r).toFixed(2)}`;
              return <path key={i} d={`M${p(10.5, -w)} L${p(24, 0)} L${p(10.5, w)} Z`} fill={`url(#${uid}s-goldV)`} stroke="#6b4a14" strokeWidth={0.3} />;
            }
            const p = (r: number, da: number) => `${(Math.cos(a + da) * r).toFixed(2)} ${(Math.sin(a + da) * r).toFixed(2)}`;
            return (
              <path
                key={i}
                d={`M${p(10.5, -0.11)} Q${p(14.5, 0.12)} ${p(16.5, 0)} T${p(20.5, 0)} Q${p(16.8, -0.06)} ${p(14.6, -0.15)} T${p(10.5, 0.11)} Z`}
                fill="#e9b653"
                opacity={0.9}
              />
            );
          })}
          <circle r={10.6} fill={`url(#${uid}-sun)`} stroke="#8a6421" strokeWidth={0.6} />
          <circle r={7.6} fill="none" stroke="#c2381f" strokeWidth={0.45} opacity={0.35} />
        </svg>
      </div>

      {/* Corona (paused). HTML gradients: pulsing costs no repaint. */}
      <div className={styles.corona} style={layer(70)} aria-hidden>
        <div className={styles.coronaRays} />
        <div className={styles.coronaGlow} />
      </div>

      {/* The eclipsing moon + diamond-ring flash. */}
      <div className={`${styles.layer} ${styles.eclipse}`} style={layer(72)}>
        <svg viewBox={vb(72)} width="72" height="72" aria-hidden>
          <defs>
            <radialGradient id={`${uid}-moon`} cx="0.6" cy="0.35" r="0.75">
              <stop offset="0" stopColor="#25306a" />
              <stop offset="0.7" stopColor="#0f1536" />
              <stop offset="1" stopColor="#070a1c" />
            </radialGradient>
            <radialGradient id={`${uid}-diamond`}>
              <stop offset="0" stopColor="#ffffff" />
              <stop offset="0.3" stopColor="#fff4cf" stopOpacity="0.9" />
              <stop offset="1" stopColor="#f6d98a" stopOpacity="0" />
            </radialGradient>
            <clipPath id={`${uid}-face`}>
              <circle r={R_FACE} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${uid}-face)`}>
            <g className={styles.eclipseMoon}>
              <circle r={11.1} fill={`url(#${uid}-moon)`} />
              <circle r={11.1} fill="none" stroke="#fff1c4" strokeWidth={0.55} opacity={0.75} />
            </g>
            <g className={styles.diamond}>
              <circle cx={7.4} cy={-8.2} r={7} fill={`url(#${uid}-diamond)`} />
              <path d="M7.4 -14 L8 -8.8 L13 -8.2 L8 -7.6 L7.4 -2.4 L6.8 -7.6 L1.8 -8.2 L6.8 -8.8 Z" fill="#fffdf2" opacity={0.95} />
            </g>
          </g>
        </svg>
      </div>

      {/* Glass dome highlight over the button. */}
      <div className={styles.layer} style={layer(72)}>
        <svg viewBox={vb(72)} width="72" height="72" aria-hidden>
          <defs>
            <linearGradient id={`${uid}-dome`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#ffffff" stopOpacity="0.42" />
              <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>
            <radialGradient id={`${uid}-vig`}>
              <stop offset="0.72" stopColor="#000" stopOpacity="0" />
              <stop offset="1" stopColor="#000" stopOpacity="0.45" />
            </radialGradient>
          </defs>
          <circle r={R_FACE} fill={`url(#${uid}-vig)`} />
          <ellipse cx={-6} cy={-15} rx={19} ry={10.5} transform="rotate(-18 -6 -15)" fill={`url(#${uid}-dome)`} />
          <path d={arcPath(R_FACE - 1.6, 20, 160)} stroke="#9fb6ff" strokeWidth={0.8} fill="none" opacity={0.28} />
        </svg>
      </div>

      {/* Wax-seal ripple on auto pause; spark that runs along the arc on speed change. */}
      {sealPulse > 0 && <div key={sealPulse} className={styles.sealRipple} style={layer(120)} aria-hidden />}
      <div ref={sparkRef} className={styles.spark} aria-hidden />

      {/* Moon glows (HTML radial gradients). */}
      {moonStates.map((m) => (
        <div
          key={m.s}
          className={styles.moonGlow}
          data-state={m.state}
          data-hover={hover === m.s || dragTarget === m.s || pressed === m.s || undefined}
          style={{ left: C + m.x - 34, top: C + m.y - 34 }}
          aria-hidden
        />
      ))}
      <div key={`flare${flare}`} className={styles.flare} style={{ left: C + moonXY(speed, dir).x - 40, top: C + moonXY(speed, dir).y - 40 }} data-on={flare > 0 || undefined} aria-hidden />

      {/* The arc of five moons. */}
      <svg className={styles.moons} viewBox={vb(BOX)} width={BOX} height={BOX}>
        <defs>
          <GoldDefs id={`${uid}m`} />
          <radialGradient id={`${uid}-lit`} cx="0.35" cy="0.3" r="0.8">
            <stop offset="0" stopColor="#fffbea" />
            <stop offset="0.6" stopColor="#f3dfa6" />
            <stop offset="1" stopColor="#caa65a" />
          </radialGradient>
        </defs>
        <path d={arcPath(R_MOONS, a0, a1)} stroke="rgba(8,10,28,0.55)" strokeWidth={5.5} fill="none" strokeLinecap="round" />
        <path d={arcPath(R_MOONS, a0, a1)} stroke={`url(#${uid}m-gold)`} strokeWidth={1.4} fill="none" strokeLinecap="round" />
        <path d={arcPath(R_MOONS + 3.2, a0 + 4, a1 - 4)} stroke="#f6d98a" strokeWidth={0.45} fill="none" opacity={0.55} strokeDasharray="0.6 3.2" />
        {SPEEDS.slice(0, 4).map((s) => {
          const a = ((moonMathAngle(s) - 11.25) * Math.PI) / 180;
          const x = dir * Math.cos(a) * R_MOONS;
          const y = -Math.sin(a) * R_MOONS;
          return <path key={s} d={`M${x} ${y - 2.6} L${x + 1.6} ${y} L${x} ${y + 2.6} L${x - 1.6} ${y} Z`} fill="#f6d98a" stroke="#5c3f12" strokeWidth={0.4} transform={`rotate(${-moonMathAngle(s) + 11.25} ${x} ${y})`} />;
        })}
        {moonStates.map((m) => (
          <g key={m.s} transform={`translate(${m.x.toFixed(2)} ${m.y.toFixed(2)})`}>
            <g
              className={styles.moon}
              data-state={m.state}
              data-hover={hover === m.s || dragTarget === m.s || undefined}
              data-pressed={pressed === m.s || undefined}
              data-locked={m.s > cap || undefined}
              role="button"
              tabIndex={0}
              aria-label={`Velocidade ${m.s}: ${SPEED_NAME[m.s]}, ${SPEED_RHYTHM[m.s]}`}
              aria-pressed={m.s === speed && !paused}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  time.setSpeed(m.s);
                }
              }}
            >
              <circle r={R_MOON + 1.6} fill="rgba(6,8,22,0.5)" />
              <circle r={R_MOON} fill={`url(#${uid}m-lapis)`} />
              <circle r={R_MOON} fill="none" stroke={`url(#${uid}m-gold)`} strokeWidth={2.2} className={styles.moonRim} />
              <circle r={R_MOON - 3} fill="none" stroke="#d4a94a" strokeWidth={0.5} opacity={0.6} />
              {m.s === 5 && (
                <g className={styles.halo}>
                  <circle r={13.6} fill="none" stroke="#f6d98a" strokeWidth={0.7} strokeDasharray="1.2 1.6" />
                  {Array.from({ length: 8 }, (_, i) => {
                    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
                    return <line key={i} x1={Math.cos(a) * 12} y1={Math.sin(a) * 12} x2={Math.cos(a) * 15} y2={Math.sin(a) * 15} stroke="#f6d98a" strokeWidth={0.8} strokeLinecap="round" />;
                  })}
                </g>
              )}
              <g transform={m.s < 4 ? "rotate(-24)" : undefined}>
                <circle r={m.s === 5 ? 9.2 : 10.4} className={styles.moonDark} />
                <path d={moonLitPath(m.s === 5 ? 9.2 : 10.4, SPEED_PHASE[m.s])} className={styles.moonLit} fill={`url(#${uid}-lit)`} />
              </g>
              {m.s > cap && (
                <g className={styles.chain} aria-hidden>
                  <path d="M-9 9 L9 -9" stroke="#7f1f0f" strokeWidth={4} strokeLinecap="round" />
                  <path d="M-9 9 L9 -9" stroke="#d9502f" strokeWidth={2.2} strokeLinecap="round" />
                  <rect x={-3.4} y={-2.6} width={6.8} height={5.6} rx={1} fill="#c2381f" stroke="#f6d98a" strokeWidth={0.7} />
                  <path d="M-1.9 -2.6 L-1.9 -4.4 C-1.9 -6.6 1.9 -6.6 1.9 -4.4 L1.9 -2.6" fill="none" stroke="#f6d98a" strokeWidth={0.9} />
                </g>
              )}
            </g>
          </g>
        ))}
      </svg>

      {/* Interaction layer: hit areas (incl. the 24 px clear zone), long-press ring, drag line. */}
      <svg
        className={styles.ui}
        viewBox={vb(BOX)}
        width={BOX}
        height={BOX}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endGesture(e, false)}
        onPointerCancel={(e) => endGesture(e, true)}
        onPointerLeave={onPointerLeave}
        onContextMenu={(e) => e.preventDefault()}
      >
        <path d={annularSector(R_RIM, R_MOONS + BAND + CLEAR, c0 - 6, c1 + 6)} className={styles.hit} />
        <circle r={R_RIM + CLEAR} className={styles.hit} />
        <circle
          r={R_BEZEL + 3.2}
          className={styles.longRing}
          data-on={longPress || undefined}
          transform="rotate(-90)"
          strokeDasharray={LONG_CIRC.toFixed(1)}
          style={{ ["--circ" as string]: LONG_CIRC.toFixed(1) }}
        />
        <g className={styles.drag} data-on={showDrag || undefined} data-target={dragTarget ?? undefined}>
          <line ref={dragLineRef} x1={0} y1={0} x2={0} y2={0} />
          <circle ref={dragDotRef} r={4} />
        </g>
      </svg>
    </div>
  );
}

/** A spark of gold leaf that runs along the moon arc from the previous speed to the new one. */
function runSpark(el: HTMLDivElement | null, from: Speed, to: Speed, dir: number): void {
  if (!el || from === to || typeof el.animate !== "function") return;
  const steps = 10;
  const frames: Keyframe[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = moonMathAngle(from) + (moonMathAngle(to) - moonMathAngle(from)) * t;
    const a = (ang * Math.PI) / 180;
    const x = dir * Math.cos(a) * R_MOONS;
    const y = -Math.sin(a) * R_MOONS;
    frames.push({
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(0.6 + Math.sin(t * Math.PI) * 0.8).toFixed(2)})`,
      opacity: i === 0 ? 0 : i === steps ? 0 : 1,
    });
  }
  el.animate(frames, { duration: 260 + Math.abs(to - from) * 90, easing: "cubic-bezier(.4,0,.2,1)" });
}
