"use client";
/**
 * render M5 "Mapa" (GDD §6c Interface / Suprimento e desgaste, docs/M5-SPEC.md "Mapa"): a DOM overlay
 * glued to the map canvas that carries the UI symbols drawn ON the map in screen px (they never scale
 * with the zoom, like the strength plates):
 *  - city nameplates: flag + name + population (parchment; red at war with the player, blue for allies,
 *    a gold filet on the player's own cities, a small crown on capitals), the siege bar and the GDD §6f
 *    revolt medallion (yellow risk, red pulsing imminent rising, rebel banner when risen; % chip in the
 *    Revolta map mode);
 *  - army badges: the realm flag beside the host, a small attrition bar (red loses men, yellow holds,
 *    green heals the wounded), a pulsing reason medallion when attriting (hover: the reason), and the
 *    land / sea medallion over colonists (will the village reach the sea?);
 *  - one hover tooltip (deposit names, set by the economy layer).
 * Content goes through React (flags are the HUD's <Flag> SVG) at most ~4×/s and only when it changes;
 * positions are written straight to the elements every frame (transform + opacity, no layout reads).
 * One overlay per canvas host (getMapOverlay), shared by the armies and economy layers.
 */
import { memo, useCallback, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import Flag from "@/ui/hud/flags/Flag";
import type { FlagSpec } from "../../sim/types";

export type AttrTier = "red" | "yellow" | "green";
/** Reason medallion glyphs. */
export type AttrIcon = "supply" | "far" | "border" | "budget" | "hunger" | "winter" | "other";

export interface CityPlate {
  kind: "city";
  key: string;
  name: string;
  pop: string;
  flag: FlagSpec | null;
  /** "war" red, "ally" blue, "own" green, "" plain parchment. */
  rel: "war" | "ally" | "own" | "";
  capital: boolean;
  /** Bigger plate for big cities (0 small … 2 big). */
  size: 0 | 1 | 2;
  /** Under siege: 0..1 toward the fall, with the tooltip text; absent when not besieged. */
  siege?: { p: number; text: string };
  /** GDD §6f revolt medallion (risk / imminent / risen) or, in the Revolta map mode, the % chip. */
  revolt?: PlateRevolt;
  /** GDD §6h: the player's unit / ship in work (glyph path, 0..1 progress, more queued, tooltip lines joined " | "). */
  queue?: { glyph: string; ship: boolean; p: number; more: number; text: string };
}

/** A plate's revolt mark: tier, revolt % and the tooltip lines (joined with " | "). */
export interface PlateRevolt {
  tier: "calm" | "warn" | "crit" | "risen";
  pct: number;
  text: string;
  /** Show the % chip (Revolta map mode). */
  chip: boolean;
}

export interface ArmyBadge {
  kind: "army";
  key: string;
  flag: FlagSpec | null;
  tier: AttrTier;
  /** 0..1 fill of the bar (men / menMax). */
  fill: number;
  /** Reason medallions (only when attriting). */
  reasons: { icon: AttrIcon; text: string }[];
  /** Colonist: "land" | "sea" medallion, "" none. */
  colony: "land" | "sea" | "";
  rel: "war" | "ally" | "own" | "";
}

/** render-navy (M5 Passada B): a fleet's badge — flag, hull/attrition bar, a discreet supply (stock) icon. */
export interface FleetBadge {
  kind: "fleet";
  key: string;
  flag: FlagSpec | null;
  tier: AttrTier;
  /** 0..1 hull of the fleet (bar fill). */
  fill: number;
  /** Fleet stock level: "green" full, "yellow" low, "red" critical, "" no stock carried. */
  supply: AttrTier | "";
  /** Short supply hint ("Estoque: 120 de 400"). */
  supplyText: string;
  /** Number of ships (shown as a tiny count when > 1). */
  ships: number;
  rel: "war" | "ally" | "own" | "";
}

export type OverlayItem = CityPlate | ArmyBadge | FleetBadge;

interface Slot {
  item: OverlayItem;
  sig: string;
  el: HTMLElement | null;
  x: number;
  y: number;
  a: number;
  want: number;
  used: boolean;
  z: number;
  /** Last values written to the element (skip unchanged style writes). */
  wt: string;
  wo: string;
  wz: number;
}

const CSS = `
.tkmo-root{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:hidden;contain:strict;font-family:var(--font-display, var(--font-text)), Georgia, serif}
.tkmo-it{position:absolute;left:0;top:0;will-change:transform,opacity;opacity:0}
.tkmo-in{animation:tkmo-pop .42s cubic-bezier(.2,1.5,.4,1) both}
@keyframes tkmo-pop{from{transform:translateY(5px) scale(.7);opacity:0}to{transform:none;opacity:1}}
.tkmo-anc{transform:translate(-50%,-100%)}
.tkmo-city{position:relative;display:flex;align-items:center;gap:4px;padding:1px 7px 1px 3px;border-radius:9px;white-space:nowrap;
 background:linear-gradient(#f7ecd2,#e3cfa4);color:#3a2612;border:1px solid rgba(90,60,25,.55);box-shadow:0 2px 5px rgba(20,12,4,.38),inset 0 1px 0 rgba(255,255,255,.55);
 font-size:11px;line-height:15px;font-weight:700;letter-spacing:.02em}
.tkmo-city.s1{font-size:12px;line-height:16px}.tkmo-city.s2{font-size:13.5px;line-height:18px;padding:2px 8px 2px 4px}
.tkmo-q{position:absolute;right:calc(100% + 6px);top:50%;width:26px;height:26px;margin-top:-13px;display:grid;place-items:center;pointer-events:auto;cursor:help;color:#3a2612;
 animation:tkmo-qin .45s cubic-bezier(.2,1.5,.4,1) both}
.tkmo-q .ring{position:absolute;inset:0;border-radius:50%;background:conic-gradient(#f6c94a var(--q),rgba(60,38,14,.55) 0);box-shadow:0 2px 6px rgba(20,12,4,.45),0 0 8px rgba(246,201,74,.45);transition:background .4s}
.tkmo-q .ring::after{content:"";position:absolute;inset:3px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fffaf0,#efdcae 70%,#d9bf86);box-shadow:inset 0 0 0 1px rgba(90,60,25,.5)}
.tkmo-q.ship .ring::after{background:radial-gradient(circle at 35% 30%,#f2fbff,#bcdcef 70%,#8fbad6)}
.tkmo-q svg{position:relative;width:15px;height:15px;animation:tkmo-qbob 2.4s ease-in-out infinite}
.tkmo-q .more{position:absolute;right:-9px;top:-5px;min-width:15px;padding:0 3px;border-radius:8px;background:linear-gradient(#a3241a,#6e130c);color:#fff3d6;font-size:9.5px;line-height:14px;font-weight:800;text-align:center;box-shadow:0 1px 2px rgba(0,0,0,.5),0 0 0 1px #f6d98a}
.tkmo-q::before{content:"";position:absolute;right:-6px;top:50%;width:6px;height:1px;margin-top:-.5px;background:rgba(246,217,138,.8)}
.tkmo-q .tt{display:none;position:absolute;bottom:31px;left:0;background:linear-gradient(#f7ecd2,#e8d6ae);color:#3a2612;border:1px solid #9a7a40;border-radius:6px;
 padding:4px 9px 5px;font-size:11px;line-height:14.5px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.4);font-weight:600;text-align:left;z-index:2}
.tkmo-q .tt b{display:block;font-size:12.5px;font-weight:800;color:#6a4a12}
.tkmo-q .tt small{display:block;font-size:10px;font-style:italic;opacity:.7;margin-top:2px}
.tkmo-q:hover .tt{display:block}
@keyframes tkmo-qin{from{transform:translateX(6px) scale(.4);opacity:0}to{transform:none;opacity:1}}
@keyframes tkmo-qbob{0%,100%{transform:translateY(0)}50%{transform:translateY(-1px) rotate(-4deg)}}
@media (prefers-reduced-motion: reduce){.tkmo-q,.tkmo-q svg{animation:none}}
.tkmo-siege{display:flex;align-items:center;gap:3px;margin-left:2px}.tkmo-siege::before{content:"⚔";font-size:11px;color:#ffd9c9;text-shadow:0 1px 2px rgba(0,0,0,.8)}.tkmo-siege .tkmo-bar{width:34px;height:6px}
.tkmo-rv{position:relative;pointer-events:auto;cursor:help;flex:none;display:grid;place-items:center;width:15px;height:15px;margin:0 -2px 0 1px;border-radius:50%;
 box-shadow:0 0 0 1px rgba(40,20,6,.85),0 1px 3px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.45)}
.tkmo-rv svg{width:10px;height:10px;filter:none}
.tkmo-rv.warn{background:radial-gradient(circle at 35% 30%,#fff0a8,#e0a21c 62%,#9a6508)}
.tkmo-rv.crit{background:radial-gradient(circle at 35% 30%,#ffb08e,#d2301c 60%,#7a0f08);animation:tkmo-rvp 1.25s ease-in-out infinite}
.tkmo-rv.crit::after{content:"";position:absolute;inset:-2px;border-radius:50%;border:2px solid rgba(255,90,50,.75);animation:tkmo-rvr 1.25s ease-out infinite;pointer-events:none}
.tkmo-rv.risen{border-radius:3px 3px 8px 8px;background:linear-gradient(#5a1410,#2a0605);box-shadow:0 0 0 1px #ffb36a,0 1px 3px rgba(0,0,0,.6);animation:tkmo-flag 2.2s ease-in-out infinite;transform-origin:50% 100%}
.tkmo-rv.calm{background:radial-gradient(circle at 35% 30%,#d9f5b8,#4f9a3a 62%,#25581c)}
@keyframes tkmo-rvp{0%,100%{transform:scale(1);filter:brightness(1)}50%{transform:scale(1.16);filter:brightness(1.25)}}
@keyframes tkmo-rvr{0%{transform:scale(.8);opacity:.9}100%{transform:scale(1.9);opacity:0}}
@keyframes tkmo-flag{0%,100%{transform:skewY(0)}50%{transform:skewY(-6deg)}}
.tkmo-rv .tt{display:none;position:absolute;bottom:19px;left:50%;transform:translateX(-50%);background:linear-gradient(#f7ecd2,#e8d6ae);color:#3a2612;border:1px solid #9a7a40;border-radius:6px;
 padding:4px 9px 5px;font-size:11px;line-height:14.5px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.4);font-weight:600;text-align:left;z-index:2}
.tkmo-rv .tt b{display:block;font-size:12.5px;font-weight:800}
.tkmo-rv .tt b.warn{color:#8a5f08}.tkmo-rv .tt b.crit,.tkmo-rv .tt b.risen{color:#a3241a}.tkmo-rv .tt b.calm{color:#2f6f25}
.tkmo-rv .tt small{display:block;font-size:10px;font-style:italic;opacity:.7;margin-top:2px}
.tkmo-rv:hover{animation:none}.tkmo-rv:hover .tt{display:block}
.tkmo-pct{flex:none;margin:0 -3px 0 3px;padding:0 5px;border-radius:7px;font-size:.8em;line-height:1.35;font-weight:800;font-variant-numeric:tabular-nums;color:#fff;
 text-shadow:0 1px 1px rgba(0,0,0,.45);box-shadow:inset 0 0 0 1px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.35);animation:tkmo-pop .4s cubic-bezier(.2,1.5,.4,1) both}
.tkmo-city .p{font-weight:600;font-size:.82em;opacity:.78;font-variant-numeric:tabular-nums}
.tkmo-city .p::before{content:"";display:inline-block;width:1px;height:.9em;margin:0 5px -1px 1px;background:currentColor;opacity:.4}
.tkmo-city .cr{color:#b8862a;font-size:.9em;margin-right:-1px;text-shadow:0 1px 0 rgba(255,255,255,.5)}
.tkmo-city.own{background:linear-gradient(#4f9a5a,#2b6334);color:#f1fbe9;border-color:#173a1d;box-shadow:0 2px 5px rgba(20,12,4,.38),inset 0 0 0 1px rgba(242,207,115,.75)}
.tkmo-city.own .cr{color:#ffe08a}
.tkmo-city.war{background:linear-gradient(#b8432f,#7c1f16);color:#fff1e2;border-color:#3e0d08;animation:tkmo-pop .42s cubic-bezier(.2,1.5,.4,1) both,tkmo-war 2.4s ease-in-out .42s infinite}
.tkmo-city.war .cr{color:#ffd47a}
@keyframes tkmo-war{0%,100%{box-shadow:0 2px 5px rgba(20,12,4,.4),0 0 0 0 rgba(220,60,40,.0)}50%{box-shadow:0 2px 5px rgba(20,12,4,.4),0 0 9px 2px rgba(230,70,40,.55)}}
.tkmo-city.ally{background:linear-gradient(#4f7fc0,#2a4f86);color:#eef5ff;border-color:#142a4c}
.tkmo-city.ally .cr{color:#ffe08a}
.tkmo-city svg{flex:none;filter:drop-shadow(0 1px 1px rgba(0,0,0,.35))}
.tkmo-army,.tkmo-fleet{padding:2px 5px 2px 3px;border-radius:8px;border:1px solid transparent}
.tkmo-army.r-own,.tkmo-fleet.r-own{background:linear-gradient(#4f9a5a,#2b6334);border-color:#173a1d;box-shadow:0 2px 4px rgba(20,12,4,.4),inset 0 0 0 1px rgba(242,207,115,.55)}
.tkmo-army.r-ally,.tkmo-fleet.r-ally{background:linear-gradient(#4f7fc0,#2a4f86);border-color:#142a4c;box-shadow:0 2px 4px rgba(20,12,4,.4)}
.tkmo-army.r-war,.tkmo-fleet.r-war{background:linear-gradient(#b8432f,#7c1f16);border-color:#3e0d08;animation:tkmo-war 2.4s ease-in-out infinite}
.tkmo-army{display:flex;align-items:center;gap:3px}
.tkmo-army svg{flex:none;filter:drop-shadow(0 1px 1px rgba(0,0,0,.45))}
.tkmo-bar{position:relative;width:28px;height:6px;border-radius:3px;background:rgba(20,14,8,.72);box-shadow:0 0 0 1px rgba(255,240,210,.55),0 1px 2px rgba(0,0,0,.5);overflow:hidden}
.tkmo-bar i{position:absolute;left:0;top:0;bottom:0;border-radius:3px;transition:width .6s ease,background-color .6s ease}
.tkmo-bar.red i{background:linear-gradient(#ff7a5c,#c2271a);animation:tkmo-blink 1.1s ease-in-out infinite}
.tkmo-bar.yellow i{background:linear-gradient(#ffe48a,#d39a16)}
.tkmo-bar.green i{background:linear-gradient(#9ff08a,#2f9a32)}
.tkmo-bar.green::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.55),transparent);transform:translateX(-100%);animation:tkmo-heal 2.2s ease-in-out infinite}
@keyframes tkmo-blink{50%{filter:brightness(1.45)}}
@keyframes tkmo-heal{to{transform:translateX(100%)}}
.tkmo-why{position:relative;pointer-events:auto;cursor:help;width:15px;height:15px;border-radius:50%;display:grid;place-items:center;
 background:radial-gradient(circle at 35% 30%,#ff9a7a,#b4231a 70%);box-shadow:0 0 0 1px #3e0d08,0 1px 3px rgba(0,0,0,.5);animation:tkmo-throb 1.6s ease-in-out infinite}
.tkmo-why svg{width:10px;height:10px;filter:none}
@keyframes tkmo-throb{0%,100%{transform:scale(1)}50%{transform:scale(1.14)}}
.tkmo-why .tt{display:none;position:absolute;bottom:19px;left:50%;transform:translateX(-50%);background:linear-gradient(#f7ecd2,#e8d6ae);color:#3a2612;border:1px solid #9a7a40;border-radius:6px;
 padding:4px 8px;font-size:11.5px;line-height:15px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.4);font-weight:600}
.tkmo-why:hover{animation:none}.tkmo-why:hover .tt{display:block}
.tkmo-hint{position:relative;pointer-events:auto;cursor:help;padding:3px 0}
.tkmo-hint .tt{display:none;position:absolute;bottom:13px;left:50%;transform:translateX(-50%);background:linear-gradient(#f7ecd2,#e8d6ae);color:#3a2612;border:1px solid #9a7a40;border-radius:6px;
 padding:3px 8px;font-size:11px;line-height:14px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.4);font-weight:600}
.tkmo-hint:hover .tt{display:block}
.tkmo-col{pointer-events:auto;cursor:help;width:16px;height:16px;border-radius:50%;display:grid;place-items:center;box-shadow:0 0 0 1px rgba(30,20,10,.75),0 1px 3px rgba(0,0,0,.5)}
.tkmo-col.sea{background:radial-gradient(circle at 35% 30%,#9fd4ff,#2b6fb3 70%)}
.tkmo-col.land{background:radial-gradient(circle at 35% 30%,#e8d38c,#8a6a2a 70%)}
.tkmo-col svg{width:11px;height:11px;filter:none}
.tkmo-tip{position:absolute;left:0;top:0;pointer-events:none;opacity:0;transition:opacity .15s ease;white-space:nowrap;transform:translate(-50%,-100%);
 background:linear-gradient(#f7ecd2,#e8d6ae);color:#3a2612;border:1px solid #9a7a40;border-radius:7px;padding:3px 9px;font-size:12.5px;font-weight:700;box-shadow:0 3px 10px rgba(0,0,0,.4)}
.tkmo-tip small{display:block;font-weight:600;font-size:10.5px;opacity:.75}
.tkmo-fleet{display:flex;align-items:center;gap:3px}
.tkmo-fleet svg{flex:none;filter:drop-shadow(0 1px 1px rgba(0,0,0,.45))}
.tkmo-fleet .n{font-size:10px;font-weight:800;color:#fff7e4;text-shadow:0 1px 2px rgba(0,0,0,.8),0 0 3px rgba(0,0,0,.6);font-variant-numeric:tabular-nums;margin-left:-1px}
.tkmo-fleet .tkmo-bar{width:24px;height:5px}
.tkmo-fleet .tkmo-bar::before{content:"";position:absolute;inset:0;background:repeating-linear-gradient(90deg,transparent 0 5px,rgba(20,14,8,.35) 5px 6px);z-index:1}
.tkmo-sup{position:relative;pointer-events:auto;cursor:help;width:12px;height:12px;border-radius:3px;display:grid;place-items:center;box-shadow:0 0 0 1px rgba(30,20,10,.7),0 1px 2px rgba(0,0,0,.5)}
.tkmo-sup svg{width:9px;height:9px;filter:none}
.tkmo-sup.green{background:linear-gradient(#cfe9a8,#6f9a3a)}
.tkmo-sup.yellow{background:linear-gradient(#ffe7a0,#c99420)}
.tkmo-sup.red{background:linear-gradient(#ff8f74,#b4231a);animation:tkmo-throb 1.2s ease-in-out infinite}
.tkmo-sup .tt{display:none;position:absolute;bottom:16px;left:50%;transform:translateX(-50%);background:linear-gradient(#f7ecd2,#e8d6ae);color:#3a2612;border:1px solid #9a7a40;border-radius:6px;
 padding:3px 8px;font-size:11px;line-height:14px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.4);font-weight:600}
.tkmo-sup:hover{animation:none}.tkmo-sup:hover .tt{display:block}
.tkmo-ftip{position:absolute;left:0;top:0;pointer-events:none;opacity:0;transition:opacity .16s ease;min-width:150px;max-width:260px;
 background:linear-gradient(#f9efd8,#e6d2a6);color:#3a2612;border:1px solid #9a7a40;border-radius:8px;padding:5px 10px 6px;font-size:11.5px;line-height:15px;font-weight:600;
 box-shadow:0 4px 14px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.6)}
.tkmo-ftip b{display:block;font-size:13px;line-height:17px;font-weight:800;letter-spacing:.01em}
.tkmo-ftip .r{display:flex;justify-content:space-between;gap:12px;opacity:.88}
.tkmo-ftip .r i{font-style:normal;font-variant-numeric:tabular-nums;font-weight:700}
.tkmo-ftip .red{color:#a3241a}.tkmo-ftip .yellow{color:#8a5f08}.tkmo-ftip .green{color:#2f6f25}
.tkmo-note{position:absolute;left:0;top:0;pointer-events:none;opacity:0;transition:opacity .14s ease;display:flex;align-items:center;gap:6px;max-width:270px;line-height:14px;
 background:linear-gradient(#b8432f,#7c1f16);color:#fff1e2;border:1px solid #3e0d08;border-radius:8px;padding:3px 9px 3px 5px;font-size:11.5px;font-weight:700;
 box-shadow:0 3px 10px rgba(0,0,0,.45)}
.tkmo-note.on{animation:tkmo-shake .38s ease both}
.tkmo-note svg{width:16px;height:16px;flex:none}
@keyframes tkmo-shake{0%{translate:0 0}25%{translate:-3px 0}50%{translate:3px 0}75%{translate:-2px 0}100%{translate:0 0}}
`;

/** sim/war/units.ts ATTRITION_TIER_TEXT. */
const TIER_TEXT: Record<AttrTier, string> = {
  green: "Abastecida: feridos se recuperam",
  yellow: "Estável: feridos não se recuperam",
  red: "Desgaste: perde homens aos poucos",
};

const REASON_PATH: Record<AttrIcon, string> = {
  // granary sack (the city cannot feed so many)
  supply: "M4 4h8l-1 2 2 7H3l2-7z M6 2h4v2H6z",
  // road running off into the distance
  far: "M7 2h2l3 12H4z M7.6 5h.8v2h-.8z M7.4 9h1.2v2.4H7.4z",
  // closed gate
  border: "M2 14V5l6-3 6 3v9h-3V8H5v6z M7 8h2v6H7z",
  // cut purse
  budget: "M5 3h6l-1 2c3 1 4 4 4 6 0 2-2 3-6 3s-6-1-6-3c0-2 1-5 4-6z M3 6 13 12",
  // empty bowl
  hunger: "M2 7h12c0 4-3 6-6 6S2 11 2 7z M5 3c0 1 1 1 1 2M9 3c0 1 1 1 1 2",
  // snowflake
  winter: "M7.3 1h1.4v14H7.3z M1 7.3h14v1.4H1z M3 2l11 11-1 1L2 3z M13 2l1 1L3 14l-1-1z",
  other: "M7 2h2v8H7z M7 12h2v2H7z",
};

function Glyph({ d, fill = "#fff" }: { d: string; fill?: string }): ReactElement {
  return (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d={d} fill={fill} stroke={fill} strokeWidth={0.4} strokeLinejoin="round" />
    </svg>
  );
}

/** Revolt % → chip colour (deep green calm … ochre risk … crimson imminent), as the Revolta map. */
function revoltChip(pct: number): string {
  const t = Math.max(0, Math.min(1, pct / 100));
  const stops: [number, number, number, number][] = [
    [0, 38, 112, 52],
    [0.4, 112, 150, 58],
    [0.55, 196, 150, 30],
    [0.75, 206, 78, 32],
    [1, 132, 16, 12],
  ];
  let i = 0;
  while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
  const a = stops[i];
  const b = stops[i + 1];
  const k = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0])));
  const c = (j: 1 | 2 | 3) => Math.round(a[j] + (b[j] - a[j]) * k);
  return `linear-gradient(rgb(${c(1) + 22},${c(2) + 22},${c(3) + 14}),rgb(${c(1)},${c(2)},${c(3)}))`;
}

