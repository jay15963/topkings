"use client";

/**
 * Small M3 inserts for existing cards (ui-audio): the supply / attrition line on the army strip and
 * the Fé row in the realm card's economy list. Render nothing until the sim sends the fields.
 */
import { useMemo } from "react";
import type { Bus } from "@/game/core/bus";
import { attachM3, useM3 } from "./m3View";
import { SEASON_LABEL, seasonAt } from "@/game/time/calendar";
import styles from "./DepthBits.module.css";

type SupplyTone = "home" | "supplied" | "cut";
type SeasonGlyph = "sun" | "leaf" | "bud" | "snow" | "storm" | "rain";

const SUPPLY_TEXT: Record<SupplyTone, string> = { home: "Em casa", supplied: "Abastecida", cut: "Sem suprimento" };

/** Army fields the sim adds in M3 (crownTypes ArmyInfo.supply / season / attritionDay), read loosely. */
interface ArmyDepth {
  id: number;
  lat?: number;
  supply?: SupplyTone;
  season?: "none" | "winter" | "harshWinter" | "monsoon";
  attritionDay?: number;
}

/**
 * Supply / season chip on the army strip: sack (green at home, gold abroad, red and pulsing when cut),
 * the season where the host stands (sim season first, else the calendar season at its latitude) and
 * the expected losses per month. Falls back to the m3 store's `supply` list, then to season only.
 */
export function SupplyLine({ bus, army, day }: { bus: Bus; army: ArmyDepth; day?: number }) {
  const m3 = useMemo(() => attachM3(bus), [bus]);
  useM3(m3);
  const legacy = m3.supplyOf(army.id);
  const tone: SupplyTone | null =
    army.supply ?? (legacy ? (legacy.supply < 0.35 ? "cut" : legacy.supply > 0.85 ? "home" : "supplied") : null);
  const perMonth =
    army.attritionDay !== undefined ? army.attritionDay * 30 : legacy && legacy.attrition > 0 ? null : 0;
  const dayNow = day ?? m3.day;
  let season: { glyph: SeasonGlyph; text: string } | null = null;
  if (army.season === "harshWinter") season = { glyph: "storm", text: "Inverno cruel" };
  else if (army.season === "winter") season = { glyph: "snow", text: "Inverno" };
  else if (army.season === "monsoon") season = { glyph: "rain", text: "Monções" };
  else if (army.lat !== undefined && dayNow > 0) {
    const s = seasonAt(dayNow % 365, army.lat);
    season = {
      glyph: s === "inverno" ? "snow" : s === "verao" ? "sun" : s === "outono" ? "leaf" : "bud",
      text: SEASON_LABEL[s],
    };
  }
  if (!tone && !season) return null;
  const bad = tone === "cut" || army.season === "harshWinter" || (perMonth ?? 0) >= 0.03;
  const lossText =
    perMonth === null
      ? legacy
        ? ` · −${Math.round(legacy.attrition)}/mês`
        : ""
      : perMonth >= 0.002
        ? ` · −${(perMonth * 100).toFixed(perMonth < 0.1 ? 1 : 0)}%/mês`
        : "";
  return (
    <span
      className={styles.supply}
      data-tone={tone ?? undefined}
      data-bad={bad || undefined}
      title={`Suprimento e estação${lossText ? " · atrito por mês" : ""}`}
    >
      {tone && (
        <>
          <span className={styles.sack} data-tone={tone} aria-hidden />
          <span className={styles.supplyText}>{SUPPLY_TEXT[tone]}</span>
        </>
      )}
      {season && (
        <span className={styles.season} data-glyph={season.glyph}>
          <SeasonIcon g={season.glyph} />
          {season.text}
        </span>
      )}
      {lossText && <span className={styles.loss}>{lossText.replace(" · ", "")}</span>}
    </span>
  );
}

function SeasonIcon({ g }: { g: SeasonGlyph }) {
  const common = { viewBox: "-6 -6 12 12", width: 11, height: 11, "aria-hidden": true, className: styles.seasonIcon } as const;
  switch (g) {
    case "snow":
    case "storm":
      return (
        <svg {...common}>
          <path d="M0 -5 V5 M-4.3 -2.5 L4.3 2.5 M-4.3 2.5 L4.3 -2.5" stroke={g === "storm" ? "#2a4a7a" : "#5a86b8"} strokeWidth="1.3" strokeLinecap="round" />
          <circle r="1.3" fill="#e8f2ff" stroke="#5a86b8" strokeWidth="0.6" />
        </svg>
      );
    case "rain":
      return (
        <svg {...common}>
          <path d="M-4 -1 C-5 -4 -1 -5.5 0.5 -3.5 C2 -5 5 -3.5 4 -1 Z" fill="#9fb4c8" stroke="#4a6680" strokeWidth="0.6" />
          <path d="M-2.5 1 L-3.3 4 M0.5 1 L-0.3 4.5 M3.3 1 L2.5 4" stroke="#3a7ab8" strokeWidth="1" strokeLinecap="round" />
        </svg>
      );
    case "sun":
      return (
        <svg {...common}>
          <circle r="2.6" fill="#f6c04a" stroke="#a8781e" strokeWidth="0.6" />
          <path d="M0 -5.5 V-4 M0 4 V5.5 M-5.5 0 H-4 M4 0 H5.5 M-3.9 -3.9 L-2.9 -2.9 M2.9 2.9 L3.9 3.9 M-3.9 3.9 L-2.9 2.9 M2.9 -2.9 L3.9 -3.9" stroke="#d99a2a" strokeWidth="1" strokeLinecap="round" />
        </svg>
      );
    case "leaf":
      return (
        <svg {...common}>
          <path d="M-4 4 C-4 -2 0 -5 5 -5 C5 0 2 4 -4 4 Z" fill="#c8682a" stroke="#6e3010" strokeWidth="0.6" />
          <path d="M-4 4 L2 -2" stroke="#6e3010" strokeWidth="0.6" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M0 5 V-1" stroke="#3d6b2a" strokeWidth="1" />
          <path d="M0 -1 C-3 -1 -4 -4 -4 -5 C-1 -5 0 -3 0 -1 Z M0 0 C3 0 4 -3 4 -4 C1 -4 0 -2 0 0 Z" fill="#6fae4a" stroke="#3d6b2a" strokeWidth="0.5" />
        </svg>
      );
  }
}

export function FaithRow({ bus, cultureId }: { bus: Bus; cultureId: number }) {
  const m3 = useMemo(() => attachM3(bus), [bus]);
  useM3(m3);
  const f = m3.faithOf(cultureId);
  if (!f) return null;
  return (
    <div className={styles.faith}>
      <dt>
        <span className={styles.flame} aria-hidden />
        Fé
      </dt>
      <dd>
        {f.pantheon}{" "}
        <small>
          {Math.round(f.fervour * 100)}%{f.state === "cisma" ? " · Cisma" : ""}
        </small>
      </dd>
    </div>
  );
}
