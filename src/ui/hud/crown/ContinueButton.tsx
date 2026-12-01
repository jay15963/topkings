"use client";

/**
 * "Continuar" on the title screen (docs/M2-SPEC.md §2.15, §9; GDD §2 "Sair do app… pausa e salva"):
 * a gold seal-button that resumes the autosave — "Continuar" over "2731 a.S. · Casa Vessar · salvo há
 * 2 min". Presentational: the lead's save module (src/game/save/**) reads IndexedDB and passes the
 * slot's summary; TitleScreen mounts it (its own taps start a new world, so this one stops the event).
 */
import { useState, type MouseEvent, type PointerEvent } from "react";
import { fmtYear } from "../simHud";
import styles from "./ContinueButton.module.css";

export interface ContinueSummary {
  yearAS: number;
  /** "Casa Vessar" ("" for a spectator game). */
  houseName: string;
  /** Wall-clock ms when it was saved (UI only). */
  savedAt: number;
}

export interface ContinueButtonProps {
  save: ContinueSummary;
  onContinue: () => void;
  /** The world is still loading behind the title: show it, but wait. */
  disabled?: boolean;
  /** Wall-clock "now" (ms) for the "salvo há…" phrase; defaults to Date.now(). */
  now?: number;
}

/** "agora mesmo", "há 2 min", "há 3 h", "há 2 dias". */
export function savedAgo(savedAt: number, now: number): string {
  const s = Math.max(0, (now - savedAt) / 1000);
  if (s < 50) return "agora mesmo";
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "ontem" : `há ${d} dias`;
}

export default function ContinueButton({ save, onContinue, disabled, now }: ContinueButtonProps) {
  // "Now" is read once (the title screen is short-lived; the phrase need not tick).
  const [mountedAt] = useState(() => Date.now());
  const stop = (e: MouseEvent | PointerEvent) => e.stopPropagation();
  const line = [fmtYear(save.yearAS), save.houseName, `salvo ${savedAgo(save.savedAt, now ?? mountedAt)}`].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      className={styles.root}
      disabled={disabled}
      data-waiting={disabled || undefined}
      onPointerDown={stop}
      onClick={(e) => {
        stop(e);
        if (!disabled) onContinue();
      }}
      aria-label={`Continuar: ${line}`}
    >
      <span className={styles.seal} aria-hidden>
        <svg viewBox="-24 -24 48 48" width="44" height="44">
          <defs>
            <radialGradient id="ctnWax" cx="0.38" cy="0.32" r="0.8">
              <stop offset="0" stopColor="#e2543a" />
              <stop offset="0.55" stopColor="#a8241a" />
              <stop offset="1" stopColor="#5e0d08" />
            </radialGradient>
          </defs>
          <path d="M0 -22 C9 -22.6 15 -17 19 -11 C23 -4 22.6 5 18 12 C14 19 6 21.4 -2 22 C-10 22 -17 18 -20 11 C-23 4 -21.4 -6 -18 -13 C-14 -19 -8 -22 0 -22 Z" fill="url(#ctnWax)" />
          <circle r={16} fill="none" stroke="#5a120a" strokeWidth={1.2} opacity={0.6} />
          <path d="M-6 -9 L8 0 L-6 9 Z" fill="#ffcfb2" stroke="#5a120a" strokeWidth={0.8} strokeLinejoin="round" />
        </svg>
      </span>
      <span className={styles.text}>
        <span className={styles.label}>Continuar</span>
        <span className={styles.line}>{line}</span>
      </span>
    </button>
  );
}
