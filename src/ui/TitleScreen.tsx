"use client";

/**
 * Title screen over the dimmed living map: "TopKings — A Era do Lume" in gold leaf with a
 * travelling light, a slowly turning astrolabe (moon names, the six Nascentes, an off-centre
 * ecliptic rete), loading drawn as a gold ring, then "Tocar para despertar o mundo".
 * Leaving (~1.6 s, GameRoot then switches to playing): the title crumbles into gold dust from
 * left to right while the veil opens like an iris with a burning gold rim.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { NascenteType } from "@/game/core/types";
import { MOON_NAMES } from "@/game/time/calendar";
import { createRng } from "@/game/core/names";
import { NascenteGlyph } from "./hud/glyphs";
import ContinueButton, { type ContinueSummary } from "./hud/crown/ContinueButton";
import CreateCiv, { type CreateSfx } from "./hud/create/CreateCiv";
import { setPendingCiv } from "./hud/create/civStore";
import styles from "./TitleScreen.module.css";

export interface TitleScreenProps {
  /** 0..1 world loading progress. */
  progress: number;
  ready: boolean;
  /** True while fading out after the player tapped start. */
  leaving: boolean;
  onStart: () => void;
  /** M2a save/resume (docs/M2-SPEC.md §2.15): the autosave, offered as "Continuar" (null = none). */
  saved?: ContinueSummary | null;
  onContinue?: () => void;
  /** M5 Passada B: UI sounds for the "Criar civilização" charter (GameRoot's AudioEngine). */
  sfx?: (name: CreateSfx) => void;
}

const PHRASES = [
  "Moendo o lápis-lazúli…",
  "Batendo a folha de ouro…",
  "Traçando as costas com tinta ferrogálica…",
  "Enchendo os rios…",
  "Despertando as Nascentes…",
  "Soprando as nuvens…",
  "Acendendo as constelações…",
];

const NASCENTES: NascenteType[] = ["fornalha", "encontro", "agulha", "fenda", "veu", "cicatriz"];
const RING_R = 99;
const RING_C = 2 * Math.PI * RING_R;
const MOON_TEXT = MOON_NAMES.map((m) => m.toUpperCase()).join("  ✦  ") + "  ✦  ";

const RETE = (() => {
  const rng = createRng("rete");
  return Array.from({ length: 9 }, (_, i) => {
    const a = (i / 9) * Math.PI * 2 + rng.range(-0.15, 0.15);
    const r0 = 27;
    const r1 = rng.range(44, 58);
    const bend = rng.range(-0.35, 0.35);
    const p = (r: number, da: number) => `${(Math.cos(a + da) * r).toFixed(2)} ${(Math.sin(a + da) * r).toFixed(2)}`;
    return {
      d: `M${p(r0, -0.06)} Q${p((r0 + r1) / 2, bend)} ${p(r1, 0)} Q${p((r0 + r1) / 2, bend + 0.1)} ${p(r0, 0.06)} Z`,
      tip: { x: Math.cos(a) * r1, y: Math.sin(a) * r1 },
    };
  });
})();