const REVOLT_TITLE: Record<PlateRevolt["tier"], string> = { calm: "Tranquila", warn: "Risco de levante", crit: "Levante iminente", risen: "Cidade levantada" };

/** The plate's revolt medallion: a torch (risk / imminent) or the rebel banner (risen), with its tooltip. */
function RevoltMark({ r }: { r: PlateRevolt }): ReactElement {
  const lines = r.text.split(" | ");
  return (
    <span className={`tkmo-rv ${r.tier}`}>
      {r.tier === "risen" ? (
        <Glyph d="M4 2h1.6v12H4z M5.6 2.6 13 4.4 10.6 6.8 13 9.4 5.6 9.4z" fill="#ffb36a" />
      ) : (
        <Glyph d="M6.6 8h2.8l-.6 6.4H7.2z M8 7.4C5.4 6.4 5.8 3.8 7.6 1.6c0 1.6 1.2 1.8 1.6.6 1.8 1.6 1.6 4.2-1.2 5.2z" fill={r.tier === "warn" ? "#4a2a04" : "#fff4dc"} />
      )}
      <span className="tt">
        <b className={r.tier}>
          {REVOLT_TITLE[r.tier]}
          {r.pct > 0 ? ` · ${r.pct}% de revolta` : ""}
        </b>
        {lines.map((l, i) => (
          <span key={i} style={{ display: "block" }}>
            {l}
          </span>
        ))}
        <small>Abra a cidade para ver todos os motivos</small>
      </span>
    </span>
  );
}

