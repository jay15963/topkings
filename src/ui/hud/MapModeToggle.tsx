"use client";
/**
 * ui-audio (docs/M1-SPEC.md §6): "Mapa: Reinos ˄" — a gold-edged lapis pill above "Próximo aviso"
 * that opens a small fan of illuminated buttons (Reinos, Culturas, Lume… Revolta). Key M cycles.
 * Emits bus "mapMode" (GameRoot forwards it to the worker and the renderer).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import { MAP_MODE_LABEL, MAP_MODES, type MapMode } from "@/game/sim/types";
import { haptic, hud, shortcutsBlocked, useLeftHanded } from "./hudStore";
import { attachCrown, useCrownView } from "./crown/crownStore";
import { attachSimHud, useSimState } from "./simHud";
import styles from "./MapModeToggle.module.css";
import TeiaLegend from "./TeiaLegend";
import RevoltLegend from "./RevoltLegend";

export interface MapModeToggleProps {
  bus: Bus;
}

const HINT: Record<MapMode, string> = {
  reinos: "fronteiras e bandeiras",
  culturas: "povos e línguas",
  lume: "Nascentes e ouro vivo",
  fe: "Numes e seus fiéis",
  recursos: "jazidas e rotas de comércio",
  feiras: "mercados e seus preços",
  teia: "feiras, pedágios e Rotas da Coroa",
  prosperidade: "padrão de vida do povo",
  instrucao: "escolas e letrados",
  revolta: "risco de levante",
};

function ModeIcon({ mode }: { mode: MapMode }): ReactElement {
  switch (mode) {
    case "reinos":
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round">
          <path d="M-9 -7 L-2 -9 L3 -6 L9 -8 L9 7 L3 9 L-2 6 L-9 8 Z" />
          <path d="M-2 -9 L-2 6 M3 -6 L3 9" strokeDasharray="1.6 1.4" strokeWidth={1.1} />
        </g>
      );
    case "culturas":
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
          <path d="M0 9 L0 1 C0 -3 -5 -4 -6 -8.6" />
          <path d="M0 1 C0 -3 5 -4 6 -8.6" />
          <path d="M0 4 C-3 3 -6 4 -8.4 6" strokeWidth={1.1} />
          <circle cx={-6} cy={-8.6} r={1.5} fill="currentColor" stroke="none" />
          <circle cx={6} cy={-8.6} r={1.5} fill="currentColor" stroke="none" />
        </g>
      );
    case "lume":
      return (
        <g fill="currentColor">
          <path d="M0 -9.6 C3 -4.8 6 -1.4 6 2.4 C6 6 3.2 8.6 0 8.6 C-3.2 8.6 -6 6 -6 2.4 C-6 -1.4 -3 -4.8 0 -9.6 Z" opacity={0.9} />
          <circle cx={-1.8} cy={2.6} r={1.4} fill="#fff6d8" />
        </g>
      );
    case "fe":
      return (
        <g fill="none" stroke="currentColor" strokeLinecap="round">
          <circle r={3.4} strokeWidth={1.6} />
          <path d="M0 -6.2 L0 -9.6 M0 6.2 L0 9.6 M-6.2 0 L-9.6 0 M6.2 0 L9.6 0 M-4.4 -4.4 L-6.6 -6.6 M4.4 4.4 L6.6 6.6 M4.4 -4.4 L6.6 -6.6 M-4.4 4.4 L-6.6 6.6" strokeWidth={1.2} />
        </g>
      );
    // ---- M4 (render-econ): economy modes ----
    case "recursos":
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round">
          <path d="M-9 8 L-4 -1 L1 4 L5 -4 L9 8 Z" fill="currentColor" fillOpacity={0.25} />
          <path d="M-7 -8 L2 1 M-8 -4 L-3 -9" strokeWidth={1.7} />
        </g>
      );
    case "feiras":
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round">
          <path d="M-9 -1 L0 -9 L9 -1 Z" fill="currentColor" fillOpacity={0.3} />
          <path d="M-7 -1 L-7 8 M7 -1 L7 8 M-9 8 L9 8" />
          <path d="M-3 8 L-3 3 L3 3 L3 8" strokeWidth={1.2} />
        </g>
      );
    // ---- M5 Teia: linked nodes (a small web with a bright hub) ----
    case "teia":
      return (
        <g fill="none" stroke="currentColor" strokeLinecap="round">
          <path d="M-7 -6 L1 -1 L7 -7 M1 -1 L-6 6 M1 -1 L8 5 M-7 -6 L-6 6" strokeWidth={1.3} />
          <circle cx={1} cy={-1} r={3} fill="currentColor" fillOpacity={0.35} strokeWidth={1.5} />
          <circle cx={-7} cy={-6} r={1.7} fill="currentColor" stroke="none" />
          <circle cx={7} cy={-7} r={1.7} fill="currentColor" stroke="none" />
          <circle cx={-6} cy={6} r={1.7} fill="currentColor" stroke="none" />
          <circle cx={8} cy={5} r={1.7} fill="currentColor" stroke="none" />
        </g>
      );
    case "prosperidade":
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
          <path d="M0 9 L0 -1" />
          <path d="M0 2 C-6 1 -8 -4 -7 -8 C-3 -7 0 -4 0 2 Z" fill="currentColor" fillOpacity={0.35} />
          <path d="M0 -1 C5 -2 8 -6 7 -9 C3 -8 0 -6 0 -1 Z" fill="currentColor" fillOpacity={0.35} />
        </g>
      );
    case "instrucao":
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round">
          <path d="M0 -5 C-3 -7.5 -6.5 -7.5 -9 -6 L-9 7 C-6.5 5.5 -3 5.5 0 8 C3 5.5 6.5 5.5 9 7 L9 -6 C6.5 -7.5 3 -7.5 0 -5 Z" />
          <path d="M0 -5 L0 8" />
        </g>
      );
    // GDD §6f Revolta: a raised torch (the rising) over a cracked seal
    case "revolta":
      return (
        <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <path d="M-2.2 -1.4 L2.2 -1.4 L1.2 9 L-1.2 9 Z" fill="currentColor" fillOpacity={0.35} strokeWidth={1.3} />
          <path d="M0 -2.6 C-4.2 -4.6 -3.2 -8 -0.6 -10 C-0.8 -7.6 1.2 -7.4 1.6 -9 C4.4 -6.6 3.6 -3.6 0 -2.6 Z" fill="currentColor" fillOpacity={0.85} strokeWidth={1.1} />
          <path d="M-8.6 3 L-5.4 1.4 M-8.8 7 L-5.2 6.4 M8.6 3 L5.4 1.4 M8.8 7 L5.2 6.4" strokeWidth={1.3} />
        </g>
      );
  }
}

export default function MapModeToggle({ bus }: MapModeToggleProps) {
  const store = useMemo(() => attachSimHud(bus), [bus]);
  useSimState(store);
  // M2a: the army strip and order bar take this corner while a unit is selected.
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useCrownView(crown);
  const away = crown.selected !== 0 || crown.camp !== 0;
  const left = useLeftHanded();
  const mode = store.mapMode;
  const [open, setOpen] = useState(false);
  const [pulse, setPulse] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const choose = useCallback(
    (m: MapMode, keepOpen = false) => {
      if (m !== store.mapMode) {
        bus.emit("mapMode", { mode: m });
        bus.emit("sfx", { name: "rustle" });
        haptic(8);
        setPulse((k) => k + 1);
      } else bus.emit("sfx", { name: "tick" });
      if (!keepOpen) setOpen(false);
    },
    [bus, store],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e) || hud.getMenuOpen()) return;
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        const i = MAP_MODES.indexOf(store.mapMode);
        choose(MAP_MODES[(i + 1) % MAP_MODES.length], true);
      } else if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [choose, store]);

  return (
    <div ref={rootRef} className={styles.root} data-left={left || undefined} data-open={open || undefined} data-away={away || undefined} style={{ pointerEvents: "none" }}>
      <div className={styles.fan} role="radiogroup" aria-label="Modo do mapa" aria-hidden={!open}>
        {MAP_MODES.map((m, i) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            tabIndex={open ? 0 : -1}
            className={styles.option}
            data-mode={m}
            data-on={mode === m || undefined}
            style={{ transitionDelay: open ? `${i * 45}ms` : "0ms" }}
            onClick={() => choose(m)}
          >
            <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
              <ModeIcon mode={m} />
            </svg>
            <span className={styles.optionText}>
              <span className={styles.optionLabel}>{MAP_MODE_LABEL[m]}</span>
              <span className={styles.optionHint}>{HINT[m]}</span>
            </span>
          </button>
        ))}
      </div>
      <TeiaLegend bus={bus} shown={mode === "teia" && !open} />
      <RevoltLegend bus={bus} shown={mode === "revolta" && !open} />
      <button
        type="button"
        className={styles.pill}
        data-mode={mode}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Mapa: ${MAP_MODE_LABEL[mode]} (M para trocar)`}
        onClick={() => {
          bus.emit("sfx", { name: open ? "close" : "open" });
          setOpen((o) => !o);
        }}
        onPointerEnter={(e) => e.pointerType === "mouse" && bus.emit("sfx", { name: "tick" })}
      >
        <span key={pulse} className={styles.pillIcon} aria-hidden>
          <svg viewBox="-12 -12 24 24" width="20" height="20">
            <ModeIcon mode={mode} />
          </svg>
        </span>
        <span className={styles.pillText}>
          <span className={styles.pillLabel}>Mapa:</span> {MAP_MODE_LABEL[mode]}
        </span>
        <svg className={styles.caret} viewBox="-6 -6 12 12" width="10" height="10" aria-hidden>
          <path d="M-4 2 L0 -2 L4 2" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}