export default function TitleScreen({ progress, ready, leaving, onStart, saved, onContinue, sfx }: TitleScreenProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const dustRef = useRef<HTMLCanvasElement>(null);
  const dustApi = useRef<DustApi | null>(null);
  const startedRef = useRef(false);
  const [phrase, setPhrase] = useState(0);
  /** M5 Passada B: the "Criar civilização" charter is open. */
  const [creating, setCreating] = useState(false);

  // A fresh title (first mount, or back from "Começar um mundo novo?") forgets an unused creation.
  useEffect(() => setPendingCiv(null), []);

  // Loading phrases.
  useEffect(() => {
    if (ready) return;
    const iv = window.setInterval(() => setPhrase((p) => (p + 1) % PHRASES.length), 1700);
    return () => window.clearInterval(iv);
  }, [ready]);

  // Gold dust: ambient motes, and the title's dissolution when leaving.
  useEffect(() => {
    const canvas = dustRef.current;
    if (!canvas) return;
    const api = startDust(canvas);
    dustApi.current = api;
    return () => {
      api.stop();
      dustApi.current = null;
    };
  }, []);

  useEffect(() => {
    if (leaving && titleRef.current) dustApi.current?.dissolve(titleRef.current);
  }, [leaving]);

  // Keyboard start.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "Enter" || e.key === " ") && ready && !startedRef.current && !creating) {
        e.preventDefault();
        startedRef.current = true;
        onStart();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, onStart, creating]);

  const phase = leaving ? "leaving" : ready ? "ready" : "loading";
  const pct = Math.max(0, Math.min(1, progress));

  return (
    <div
      ref={rootRef}
      className={styles.root}
      data-phase={phase}
      onClick={() => {
        if (!ready || startedRef.current || creating) return;
        startedRef.current = true;
        onStart();
      }}
      role="dialog"
      data-nopause
      aria-label="TopKings — A Era do Lume"
    >
      <div className={styles.veil} aria-hidden />
      <div className={styles.irisGlow} aria-hidden />
      <div className={styles.grain} aria-hidden />

      <div className={styles.center}>
        <div className={styles.astro} aria-hidden>
          <div className={styles.rays} />
          {/* Outer ring: ticks and the twelve luas. */}
          <svg className={`${styles.ring} ${styles.ringOuter}`} viewBox="-100 -100 200 200">
            <defs>
              <path id="tk-title-moons" d="M0 -86.5 A86.5 86.5 0 1 1 0 86.5 A86.5 86.5 0 1 1 0 -86.5" />
            </defs>
            <circle r={96} className={styles.line} strokeWidth={0.6} />
            <circle r={92.6} className={styles.line} strokeWidth={0.3} />
            {Array.from({ length: 120 }, (_, i) => {
              const a = (i / 120) * Math.PI * 2;
              const r0 = i % 10 === 0 ? 90.6 : 92.8;
              return (
                <line
                  key={i}
                  x1={Math.cos(a) * r0}
                  y1={Math.sin(a) * r0}
                  x2={Math.cos(a) * 95.6}
                  y2={Math.sin(a) * 95.6}
                  className={styles.line}
                  strokeWidth={i % 10 === 0 ? 0.6 : 0.3}
                />
              );
            })}
            <text className={styles.moonText}>
              <textPath href="#tk-title-moons" textLength={(2 * Math.PI * 86.5 * 0.985).toFixed(1)} lengthAdjust="spacing">
                {MOON_TEXT}
              </textPath>
            </text>
            <circle r={82} className={styles.line} strokeWidth={0.45} />
          </svg>

          {/* Middle ring: the six Nascentes. */}
          <svg className={`${styles.ring} ${styles.ringMiddle}`} viewBox="-100 -100 200 200">
            <circle r={70} className={styles.line} strokeWidth={0.35} strokeDasharray="0.8 2.2" />
            {NASCENTES.map((t, i) => {
              const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
              const x = Math.cos(a) * 70;
              const y = Math.sin(a) * 70;
              const b = a + Math.PI / 6;
              return (
                <g key={t}>
                  <g transform={`translate(${x.toFixed(2)} ${y.toFixed(2)})`}>
                    <circle r={9.2} className={styles.medal} />
                    <circle r={9.2} className={styles.line} strokeWidth={0.8} />
                    <g transform="scale(0.5)">
                      <NascenteGlyph type={t} paint="#f6d98a" />
                    </g>
                  </g>
                  <path
                    d="M0 -2 L1.1 0 L0 2 L-1.1 0 Z"
                    transform={`translate(${(Math.cos(b) * 70).toFixed(2)} ${(Math.sin(b) * 70).toFixed(2)})`}
                    fill="#f6d98a"
                    opacity={0.8}
                  />
                </g>
              );
            })}
          </svg>

          {/* Inner rete: off-centre ecliptic and star pointers. */}
          <svg className={`${styles.ring} ${styles.ringInner}`} viewBox="-100 -100 200 200">
            <circle r={58} className={styles.line} strokeWidth={0.5} />
            <circle cx={9} cy={-4} r={42} className={styles.line} strokeWidth={0.9} opacity={0.8} />
            <circle cx={9} cy={-4} r={38.6} className={styles.line} strokeWidth={0.3} opacity={0.8} />
            <circle r={26} className={styles.line} strokeWidth={0.5} />
            {RETE.map((s, i) => (
              <g key={i}>
                <path d={s.d} className={styles.pointer} />
                <circle cx={s.tip.x} cy={s.tip.y} r={1.3} className={styles.star} style={{ animationDelay: `${(i * 0.61) % 3}s` }} />
              </g>
            ))}
          </svg>

          {/* Loading ring. */}
          <svg className={styles.progress} viewBox="-104 -104 208 208">
            <circle r={RING_R} className={styles.track} />
            <circle
              r={RING_R}
              className={styles.bar}
              transform="rotate(-90)"
              strokeDasharray={RING_C.toFixed(1)}
              style={{ strokeDashoffset: (RING_C * (1 - (ready ? 1 : pct))).toFixed(1) }}
            />
          </svg>
        </div>

        <div className={styles.lockup}>
          <h1 ref={titleRef} className={styles.title} data-text="TopKings">
            TopKings
          </h1>
          <div className={styles.subtitle}>
            <Flourish />
            <span>A Era do Lume</span>
            <Flourish flip />
          </div>
        </div>

        <div className={styles.status}>
          <span className={styles.loading} aria-live="polite">
            <span key={phrase} className={styles.phrase}>
              {PHRASES[phrase]}
            </span>
            <span className={styles.pct}>{Math.round(pct * 100)}%</span>
          </span>
          <span className={styles.prompt}>{saved ? "Tocar para despertar um mundo novo" : "Tocar para despertar o mundo"}</span>
        </div>
      </div>

      {saved && onContinue && (
        <div className={styles.continueSlot}>
          <ContinueButton
            save={saved}
            disabled={!ready}
            onContinue={() => {
              if (!ready || startedRef.current) return;
              startedRef.current = true;
              onContinue();
            }}
          />
        </div>
      )}

      <div className={styles.createSlot}>
        <button
          type="button"
          className={styles.createBtn}
          disabled={!ready}
          onClick={(e) => {
            e.stopPropagation();
            if (!ready || startedRef.current) return;
            setCreating(true);
          }}
        >
          <svg viewBox="-12 -14 24 28" width="22" height="26" aria-hidden>
            <path d="M-8 -12 L-8 13" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
            <path className={styles.createCloth} d="M-7 -11 L9 -11 L5.5 -5.5 L9 0 L-7 0 Z" fill="currentColor" opacity={0.9} />
            <circle cx={-8} cy={-12.5} r={1.8} fill="currentColor" />
          </svg>
          <span>
            <strong>Criar civilização</strong>
            <small>bandeira, cores, nomes e lugar</small>
          </span>
        </button>
      </div>

      {creating && (
        <CreateCiv
          sfx={sfx}
          onClose={() => {
            setPendingCiv(null);
            setCreating(false);
          }}
          onDone={() => {
            setCreating(false);
            if (startedRef.current) return;
            startedRef.current = true;
            onStart();
          }}
        />
      )}

      <canvas ref={dustRef} className={styles.dust} aria-hidden />

      <p className={styles.credits}>
        Natural Earth · NOAA ETOPO · Köppen-Geiger (Beck et al., CC BY 4.0) · fontes SIL OFL · som gerado em tempo real
      </p>
    </div>
  );
}