/** GDD §6h: the build in work above a town plate — glyph in a gold progress ring, "+N" when more wait. */
function QueueMark({ q }: { q: NonNullable<CityPlate["queue"]> }): ReactElement {
  const deg = Math.round(Math.max(0.03, q.p) * 360);
  const lines = q.text.split(" | ");
  return (
    <span className={`tkmo-q${q.ship ? " ship" : ""}`} style={{ ["--q" as string]: `${deg}deg` }}>
      <span className="ring" />
      <svg viewBox="-12 -12 24 24" aria-hidden>
        <path d={q.glyph} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {q.more > 0 && <b className="more">+{q.more}</b>}
      <span className="tt">
        <b>{q.ship ? "Estaleiro" : "Em produção"}</b>
        {lines.map((l, i) => (
          <span key={i} style={{ display: "block" }}>
            {l}
          </span>
        ))}
        <small>Abra a cidade para mudar a fila</small>
      </span>
    </span>
  );
}

const CityView = memo(function CityView({ it }: { it: CityPlate }): ReactElement {
  const fs = it.size === 2 ? 16 : it.size === 1 ? 14 : 12;
  return (
    <div className={`tkmo-city tkmo-in s${it.size} ${it.rel}`}>
      {it.flag && <Flag spec={it.flag} size={fs} />}
      {it.capital && <span className="cr">♛</span>}
      <span>{it.name}</span>
      <span className="p">{it.pop}</span>
      {it.revolt && it.revolt.tier !== "calm" && <RevoltMark r={it.revolt} />}
      {it.revolt?.chip && (
        <span className="tkmo-pct" style={{ background: revoltChip(it.revolt.pct) }} title={it.revolt.tier === "calm" ? `${it.revolt.pct}% de revolta: ${it.revolt.text}` : undefined}>
          {it.revolt.pct}%
        </span>
      )}
      {it.queue && <QueueMark q={it.queue} />}
      {it.siege && (
        <div className="tkmo-hint tkmo-siege">
          <div className="tkmo-bar red">
            <i style={{ width: `${Math.round(Math.max(0.04, Math.min(1, it.siege.p)) * 100)}%` }} />
          </div>
          <div className="tt">{it.siege.text}</div>
        </div>
      )}
    </div>
  );
});

