/**
 * Gold-leaf symbols for sim Chronicle events (GDD §4 Crônica, §10 Momentos), drawn in a −12..12 box
 * like CategoryGlyph. Used by the notice medallions (NoticeInput.kind), the Crônica and the civ card.
 */
import type { ReactElement } from "react";
import type { NoticeCategory } from "@/game/core/types";
import type { ChronicleEventType } from "@/game/sim/types";
import { CategoryGlyph } from "./glyphs";

const DARK = "#2a1d10";

const KNOWN: ReadonlySet<string> = new Set<ChronicleEventType>([
  "exodus",
  "tribalUnion",
  "secession",
  "collapse",
  "colony",
  "arrivalComing",
  "arrivalSettled",
  "arrivalFounded",
  "stageUp",
  "stageDown",
  "polityEnd",
  "cityFounded",
  "cityGrew",
  "capitalMoved",
  "unrest",
  "cultureSplit",
  "languageSplit",
  "numeBorn",
  "numeSplit",
  "numeFaded",
  "nascenteCaptured",
  "nascenteDepleted",
  "nascenteRelit",
  "lacuna",
  "minguante",
  "silence",
]);

export function isEventKind(kind: string | undefined): kind is ChronicleEventType {
  return !!kind && KNOWN.has(kind);
}

const CROWN = "M-8 3 L-8.6 -5.4 L-4.2 -1.4 L0 -8 L4.2 -1.4 L8.6 -5.4 L8 3 Z";
const CITY =
  "M-10 9 L-10 0 L-7.6 -2.4 L-5.2 0 L-5.2 -5 L-3.6 -5 L-3.6 -7 L-2 -7 L-2 -5 L-0.4 -5 L-0.4 -2 L2 -4.6 L4.4 -2 L4.4 -6.4 L6 -8.4 L7.6 -6.4 L7.6 1 L10 1 L10 9 Z";
const DROP = "M0 -10 C3.4 -4.6 6.6 -0.8 6.6 3.2 C6.6 7 3.6 9.6 0 9.6 C-3.6 9.6 -6.6 7 -6.6 3.2 C-6.6 -0.8 -3.4 -4.6 0 -10 Z";
const STAR = "M0 -10.5 L2.2 -2.6 L10 0 L2.2 2.6 L0 10.5 L-2.2 2.6 L-10 0 L-2.2 -2.6 Z";