function Flourish({ flip }: { flip?: boolean }) {
  return (
    <svg className={styles.flourish} viewBox="0 0 120 20" style={flip ? ({ transform: "scaleX(-1)" } as CSSProperties) : undefined} aria-hidden>
      <path d="M118 10 C96 10 86 3 72 6 C62 8 62 15 70 15 C76 15 76 9 70 9" fill="none" stroke="currentColor" strokeWidth={1.1} strokeLinecap="round" />
      <path d="M72 6 C50 1 30 13 2 10" fill="none" stroke="currentColor" strokeWidth={0.8} strokeLinecap="round" opacity={0.8} />
      <path d="M40 8 C44 3 50 3 52 6 C48 6 44 7 40 8 Z" fill="currentColor" opacity={0.85} />
      <path d="M24 10 C27 14 33 15 35 12 C31 12 27 11 24 10 Z" fill="currentColor" opacity={0.7} />
      <circle cx={118} cy={10} r={1.8} fill="currentColor" />
    </svg>
  );
}

// ------------------------------------------------------------------------------------- dust

interface DustApi {
  dissolve(el: HTMLElement): void;
  stop(): void;
}

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  age: number;
  delay: number;
  color: string;
  seed: number;
  burst: boolean;
}

const GOLDS = ["#fff6d4", "#f6d98a", "#ecc56a", "#d4a94a", "#fffbe8"];