const ArmyView = memo(function ArmyView({ it }: { it: ArmyBadge }): ReactElement {
  return (
    <div className={`tkmo-army tkmo-in${it.rel ? ` r-${it.rel}` : ""}`}>
      {it.flag && <Flag spec={it.flag} size={14} />}
      <div className="tkmo-hint">
        <div className={`tkmo-bar ${it.tier}`}>
          <i style={{ width: `${Math.round(Math.max(0.08, Math.min(1, it.fill)) * 100)}%` }} />
        </div>
        <div className="tt">{TIER_TEXT[it.tier]}</div>
      </div>
      {it.reasons.length > 0 && (
        <div className="tkmo-why">
          <Glyph d={REASON_PATH[it.reasons[0].icon]} />
          <div className="tt">
            {it.reasons.map((r, i) => (
              <div key={i}>{r.text}</div>
            ))}
          </div>
        </div>
      )}
      {it.colony && (
        <div className={`tkmo-col ${it.colony}`} title={it.colony === "sea" ? "Terá acesso ao mar" : "Sem acesso ao mar"}>
          {it.colony === "sea" ? (
            <Glyph d="M1 9c2-2 3-2 5 0s3 2 5 0 3-2 4-1v2c-1-1-2-1-4 1s-3 2-5 0-3-2-5 0z M1 5c2-2 3-2 5 0s3 2 5 0 3-2 4-1v2c-1-1-2-1-4 1s-3 2-5 0-3-2-5 0z" />
          ) : (
            <Glyph d="M1 13 6 5l3 4 2-2 4 6z" />
          )}
        </div>
      )}
    </div>
  );
});