/** Symbol for a Chronicle event type; unknown kinds fall back to the notice category glyph. */
export function EventGlyph({ kind, category = "distant", paint }: { kind?: string; category?: NoticeCategory; paint: string }): ReactElement {
  const arrival = kind ? ArrivalGlyph(kind, paint) : null;
  if (arrival) return arrival;
  if (!isEventKind(kind)) return <CategoryGlyph category={kind === "omen" ? "omen" : category} paint={paint} />;
  switch (kind) {
    case "exodus":
      return (
        <g>
          <path d="M-9 8 C-6 2 -2 4 0 -1 C2 -5 5 -5 7.4 -7.6" fill="none" stroke={paint} strokeWidth={1.4} strokeDasharray="2 1.6" strokeLinecap="round" />
          <path d="M4.4 -9.6 L9.8 -9.6 L9.4 -4.4 Z" fill={paint} />
          <ellipse cx={-7.4} cy={2.6} rx={1.5} ry={2.3} transform="rotate(-25 -7.4 2.6)" fill={paint} />
          <ellipse cx={-3.4} cy={6.4} rx={1.5} ry={2.3} transform="rotate(-25 -3.4 6.4)" fill={paint} />
        </g>
      );
    case "tribalUnion":
      return (
        <g fill="none" stroke={paint} strokeWidth={1.6}>
          <circle cx={0} cy={-3.6} r={4.6} />
          <circle cx={-3.9} cy={3} r={4.6} />
          <circle cx={3.9} cy={3} r={4.6} />
          <circle r={1.6} fill={paint} stroke="none" />
        </g>
      );
    case "secession":
      return (
        <g>
          <path d="M0 -10.5 L8.8 -6.8 L8.2 1.4 C7.2 6.1 3.6 8.8 0 10.8 C-3.6 8.8 -7.2 6.1 -8.2 1.4 L-8.8 -6.8 Z" fill={paint} />
          <path d="M0.6 -10.6 L-1.8 -4.6 L1.6 -1.4 L-1.6 2.6 L1.2 6 L-0.4 10.8" fill="none" stroke={DARK} strokeWidth={1.5} strokeLinejoin="round" />
        </g>
      );
    case "collapse":
      return (
        <g>
          <path d="M-8 3 L-8.6 -5.4 L-4.2 -1.4 L-1.2 -6.2 L-2.6 -1.6 L-0.4 0.6 L-2 3 Z" fill={paint} />
          <path d="M1.6 3.8 L0.8 1.2 L3 -1.2 L1.4 -6.4 L5 -0.8 L9.4 -4.4 L8.8 3.8 Z" fill={paint} transform="rotate(12 5 0)" />
          <rect x={-9} y={5.6} width={7.6} height={2.4} rx={0.5} fill={paint} />
          <rect x={1.8} y={6.4} width={7.6} height={2.4} rx={0.5} fill={paint} transform="rotate(8 5 7)" />
          <circle cx={0.6} cy={9.6} r={0.9} fill={paint} />
        </g>
      );
    case "colony":
      return (
        <g>
          <path d="M-9.6 3.4 L9.6 3.4 L6.4 8.6 L-6.4 8.6 Z" fill={paint} />
          <path d="M0 -10.4 L0 3" stroke={paint} strokeWidth={1.2} />
          <path d="M0.9 -9.6 C6.4 -6 7.6 -1.6 6.8 1.8 L0.9 1.8 Z" fill={paint} />
          <path d="M-0.9 -6.6 C-4.6 -4 -5.6 -1 -5 1.8 L-0.9 1.8 Z" fill={paint} opacity={0.85} />
          <path d="M-10 10.6 C-6.6 9.4 -3.4 11.4 0 10.4 C3.4 9.4 6.6 11.4 10 10.4" fill="none" stroke={paint} strokeWidth={0.9} />
        </g>
      );
    case "arrivalComing":
    case "arrivalSettled":
    case "arrivalFounded":
      return ArrivalGlyph(kind, paint) ?? <CategoryGlyph category={category} paint={paint} />;
    case "stageUp":
    case "stageDown":
      return (
        <g>
          <path d={CROWN} fill={paint} transform={kind === "stageDown" ? "rotate(-14) translate(0 1)" : undefined} />
          <rect x={-8} y={4.4} width={16} height={2.4} rx={0.6} fill={paint} />
          <path
            d={kind === "stageUp" ? "M-4 11 L0 8 L4 11" : "M-4 8.4 L0 11.4 L4 8.4"}
            fill="none"
            stroke={paint}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cy={-9.4} r={1.3} fill={paint} />
        </g>
      );
    case "polityEnd":
      return (
        <g>
          <rect x={-2.6} y={-1.4} width={5.2} height={10.4} rx={0.8} fill={paint} />
          <path d="M-5.6 9.6 L5.6 9.6" stroke={paint} strokeWidth={1.6} strokeLinecap="round" />
          <path d="M0 -1.6 L0 -3.4 C2.4 -5 -2.4 -6.6 0 -8.4 C2 -9.8 -1 -11 0.6 -11.6" fill="none" stroke={paint} strokeWidth={1} strokeLinecap="round" opacity={0.85} />
        </g>
      );
    case "cityFounded":
      return (
        <g>
          <path d={CITY} fill={paint} />
          <path d="M-12 9.6 L12 9.6" stroke={paint} strokeWidth={1} />
          <circle cx={6.8} cy={-1.6} r={0.8} fill={DARK} opacity={0.6} />
        </g>
      );
    case "cityGrew":
      return (
        <g>
          <path d={CITY} fill={paint} transform="translate(0 1.4) scale(0.92)" />
          <path d="M-6.6 -6 L-6.6 -11 M-9 -8.6 L-6.6 -11 L-4.2 -8.6" fill="none" stroke={paint} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "capitalMoved":
      return (
        <g>
          <path d="M-9 9 L-9 -3 L-10.4 -3 L-10.4 -7 L-8.2 -7 L-8.2 -5.4 L-6.6 -5.4 L-6.6 -7 L-4.4 -7 L-4.4 -3 L-5.8 -3 L-5.8 9 Z" fill={paint} />
          <path d="M-2 1 L8 1 M5 -2.4 L8.6 1 L5 4.4" fill="none" stroke={paint} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
          <path d="M-0.6 7 L10 7" stroke={paint} strokeWidth={0.9} strokeDasharray="1.6 1.4" />
        </g>
      );
    case "unrest":
      return (
        <g>
          <path d="M0 -10.5 C4.4 -5.4 6.4 -2 5.4 2.2 C4.8 5 2.6 6.6 0 6.6 C-2.6 6.6 -4.8 5 -5.4 2.2 C-6 -1.2 -3.2 -3.4 -2.2 -6.4 C-1 -3.8 0 -3.2 1.2 -2.6 C1.6 -5.4 0.6 -7.8 0 -10.5 Z" fill={paint} />
          <path d="M-8 10 L8 10" stroke={paint} strokeWidth={1.4} strokeLinecap="round" strokeDasharray="2.4 1.6" />
        </g>
      );
    case "cultureSplit":
      return (
        <g fill="none" stroke={paint} strokeWidth={1.6} strokeLinecap="round">
          <path d="M0 10.5 L0 1 C0 -3 -6 -4 -6.6 -9.6" />
          <path d="M0 1 C0 -3 6 -4 6.6 -9.6" />
          <circle cx={-6.6} cy={-9.6} r={1.8} fill={paint} stroke="none" />
          <circle cx={6.6} cy={-9.6} r={1.8} fill={paint} stroke="none" />
        </g>
      );
    case "languageSplit":
      return (
        <g>
          <path d="M-10 -8 L-1 -8 C0.6 -8 0.6 -3 -1 -3 L-6 -3 L-8.6 0 L-8 -3 L-10 -3 Z" fill={paint} />
          <path d="M10 1 L1 1 C-0.6 1 -0.6 6 1 6 L6 6 L8.6 9 L8 6 L10 6 Z" fill={paint} opacity={0.85} />
          <path d="M-7.6 -5.6 L-3 -5.6 M3 3.6 L7.6 3.6" stroke={DARK} strokeWidth={0.8} opacity={0.6} />
        </g>
      );
    case "numeBorn":
      return (
        <g>
          {[0, 45, 90, 135].map((a) => (
            <line key={a} x1={0} y1={-11.6} x2={0} y2={-7.6} stroke={paint} strokeWidth={0.9} strokeLinecap="round" transform={`rotate(${a + 22.5})`} />
          ))}
          <path d={STAR} fill={paint} transform="scale(0.82)" />
          <circle r={1.8} fill="#fff6d8" opacity={0.9} />
        </g>
      );
    case "numeSplit":
      return (
        <g>
          <path d={STAR} fill={paint} transform="translate(-4.2 -2.6) scale(0.56)" />
          <path d={STAR} fill={paint} transform="translate(4.6 3.4) scale(0.5)" />
          <path d="M-1.4 0.4 L1.8 0.8" stroke={paint} strokeWidth={0.8} strokeDasharray="1 1" />
        </g>
      );
    case "numeFaded":
      return <path d={STAR} fill="none" stroke={paint} strokeWidth={1.3} strokeLinejoin="round" transform="scale(0.85)" />;
    case "nascenteCaptured":
      return (
        <g>
          <path d={DROP} fill={paint} transform="scale(0.8)" />
          <circle r={10} fill="none" stroke={paint} strokeWidth={0.9} strokeDasharray="2.2 1.6" />
          <circle cx={-1.6} cy={1.4} r={1.4} fill="#fff6d8" opacity={0.8} />
        </g>
      );
    case "nascenteDepleted":
      return (
        <g>
          <path d={DROP} fill="none" stroke={paint} strokeWidth={1.5} />
          <path d="M0.6 -6 L-1.4 -1 L1.6 2 L-0.8 6.6" fill="none" stroke={paint} strokeWidth={1.1} strokeLinejoin="round" />
        </g>
      );
    case "nascenteRelit":
      return (
        <g>
          <path d={DROP} fill={paint} transform="translate(-1.6 1) scale(0.72)" />
          <path d={STAR} fill={paint} transform="translate(6.4 -6.4) scale(0.36)" />
          <path d={STAR} fill={paint} transform="translate(7.8 3.4) scale(0.22)" />
        </g>
      );
    case "lacuna":
      return (
        <g>
          <circle r={10} fill="none" stroke={paint} strokeWidth={1.4} />
          <circle r={6.8} fill="#140c22" stroke="#a585e0" strokeWidth={0.8} />
          <circle cx={-8.8} cy={-8} r={0.9} fill={paint} />
          <circle cx={9.4} cy={-4.4} r={0.7} fill={paint} />
          <circle cx={6} cy={9.2} r={0.8} fill={paint} />
          <path d="M-9.6 4 C-7.6 3.4 -6.8 2 -6.4 1" fill="none" stroke={paint} strokeWidth={0.7} />
        </g>
      );
    case "minguante":
      return (
        <g>
          <path d="M-2.4 -9.8 A10 10 0 1 1 -2.4 9.8 A7.8 7.8 0 1 0 -2.4 -9.8 Z" fill={paint} />
          <circle cx={-6.6} cy={-1} r={0.9} fill={paint} opacity={0.5} />
        </g>
      );
    case "silence":
      return (
        <g>
          <path d="M9 -10 C2 -8 -4 -2 -6 6 C-2 2 3 -1 6 -4 C3 -1 -1 2 -5 7" fill={paint} />
          <path d="M-6 6 L-8 10" stroke={paint} strokeWidth={1.2} strokeLinecap="round" />
          <path d="M-11 10.6 L10 10.6" stroke={paint} strokeWidth={0.9} />
        </g>
      );
    default:
      // M2a event types (war, dynasty, sieges…): ui-audio draws their own glyphs (docs/M2-SPEC.md §9).
      return <CategoryGlyph category={category} paint={paint} />;
  }
}

/**
 * GDD §4 "Povos que chegam" (pseudo-kinds from simEvents ARRIVAL_KIND): a wandering banner on a
 * dotted trail (arrival), a tent pitched on the border line (settled as a minority), a tent under a
 * rising star (a new people founded).
 */
function ArrivalGlyph(kind: string, paint: string): ReactElement | null {
  const TENT = "M-7.4 7.4 L0 -5.2 L7.4 7.4 Z";
  switch (kind) {
    case "arrivalComing":
      return (
        <g>
          <path d="M-10 9 C-7 6.6 -4.6 8.6 -2 6.2" fill="none" stroke={paint} strokeWidth={1.3} strokeDasharray="1.6 1.6" strokeLinecap="round" />
          <path d="M1.4 9.6 L1.4 -10" stroke={paint} strokeWidth={1.5} strokeLinecap="round" />
          <path d="M2.2 -9.6 L10 -7.4 L6.6 -5 L10 -2.6 L2.2 -2.6 Z" fill={paint} />
          <ellipse cx={-1.4} cy={9.4} rx={1.3} ry={0.8} fill={paint} />
          <ellipse cx={5} cy={9.4} rx={1.3} ry={0.8} fill={paint} opacity={0.75} />
        </g>
      );
    case "arrivalSettled":
      return (
        <g>
          <path d={TENT} fill={paint} />
          <path d="M0 7.4 L-1.8 1.8 L1.8 1.8 Z" fill={DARK} opacity={0.75} />
          <path d="M0 -5.2 L0 -9.6 L3.6 -8.4 L0 -7.2" fill={paint} stroke={paint} strokeWidth={0.8} strokeLinejoin="round" />
          <path d="M-11 9.8 L11 9.8" stroke={paint} strokeWidth={1.1} strokeDasharray="2.4 1.4" />
        </g>
      );
    case "arrivalFounded":
      return (
        <g>
          <path d="M-8.4 9.6 L0 -2.4 L8.4 9.6 Z" fill={paint} />
          <path d="M0 9.6 L-2 4 L2 4 Z" fill={DARK} opacity={0.75} />
          <path d="M0 -11 L1.3 -7.4 L5 -6.6 L1.3 -5.8 L0 -2.2 L-1.3 -5.8 L-5 -6.6 L-1.3 -7.4 Z" fill={paint} />
        </g>
      );
    default:
      return null;
  }
}