function startDust(canvas: HTMLCanvasElement): DustApi {
  const ctx = canvas.getContext("2d");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rng = createRng("title-dust");
  const motes: Mote[] = [];
  let raf = 0;
  let last = performance.now();
  let spawning = !reduced;
  let w = 0;
  let h = 0;
  let dpr = 1;

  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  };
  resize();
  window.addEventListener("resize", resize);

  const ambientTarget = () => (w * h > 900_000 ? 110 : 60);
  const spawnAmbient = (anywhere: boolean) => {
    motes.push({
      x: rng.range(0, w),
      y: anywhere ? rng.range(0, h) : h + 10,
      vx: rng.range(-6, 6),
      vy: -rng.range(8, 26),
      size: rng.range(0.5, 1.8),
      life: rng.range(6, 14),
      age: anywhere ? rng.range(0, 5) : 0,
      delay: 0,
      color: rng.pick(GOLDS),
      seed: rng.range(0, 100),
      burst: false,
    });
  };
  if (spawning) for (let i = 0; i < ambientTarget(); i++) spawnAmbient(true);

  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    let ambient = 0;
    for (let i = motes.length - 1; i >= 0; i--) {
      const m = motes[i];
      if (m.delay > 0) {
        m.delay -= dt;
        if (m.delay > 0) continue;
      }
      m.age += dt;
      if (m.age >= m.life) {
        motes.splice(i, 1);
        continue;
      }
      const t = m.age / m.life;
      const sway = Math.sin(now / 1000 + m.seed) * (m.burst ? 40 : 9);
      m.vx += sway * dt;
      if (m.burst) {
        m.vy -= 30 * dt;
        m.vx *= 1 - 0.6 * dt;
        m.vy *= 1 - 0.4 * dt;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      const alpha = m.burst ? Math.pow(1 - t, 1.6) : Math.sin(Math.PI * t) * (0.55 + 0.45 * Math.sin(now / 300 + m.seed * 7));
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.size, 0, Math.PI * 2);
      ctx.fill();
      if (!m.burst) ambient++;
    }
    ctx.globalAlpha = 1;
    if (spawning) for (let i = ambient; i < ambientTarget(); i++) spawnAmbient(false);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  return {
    dissolve(el: HTMLElement) {
      spawning = false;
      if (reduced) return;
      const r = el.getBoundingClientRect();
      const host = canvas.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const bw = Math.ceil(r.width);
      const bh = Math.ceil(r.height);
      if (!bw || !bh) return;
      const off = document.createElement("canvas");
      off.width = bw;
      off.height = bh;
      const c = off.getContext("2d", { willReadFrequently: true });
      if (!c) return;
      c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      (c as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = cs.letterSpacing;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillStyle = "#fff";
      c.fillText(el.textContent ?? "", bw / 2, bh / 2 + parseFloat(cs.fontSize) * 0.04);
      const data = c.getImageData(0, 0, bw, bh).data;
      const step = Math.max(2, Math.round(Math.sqrt((bw * bh) / 5200)));
      const cx = r.left + bw / 2;
      const cy = r.top + bh / 2;
      let count = 0;
      for (let y = 0; y < bh; y += step) {
        for (let x = 0; x < bw; x += step) {
          if (data[(y * bw + x) * 4 + 3] < 140) continue;
          if (++count > 2400) break;
          const px = r.left - host.left + x;
          const py = r.top - host.top + y;
          const dx = px + host.left - cx;
          const dy = py + host.top - cy;
          motes.push({
            x: px,
            y: py,
            vx: dx * rng.range(0.25, 0.7) + rng.range(-25, 25),
            vy: dy * rng.range(0.3, 0.8) - rng.range(25, 80),
            size: rng.range(0.6, 1.7),
            life: rng.range(0.8, 1.4),
            age: 0,
            delay: (x / bw) * 0.42 + rng.range(0, 0.08),
            color: rng.pick(GOLDS),
            seed: rng.range(0, 100),
            burst: true,
          });
        }
      }
    },
    stop() {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    },
  };
}