const SUP_PATH = "M4 3h8v2l1 1v7l-1 1H4l-1-1V6l1-1z M5 6.5h6v1H5z M5 9.5h6v1H5z";

const FleetView = memo(function FleetView({ it }: { it: FleetBadge }): ReactElement {
  return (
    <div className={`tkmo-fleet tkmo-in${it.rel ? ` r-${it.rel}` : ""}`}>
      {it.flag && <Flag spec={it.flag} size={14} />}
      {it.ships > 1 && <span className="n">{it.ships}</span>}
      <div className="tkmo-hint">
        <div className={`tkmo-bar ${it.tier}`}>
          <i style={{ width: `${Math.round(Math.max(0.08, Math.min(1, it.fill)) * 100)}%` }} />
        </div>
        <div className="tt">{FLEET_TIER_TEXT[it.tier]}</div>
      </div>
      {it.supply && (
        <div className={`tkmo-sup ${it.supply}`}>
          <Glyph d={SUP_PATH} fill={it.supply === "red" ? "#fff" : "#3a2612"} />
          <div className="tt">{it.supplyText}</div>
        </div>
      )}
    </div>
  );
});

/** Fleet attrition tiers (GDD §6c Marinha: hull repairs only in green, red sinks ships). */
const FLEET_TIER_TEXT: Record<AttrTier, string> = {
  green: "Em bom estado: o casco é reparado",
  yellow: "Estável: o casco não é reparado",
  red: "Desgaste: navios podem afundar",
};

