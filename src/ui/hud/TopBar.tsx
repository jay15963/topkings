"use client";

/**
 * Top of the screen: the illuminated date plate ("3987 a.S. · Primavera · Era do Lume", plus day
 * and lua at speeds 1–2; season taken at the camera-centre latitude) and the menu button that
 * opens the parchment panel (sound, Leis do Tempo, game options, credits).
 * The plate is written through refs on the bus 'time' event: no React state per tick.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { AudioEngine } from "@/game/audio/AudioEngine";
import type { PauseReason, TimeState } from "@/game/core/types";
import type { TimeController } from "@/game/time/TimeController";
import { datePlate, SEASONS, type Season } from "@/game/time/calendar";
import { SeasonGlyph, svgId } from "./glyphs";
import { hud, prefersReducedMotion, useLeftHanded, type MenuTab } from "./hudStore";
import MenuPanel from "./MenuPanel";
import { attachSimHud, useSimEvents, useSimState, useSimWorld } from "./simHud";
import { attachCrown, useCrownData } from "./crown/crownStore";
import RealmLine from "./crown/RealmLine";
import Flag from "./flags/Flag";
import ShellBar, { RankBadge } from "./shell/ShellBar";
import styles from "./TopBar.module.css";

export interface TopBarProps {
  bus: Bus;
  time: TimeController;
  audio: AudioEngine;
}

const SEASON_WASH: Record<Season, string> = {
  primavera: "#e4eed2",
  verao: "#fbeec4",
  outono: "#f5dcc2",
  inverno: "#27428c",
};

interface MenuState {
  open: boolean;
  closing: boolean;
  tab: MenuTab;
}

const PAUSE_TEXT: Partial<Record<PauseReason, string>> = {
  user: "Em pausa",
  auto: "Pausa automática",
  visibility: "Em pausa",
  orientation: "Em pausa",
};

export default function TopBar({ bus, time, audio }: TopBarProps) {
  const uid = svgId(useId());
  const left = useLeftHanded();
  const yearRef = useRef<HTMLSpanElement>(null);
  const seasonRef = useRef<HTMLSpanElement>(null);
  const eraRef = useRef<HTMLSpanElement>(null);
  const dayRef = useRef<HTMLSpanElement>(null);
  const capitalRef = useRef<HTMLSpanElement>(null);
  const plateRef = useRef<HTMLDivElement>(null);

  const simHud = useMemo(() => attachSimHud(bus), [bus]);
  const eventsVersion = useSimEvents(simHud);
  useSimState(simHud);
  const chronicleOpen = simHud.chronicleOpen;
  // M2a (docs/M2-SPEC.md §9.2): with a ruling dynasty the plate becomes the realm line, top-left.
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useCrownData(crown);
  useSimWorld(simHud);
  const dynasty = crown.data.dynasty;
  const realmMode = !!dynasty && dynasty.status === "ruling" && !!crown.data.realm;
  const realmPolity = realmMode ? simHud.polity(dynasty.polityId) : undefined;
  const [paused, setPaused] = useState(() => time.state.paused);
  const [reason, setReason] = useState<PauseReason | null>(() => time.pauseReason);
  const [menu, setMenuState] = useState<MenuState>({ open: false, closing: false, tab: "som" });
  const menuRef = useRef(menu);
  // Keep the ref in step synchronously so rapid open/close calls never read a stale state.
  const setMenu = useCallback((next: MenuState | ((m: MenuState) => MenuState)) => {
    const value = typeof next === "function" ? next(menuRef.current) : next;
    menuRef.current = value;
    setMenuState(value);
  }, []);
  const resumeOnCloseRef = useRef(false);
  const closeTimerRef = useRef(0);

  // ------------------------------------------------------------- the date plate (refs only)
  useEffect(() => {
    const reduced = prefersReducedMotion();
    let lat = 30;
    let last = { year: "", season: "", era: "", day: "" as string | null };
    let lastKey = "";
    const write = (t: TimeState = time.state) => {
      // Only recompute when something the plate shows can have changed.
      const key = `${Math.floor(t.day)}|${t.speed}|${lat < 0 ? "s" : "n"}`;
      if (key === lastKey) return;
      lastKey = key;
      const p = datePlate(t, lat);
      if (p.year !== last.year && yearRef.current) {
        yearRef.current.textContent = p.year;
        if (last.year && !reduced && typeof yearRef.current.animate === "function") {
          yearRef.current.animate(
            [
              { opacity: 0.35, filter: "blur(1.2px)", transform: "translateY(-2px)" },
              { opacity: 1, filter: "blur(0)", transform: "none" },
            ],
            { duration: 420, easing: "ease-out" },
          );
        }
      }
      if (p.seasonLabel !== last.season) {
        if (seasonRef.current) seasonRef.current.textContent = p.seasonLabel;
        if (capitalRef.current) capitalRef.current.dataset.season = p.season;
        if (plateRef.current) plateRef.current.dataset.season = p.season;
      }
      if (p.era !== last.era && eraRef.current) eraRef.current.textContent = p.era;
      if (p.dayMoon !== last.day && dayRef.current) {
        if (p.dayMoon) dayRef.current.textContent = p.dayMoon;
        plateRef.current?.toggleAttribute("data-day", !!p.dayMoon);
      }
      last = { year: p.year, season: p.seasonLabel, era: p.era, day: p.dayMoon };
    };
    write();
    const offs = [
      bus.on("time", (t) => write(t)),
      bus.on("camera", (c) => {
        lat = c.lat;
      }),
      bus.on("pauseChange", ({ paused: p, reason: r }) => {
        setPaused(p);
        setReason(p ? r : null);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, time]);

  // ------------------------------------------------------------- menu
  const openMenu = useCallback(
    (tab?: MenuTab) => {
      const cur = menuRef.current;
      if (cur.open && !cur.closing) {
        if (tab) setMenu({ ...cur, tab });
        return;
      }
      window.clearTimeout(closeTimerRef.current);
      if (!cur.open) {
        resumeOnCloseRef.current = !time.state.paused;
        if (resumeOnCloseRef.current) time.pause("menu");
      }
      bus.emit("sfx", { name: "open" });
      hud.setMenuOpen(true);
      setMenu({ open: true, closing: false, tab: tab ?? cur.tab });
    },
    [bus, time, setMenu],
  );

  const closeMenu = useCallback(() => {
    const cur = menuRef.current;
    if (!cur.open || cur.closing) return;
    bus.emit("sfx", { name: "close" });
    hud.setMenuOpen(false);
    setMenu({ ...cur, closing: true });
    if (resumeOnCloseRef.current && time.pauseReason === "menu") time.resume("menu");
    resumeOnCloseRef.current = false;
    closeTimerRef.current = window.setTimeout(() => setMenu((m) => ({ ...m, open: false, closing: false })), prefersReducedMotion() ? 0 : 380);
  }, [bus, time, setMenu]);

  useEffect(
    () =>
      hud.onSignal((s) => {
        if (s.type === "openMenu") openMenu(s.tab);
        else if (s.type === "closeMenu") closeMenu();
      }),
    [openMenu, closeMenu],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && menuRef.current.open) {
        e.preventDefault();
        closeMenu();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(closeTimerRef.current);
    };
  }, [closeMenu]);

  // Never leave the shared store thinking a menu is open after the HUD goes away.
  useEffect(() => () => hud.setMenuOpen(false), []);

  // M5: notices sit as balloons to the right of the realm card; publish its width for them.
  useEffect(() => {
    const el = plateRef.current;
    const root = document.documentElement;
    if (!el || !realmMode) {
      root.style.removeProperty("--realm-card-w");
      return;
    }
    const ro = new ResizeObserver(() => root.style.setProperty("--realm-card-w", `${Math.ceil(el.getBoundingClientRect().width)}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--realm-card-w");
    };
  }, [realmMode]);

  // After the Silêncio the world has ended, not paused: the ribbon rolls up for good.
  const pauseText = paused && reason && !simHud.ended ? PAUSE_TEXT[reason] : undefined;

  return (
    <div className={styles.root} style={{ pointerEvents: "none" }} data-left={left || undefined}>
      <div className={styles.plateWrap} data-realm={realmMode || undefined}>
        <div ref={plateRef} className={styles.plate} data-paused={paused || undefined}>
          {realmMode && (
            <button
              type="button"
              className={styles.realmTap}
              aria-label={`Abrir a ficha do reino: ${dynasty.houseName}`}
              onClick={() => bus.emit("civSelect", { polityId: dynasty.polityId })}
            />
          )}
          {realmMode && <RankBadge bus={bus} />}
          <span ref={capitalRef} className={styles.capital} aria-hidden>
            <svg viewBox="-16 -16 32 32" width="100%" height="100%">
              <defs>
                <radialGradient id={`${uid}-wash`} cx="0.4" cy="0.35" r="0.75">
                  <stop offset="0" stopColor="#fbf2dc" />
                  <stop offset="1" stopColor="#e4cf9f" />
                </radialGradient>
              </defs>
              <rect x={-15} y={-15} width={30} height={30} rx={2.5} fill={`url(#${uid}-wash)`} />
              {SEASONS.map((s) => (
                <g key={s} className={styles.seasonGlyph} data-glyph={s}>
                  <rect x={-15} y={-15} width={30} height={30} rx={2.5} fill={SEASON_WASH[s]} />
                  <g transform="scale(1.08)">
                    <SeasonGlyph season={s} />
                  </g>
                </g>
              ))}
              <rect x={-13.2} y={-13.2} width={26.4} height={26.4} rx={1.6} fill="none" stroke="#8a6421" strokeWidth={0.6} opacity={0.7} />
            </svg>
          </span>
          <span className={styles.text}>
            <span className={styles.line1}>
              {realmMode && (
                <>
                  {realmPolity && <Flag spec={realmPolity.flag} size={15} className={styles.houseFlag} />}
                  <span className={styles.house}>{dynasty.houseName}</span>
                  <span className={styles.sep} aria-hidden />
                </>
              )}
              <span ref={yearRef} className={styles.year} />
              <span className={styles.sep} aria-hidden />
              <span ref={seasonRef} className={styles.season} />
              <span className={`${styles.sep} ${styles.eraSep}`} aria-hidden />
              <span ref={eraRef} className={styles.era} />
            </span>
            <span className={styles.line2}>
              <span ref={dayRef} className={styles.day} />
            </span>
            {realmMode && <RealmLine realm={crown.data.realm!} bus={bus} />}
          </span>
        </div>
        {realmMode && <ShellBar bus={bus} />}
        <div className={styles.ribbon} data-show={!!pauseText || undefined} data-auto={reason === "auto" || undefined} aria-live="polite">
          <span className={styles.ribbonText}>{pauseText ?? ""}</span>
        </div>
      </div>

      <button
        type="button"
        className={styles.chronicleButton}
        aria-label="Abrir a Crônica (C)"
        aria-pressed={chronicleOpen}
        onClick={() => bus.emit("chronicleToggle", {})}
        onPointerEnter={(e) => e.pointerType === "mouse" && bus.emit("sfx", { name: "tick" })}
      >
        <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
          <path d="M0 -6.6 C-3 -8.6 -6.6 -8.8 -9.6 -7.6 L-9.6 7.4 C-6.6 6.2 -3 6.4 0 8.4 C3 6.4 6.6 6.2 9.6 7.4 L9.6 -7.6 C6.6 -8.8 3 -8.6 0 -6.6 Z" fill="#f6d98a" opacity={0.18} />
          <path d="M0 -6.6 C-3 -8.6 -6.6 -8.8 -9.6 -7.6 L-9.6 7.4 C-6.6 6.2 -3 6.4 0 8.4 C3 6.4 6.6 6.2 9.6 7.4 L9.6 -7.6 C6.6 -8.8 3 -8.6 0 -6.6 Z M0 -6.6 L0 8.4" fill="none" stroke="#f6d98a" strokeWidth={1.5} strokeLinejoin="round" />
          <path className={styles.chronicleLines} d="M-7.4 -3.6 L-2.4 -2.8 M-7.4 -0.6 L-2.4 0.2 M-7.4 2.4 L-3.6 3 M2.4 -2.8 L7.4 -3.6 M2.4 0.2 L7.4 -0.6" stroke="#f6d98a" strokeWidth={1} strokeLinecap="round" />
        </svg>
        {eventsVersion > 0 && <span key={eventsVersion} className={styles.chronicleDot} aria-hidden />}
      </button>

      <button
        type="button"
        className={styles.menuButton}
        aria-label="Abrir ajustes"
        aria-expanded={menu.open && !menu.closing}
        onClick={() => (menu.open && !menu.closing ? closeMenu() : openMenu())}
        onPointerEnter={(e) => e.pointerType === "mouse" && bus.emit("sfx", { name: "tick" })}
      >
        <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
          {[-5, 0, 5].map((y, i) => (
            <g key={y} className={styles.menuLine} style={{ animationDelay: `${i * 0.12}s` }}>
              <line x1={-7} y1={y} x2={7} y2={y} />
              <path d={`M-9.6 ${y} L-8.2 ${y - 1.4} L-6.8 ${y} L-8.2 ${y + 1.4} Z M9.6 ${y} L8.2 ${y - 1.4} L6.8 ${y} L8.2 ${y + 1.4} Z`} />
            </g>
          ))}
        </svg>
      </button>

      {menu.open && (
        <MenuPanel
          bus={bus}
          time={time}
          audio={audio}
          tab={menu.tab}
          closing={menu.closing}
          onTab={(tab) => {
            bus.emit("sfx", { name: "tick" });
            setMenu((m) => ({ ...m, tab }));
          }}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