function Items({ slots, reg }: { slots: Slot[]; reg: (key: string, el: HTMLElement | null) => void }): ReactElement {
  return (
    <>
      {slots.map((s) => (
        <Holder key={s.item.key} k={s.item.key} reg={reg} item={s.item} sig={s.sig} />
      ))}
    </>
  );
}

const Holder = memo(
  function Holder({ k, reg, item }: { k: string; reg: (key: string, el: HTMLElement | null) => void; item: OverlayItem; sig: string }): ReactElement {
    const ref = useCallback((el: HTMLDivElement | null) => reg(k, el), [k, reg]);
    return (
      <div className="tkmo-it" ref={ref}>
        <div className="tkmo-anc">{item.kind === "city" ? <CityView it={item} /> : item.kind === "fleet" ? <FleetView it={item} /> : <ArmyView it={item} />}</div>
      </div>
    );
  },
  (a, b) => a.k === b.k && a.sig === b.sig,
);

function sigOf(it: OverlayItem): string {
  if (it.kind === "city") return `${it.name}|${it.pop}|${it.rel}|${it.capital ? 1 : 0}|${it.size}|${flagSig(it.flag)}|${it.siege ? `${Math.round(it.siege.p * 50)}${it.siege.text}` : ""}|${it.revolt ? `${it.revolt.tier}${it.revolt.pct}${it.revolt.chip ? 1 : 0}${it.revolt.text}` : ""}|${it.queue ? `${it.queue.glyph.length}${Math.round(it.queue.p * 60)}${it.queue.more}${it.queue.text}` : ""}`;
  if (it.kind === "fleet") return `f|${it.tier}|${Math.round(it.fill * 20)}|${it.supply}|${it.supplyText}|${it.ships}|${it.rel}|${flagSig(it.flag)}`;
  return `${it.tier}|${Math.round(it.fill * 20)}|${it.colony}|${it.rel}|${it.reasons.map((r) => r.icon + r.text).join(",")}|${flagSig(it.flag)}`;
}

const FLAG_SIG = new WeakMap<FlagSpec, string>();
function flagSig(f: FlagSpec | null): string {
  if (!f) return "-";
  let s = FLAG_SIG.get(f);
  if (!s) {
    s = JSON.stringify(f);
    FLAG_SIG.set(f, s);
  }
  return s;
}

export class MapOverlay {
  readonly el: HTMLDivElement;
  private root: Root;
  private slots = new Map<string, Slot>();
  private nodes = new Map<string, HTMLElement>();
  private dirty = false;
  private lastRender = -1e9;
  private tip: HTMLDivElement;
  private tipKey = "";
  private tipA = 0;
  private tipWant = 0;
  private ftip: HTMLDivElement;
  private ftipKey = "";
  private ftipOn = false;
  private note: HTMLDivElement;
  private noteText = "";
  /** Pointer in canvas CSS px (NaN when outside), and a counter bumped on every move. */
  readonly mouse = { x: NaN, y: NaN, v: 0 };
  private onMove = (e: PointerEvent) => {
    const r = this.canvas.getBoundingClientRect();
    this.mouse.x = e.clientX - r.left;
    this.mouse.y = e.clientY - r.top;
    this.mouse.v++;
  };
  private onLeave = () => {
    this.mouse.x = NaN;
    this.mouse.y = NaN;
    this.mouse.v++;
  };
  private reg = (key: string, el: HTMLElement | null) => {
    if (el) {
      this.nodes.set(key, el);
      const s = this.slots.get(key);
      if (s) s.el = el;
    } else this.nodes.delete(key);
  };
  users = 0;
  private ro: ResizeObserver | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    if (!document.getElementById("tkmo-css")) {
      const st = document.createElement("style");
      st.id = "tkmo-css";
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    this.el = document.createElement("div");
    this.el.className = "tkmo-root";
    this.el.setAttribute("aria-hidden", "true");
    canvas.insertAdjacentElement("afterend", this.el);
    this.place();
    this.tip = document.createElement("div");
    this.tip.className = "tkmo-tip";
    this.el.appendChild(this.tip);
    this.ftip = document.createElement("div");
    this.ftip.className = "tkmo-ftip";
    this.el.appendChild(this.ftip);
    this.note = document.createElement("div");
    this.note.className = "tkmo-note";
    this.el.appendChild(this.note);
    const host = document.createElement("div");
    this.el.appendChild(host);
    this.root = createRoot(host);
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.place());
      this.ro.observe(canvas);
    }
    canvas.addEventListener("pointermove", this.onMove, { passive: true });
    canvas.addEventListener("pointerleave", this.onLeave, { passive: true });
  }

  /** Match the canvas box inside its parent (it may be inset). */
  private place(): void {
    const c = this.canvas;
    const s = this.el.style;
    s.left = `${c.offsetLeft}px`;
    s.top = `${c.offsetTop}px`;
    s.width = `${c.clientWidth}px`;
    s.height = `${c.clientHeight}px`;
    this.w = c.clientWidth;
    this.h = c.clientHeight;
  }

  /** Canvas CSS size (cached on resize: no layout reads per frame). */
  private w = 0;
  private h = 0;

  resize(): void {
    this.place();
  }

  /** Mark every item unused; call put() for those drawn this frame, then end(). */
  begin(prefix: string): void {
    for (const [k, s] of this.slots) if (k.startsWith(prefix)) s.used = false;
  }

  /** Show `it` at canvas CSS px (x, y) with target opacity `want`, stacking order `z`. */
  put(it: OverlayItem, x: number, y: number, want: number, z = 0): void {
    let s = this.slots.get(it.key);
    const sig = sigOf(it);
    if (!s) {
      s = { item: it, sig, el: this.nodes.get(it.key) ?? null, x, y, a: 0, want, used: true, z, wt: "", wo: "", wz: -1 };
      this.slots.set(it.key, s);
      this.dirty = true;
    } else if (s.sig !== sig) {
      s.item = it;
      s.sig = sig;
      this.dirty = true;
    }
    s.x = x;
    s.y = y;
    s.want = want;
    s.used = true;
    s.z = z;
  }

  /** Move everything (every frame), fade unused items out and drop them; re-render content ≤ 4×/s. */
  end(prefix: string, dt: number, realTime: number): void {
    const k = Math.min(1, dt / 0.18);
    for (const [key, s] of this.slots) {
      if (!key.startsWith(prefix)) continue;
      const want = s.used ? s.want : 0;
      s.a += (want - s.a) * k;
      if (!s.used && s.a < 0.02) {
        this.slots.delete(key);
        this.dirty = true;
        continue;
      }
      const el = s.el ?? this.nodes.get(key) ?? null;
      s.el = el;
      if (!el) continue;
      if (s.wt === "") s.wz = -1; // a fresh element: write everything
      const st = el.style;
      const t = `translate3d(${s.x.toFixed(1)}px,${s.y.toFixed(1)}px,0)`;
      if (t !== s.wt || st.transform === "") st.transform = s.wt = t;
      const o = s.a < 0.02 ? "0" : s.a > 0.995 ? "1" : s.a.toFixed(2);
      if (o !== s.wo || st.opacity === "") st.opacity = s.wo = o;
      if (s.z !== s.wz || st.zIndex === "") {
        st.zIndex = String(s.z);
        s.wz = s.z;
      }
    }
    if (this.dirty && realTime - this.lastRender > 0.25) {
      this.lastRender = realTime;
      this.dirty = false;
      const list = Array.from(this.slots.values());
      this.root.render(<Items slots={list} reg={this.reg} />);
    }
  }

  /** The hover tooltip (deposits): `key` "" hides it. */
  setTip(key: string, title: string, sub: string, x: number, y: number): void {
    if (key) {
      if (key !== this.tipKey) {
        this.tip.innerHTML = "";
        this.tip.append(title);
        if (sub) {
          const sm = document.createElement("small");
          sm.textContent = sub;
          this.tip.appendChild(sm);
        }
      }
      this.tip.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-100%)`;
      this.tipWant = 1;
    } else this.tipWant = 0;
    this.tipKey = key;
    if ((this.tipWant > 0) !== this.tipA > 0) {
      this.tipA = this.tipWant;
      this.tip.style.opacity = String(this.tipWant);
    }
  }

  /**
   * render-navy: the fleet hover card (title + label/value rows; a row value may carry a tier class).
   * `key` "" hides it; content is rebuilt only when `key` changes (put the volatile numbers in the key).
   */
  setFleetTip(key: string, title: string, rows: readonly (readonly [string, string, string?])[], x: number, y: number): void {
    const el = this.ftip;
    if (key) {
      if (key !== this.ftipKey) {
        el.textContent = "";
        const b = document.createElement("b");
        b.textContent = title;
        el.appendChild(b);
        for (const [k, v, cls] of rows) {
          const r = document.createElement("div");
          r.className = "r";
          const sk = document.createElement("span");
          sk.textContent = k;
          const sv = document.createElement("i");
          sv.textContent = v;
          if (cls) sv.className = cls;
          r.append(sk, sv);
          el.appendChild(r);
        }
      }
      el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-100%)`;
      if (!this.ftipOn) {
        this.ftipOn = true;
        el.style.opacity = "1";
      }
    } else if (this.ftipOn) {
      this.ftipOn = false;
      el.style.opacity = "0";
    }
    this.ftipKey = key;
  }

  /** render-navy: a red warning that follows the cursor ("Mar fechado…"); `text` "" hides it. */
  setCursorNote(text: string, x: number, y: number): void {
    const el = this.note;
    if (text) {
      if (text !== this.noteText) {
        el.textContent = "";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 16 16");
        const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
        // a closed chain across waves
        p.setAttribute("d", "M1 12c2-1.6 3-1.6 5 0s3 1.6 5 0 3-1.6 4-.8v1.6c-1-.8-2-.8-4 .8s-3 1.6-5 0-3-1.6-5 0z M3 3h10v2H3z M3 7h10v2H3z M3 3h2v6H3z M11 3h2v6h-2z");
        p.setAttribute("fill", "#ffd2c4");
        svg.appendChild(p);
        el.append(svg, text);
        el.classList.remove("on");
        void el.offsetWidth; // restart the shake
        el.classList.add("on");
      }
      const nx = this.w > 0 ? Math.min(x + 16, this.w - 280) : x + 16;
      const ny = this.h > 0 ? Math.min(y + 14, this.h - 40) : y + 14;
      el.style.transform = `translate3d(${nx.toFixed(1)}px,${ny.toFixed(1)}px,0)`;
      el.style.opacity = "1";
    } else if (this.noteText) el.style.opacity = "0";
    this.noteText = text;
  }

  dispose(): void {
    this.ro?.disconnect();
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerleave", this.onLeave);
    const root = this.root;
    // unmount outside a render pass
    setTimeout(() => root.unmount(), 0);
    this.el.remove();
  }
}

const OVERLAYS = new WeakMap<HTMLCanvasElement, MapOverlay>();

/** The overlay of this canvas (created on first use); pair every call with releaseMapOverlay. */
export function getMapOverlay(canvas: HTMLCanvasElement): MapOverlay | null {
  if (typeof document === "undefined") return null;
  let o = OVERLAYS.get(canvas);
  if (!o) {
    o = new MapOverlay(canvas);
    OVERLAYS.set(canvas, o);
  }
  o.users++;
  return o;
}

export function releaseMapOverlay(canvas: HTMLCanvasElement): void {
  const o = OVERLAYS.get(canvas);
  if (!o) return;
  if (--o.users <= 0) {
    o.dispose();
    OVERLAYS.delete(canvas);
  }
}

/** "850", "12,4 mil", "1,2 mi". */
export function fmtPop(n: number): string {
  if (!(n > 0)) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) {
    const k = n / 1000;
    return `${k < 100 ? k.toFixed(1).replace(".", ",").replace(",0", "") : Math.round(k)} mil`;
  }
  return `${(n / 1e6).toFixed(1).replace(".", ",").replace(",0", "")} mi`;
}
