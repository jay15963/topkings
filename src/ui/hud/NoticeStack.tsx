"use client";

/**
 * Avisos (GDD §2): up to three parchment cards in the top-left corner (top-right when
 * mirrored) plus a "+N avisos" counter, and the "Próximo aviso" button in the bottom-left.
 *
 * Card: gold-leaf category glyph, procedural title, date (season at the place), a small wax
 * seal with an eclipse when it paused the game. It unrolls and its ink bleeds in.
 * Tap = fly the camera there · swipe left = dismiss (with fling physics) · long-press =
 * silence that category (toast with "Desfazer"). Cards expire after a while of running time.
 * Every notice also lives in the Crônica (TimeController.chronicle / useChronicle).
 *
 * Backlog policy (M1, speeds 4–5): distant news of the same kind rolls into one card ("3 bandos
 * nasceram neste ano") instead of queueing, and distant cards older than ~2 game-years are dropped
 * from the queue (or leave once read for a few seconds). Followed-lineage, nearby births, importance-3
 * events and anything that paused the game always keep their own card.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Bus } from "@/game/core/bus";
import type { Notice, NoticeCategory } from "@/game/core/types";
import type { TimeController } from "@/game/time/TimeController";
import { formatNoticeDate } from "@/game/time/calendar";
import { svgId } from "./glyphs";
import { EventGlyph } from "./eventGlyphs";
import { haptic, hud, prefersReducedMotion, useLeftHanded } from "./hudStore";
import { attachSimHud } from "./simHud";
import { attachCrown, useCrownView } from "./crown/crownStore";
import { attachShell } from "./shell/shellStore";
import { CATEGORY_LABEL, CATEGORY_SHORT } from "./labels";
import { flyWidthFor } from "./fly";
import { isArrivalKind } from "@/game/demo/simEvents";
import { battlePlace, emPlace } from "@/game/sim/war/names";
import type { ChronicleEvent } from "@/game/sim/types";
import styles from "./NoticeStack.module.css";

export interface NoticeStackProps {
  bus: Bus;
  time: TimeController;
}

type Leaving = null | "swipe" | "next" | "expire" | "silence" | "pop";

/** A rolling card: several distant events of one kind folded together. */
interface Roll {
  count: number;
  /** Game day of the first folded event. */
  firstDay: number;
  /** War folds: the battlefields seen so far ("Margens de Modonvon"). */
  sites?: string[];
}

interface Item {
  n: Notice;
  leaving: Leaving;
  roll?: Roll;
  /** M2a: the battle a "battleStarted" alert card is about (retired when that battle ends). */
  battleId?: number;
  /** M2a war fold key ("battle:12-40"): every battle of one war folds into this card. */
  warKey?: string;
}

/** M2a war alerts (WarAlert.kind): one live card per kind — a newer alert replaces the older card. */
const WAR_ALERT_KINDS = new Set(["battleStarted", "armyArrived", "siegeStarted", "besieged", "starving", "colonistsArrived"]);
/** Cards that go stale once the player's wars are over (everything of the war but the peace itself). */
const WAR_STORY_KINDS = new Set([...WAR_ALERT_KINDS, "warDeclared", "battle", "siegeBegan", "siegeFell", "siegeLifted"]);

interface Toast {
  id: number;
  text: string;
  undo?: () => void;
}

const MAX_VISIBLE = 3;
const MAX_KEPT = 60;
/** Phone landscape (≤ 430 px tall): two cards, so the stack never runs under the map-mode toggle. */
const MAX_VISIBLE_SHORT = 2;
const SHORT_QUERY = "(max-height: 430px)";

function useShortScreen(): boolean {
  const [short, setShort] = useState(() => typeof window !== "undefined" && window.matchMedia(SHORT_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(SHORT_QUERY);
    const on = () => setShort(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return short;
}
/** Icon row pitch (40 px medallion + 6 px gap) and the room kept for the "+N avisos" tag. */
const ICON_PITCH = 46;
const ICON_MORE_W = 84;
/** Hidden cards kept behind the visible ones ("+N avisos" never grows past this). */
const MAX_QUEUED = 5;
const LIFE_PAUSED_S = 60;
const LIFE_NOTIFY_S = 24;
const LONG_PRESS_MS = 600;
/** Speeds at which distant news rolls together and stale distant cards are dropped. */
const ROLL_MIN_SPEED = 4;
/** Fold distant events into the same card while it is younger than this many game days. */
const ROLL_WINDOW_DAYS = 3 * 365;
/** Distant cards older than this (game days) are stale: dropped from the queue, or leave once read. */
const STALE_DAYS = 2 * 365;
/** A visible stale card still gets this much running time on screen before it leaves. */
const MIN_READ_S = 5;

/** "3 bandos nasceram" — plural phrase per event kind for rolling cards (pt-BR). */
const ROLL_PHRASE: Record<string, (n: number) => string> = {
  exodus: (n) => `${n} bandos nasceram`,
  tribalUnion: (n) => `${n} tribos nasceram de uniões`,
  secession: (n) => `${n} levantes`,
  independence: (n) => `${n} independências`,
  collapse: (n) => `${n} reinos ruíram`,
  colony: (n) => `${n} colônias foram fundadas`,
  numeBorn: (n) => `${n} Numes despertaram`,
  numeSplit: (n) => `${n} Numes se partiram`,
  nascenteCaptured: (n) => `${n} Nascentes mudaram de mãos`,
  nascenteDepleted: (n) => `${n} Nascentes se apagaram`,
  stageUp: (n) => `${n} povos se ergueram`,
  // GDD §4 "Povos que chegam": every arrival phase folds into one card.
  arrival: (n) => `${n} povos chegaram`,
};

/** Kinds that fold together in one rolling card (the three arrival phases are one story). */
function rollFamily(kind: string | undefined): string | undefined {
  return isArrivalKind(kind) ? "arrival" : kind;
}

/**
 * M2a: battles of one war fold into one card at any speed, the player's included ("3 batalhas nas
 * Margens de Modonvon", or "5 batalhas entre Lano e Lalisku" across several fields). Keyed by the
 * pair of sides (actors[0..1] of the Chronicle "battle" event), so a long war never piles
 * "+10 avisos". Null = not a war-fold kind.
 */
function warFoldKey(n: Notice, e: ChronicleEvent | undefined): string | null {
  if (n.kind !== "battle") return null;
  const a = e?.actors[0] ?? n.polityId ?? 0;
  const b = e?.actors[1] ?? 0;
  return `battle:${Math.min(a, b)}-${Math.max(a, b)}`;
}

function warFoldTitle(count: number, sites: readonly string[], e: ChronicleEvent | undefined): string {
  if (sites.length === 1 && sites[0]) return `${count} batalhas ${emPlace(sites[0])}`;
  const [a, b] = e?.actorNames ?? [];
  return a && b ? `${count} batalhas entre ${a} e ${b}` : `${count} batalhas nesta guerra`;
}

function rollTitle(kind: string | undefined, count: number, firstDay: number, lastDay: number): string {
  const fam = rollFamily(kind);
  const phrase = (fam && ROLL_PHRASE[fam]) || ((n: number) => `${n} notícias de longe`);
  const y0 = Math.floor(firstDay / 365);
  const y1 = Math.floor(lastDay / 365);
  const span = y1 <= y0 ? "neste ano" : `em ${y1 - y0 + 1} anos`;
  return `${phrase(count)} ${span}`;
}

export default function NoticeStack({ bus, time }: NoticeStackProps) {
  const left = useLeftHanded();
  const [items, setItems] = useState<Item[]>([]);
  const [paused, setPaused] = useState(() => time.state.paused);
  const [toast, setToast] = useState<Toast | null>(null);
  const [nudge, setNudge] = useState(0);
  const itemsRef = useRef(items);
  const toastTimer = useRef(0);
  const simStore = useMemo(() => attachSimHud(bus), [bus]);
  // Remaining running-time life of each visible card (s); declared before the notice handler uses it.
  const lifeRef = useRef(new Map<number, number>());
  // M2a layout (docs/M2-SPEC.md §9.12): under the realm line, and one card while a unit is selected.
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useCrownView(crown);
  const realmMode = crown.player !== 0;
  const unitSelected = crown.selected !== 0 || crown.camp !== 0;
  // A phone in landscape (≤ 430 px tall) has room for two cards above the map-mode toggle.
  const short = useShortScreen();
  // M5 icon row: as many medallions as fit between the realm card and the right column (GDD §6c).
  const stackRef = useRef<HTMLDivElement>(null);
  const [rowFit, setRowFit] = useState(0);
  useEffect(() => {
    const el = stackRef.current;
    if (!el || !realmMode) return;
    const measure = () => setRowFit(Math.max(1, Math.floor((el.clientWidth - ICON_MORE_W) / ICON_PITCH)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [realmMode]);
  const maxVisible = realmMode && rowFit > 0 ? rowFit : unitSelected ? 1 : short ? MAX_VISIBLE_SHORT : MAX_VISIBLE;
  const maxVisRef = useRef(maxVisible);
  useEffect(() => {
    maxVisRef.current = maxVisible;
  }, [maxVisible]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    // The alert behind the next notice (GameRoot emits warAlert, then reports it to the laws).
    let lastAlert: { kind: string; title: string; battleId: number } | null = null;
    const offs = [
      bus.on("warAlert", (a) => {
        lastAlert = { kind: a.kind, title: a.title, battleId: a.battleId };
      }),
      bus.on("notice", (n) => {
        const st = time.state;
        const alert = lastAlert && lastAlert.kind === n.kind && lastAlert.title === n.title ? lastAlert : null;
        lastAlert = null;
        const importance = n.eventId !== undefined ? (simStore.byId.get(n.eventId)?.importance ?? 0) : 0;
        // Arrivals come in waves: they fold together at any speed ("5 povos chegaram em 3 anos").
        const rollable = n.category === "distant" && !n.paused && importance < 3 && (st.speed >= ROLL_MIN_SPEED || isArrivalKind(n.kind));
        const warAlert = !!n.kind && WAR_ALERT_KINDS.has(n.kind);
        const ev = n.eventId !== undefined ? simStore.byId.get(n.eventId) : undefined;
        const warKey = warFoldKey(n, ev);
        setItems((list) => {
          if (warKey) {
            // One card per war: a new battle of the same pair folds in and the card comes back to the top.
            const j = list.findIndex((it) => !it.leaving && it.warKey === warKey);
            if (j >= 0) {
              const it = list[j];
              const site = battlePlace(n.title);
              const sites = it.roll?.sites ?? [battlePlace(it.n.title)];
              const roll: Roll = {
                count: (it.roll?.count ?? 1) + 1,
                firstDay: it.roll?.firstDay ?? it.n.day,
                sites: sites.includes(site) ? sites : [...sites, site],
              };
              const merged: Notice = {
                ...n,
                id: it.n.id,
                title: warFoldTitle(roll.count, roll.sites!, ev),
                body: `Mais recente: ${n.title}. ${n.body ?? ""}`.trim(),
                paused: it.n.paused || n.paused,
              };
              lifeRef.current.delete(it.n.id);
              const rest = list.filter((_, k) => k !== j);
              return [{ ...it, n: merged, roll }, ...rest];
            }
          }
          if (warAlert) {
            // Collapse: a live card of the same alert kind is replaced by the newer one (count kept).
            const j = list.findIndex((it) => !it.leaving && it.n.kind === n.kind);
            if (j >= 0) {
              const it = list[j];
              lifeRef.current.delete(it.n.id);
              const out = list.slice();
              out[j] = {
                ...it,
                n: { ...n, id: it.n.id, paused: it.n.paused || n.paused },
                roll: { count: (it.roll?.count ?? 1) + 1, firstDay: it.roll?.firstDay ?? it.n.day },
                battleId: alert?.battleId || it.battleId,
              };
              return out;
            }
          }
          if (rollable) {
            // Fold into the live distant card of the same kind, if it is still young.
            const j = list.findIndex(
              (it) =>
                !it.leaving &&
                it.n.category === "distant" &&
                !it.n.paused &&
                rollFamily(it.n.kind) === rollFamily(n.kind) &&
                n.day - (it.roll?.firstDay ?? it.n.day) <= ROLL_WINDOW_DAYS,
            );
            if (j >= 0) {
              const it = list[j];
              const roll: Roll = { count: (it.roll?.count ?? 1) + 1, firstDay: it.roll?.firstDay ?? it.n.day };
              const merged: Notice = {
                ...it.n,
                day: n.day,
                title: rollTitle(n.kind, roll.count, roll.firstDay, n.day),
                // "Êxodo: nasce o Bando de X" → "Mais recente: nasce o Bando de X".
                body: `Mais recente: ${n.title.includes(": ") ? n.title.slice(n.title.indexOf(": ") + 2) : n.title}`,
                lon: n.lon,
                lat: n.lat,
                polityId: n.polityId,
                eventId: n.eventId,
              };
              lifeRef.current.delete(it.n.id); // a fresh event: the card gets its full time again
              const out = list.slice();
              out[j] = { ...it, n: merged, roll };
              return out;
            }
          }
          // Newest first, except that a notice which paused the game stays above quieter ones
          // that arrived on the same day (it is the reason the world stopped).
          let i = 0;
          while (i < list.length && list[i].n.paused && !n.paused && list[i].n.day === n.day) i++;
          const next = [...list.slice(0, i), { n, leaving: null, battleId: alert?.battleId || undefined, warKey: warKey ?? undefined }, ...list.slice(i)];
          return next.slice(0, MAX_KEPT);
        });
      }),
      bus.on("pauseChange", ({ paused: p }) => setPaused(p)),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, time, simStore]);

  const dismiss = useCallback((id: number, how: Exclude<Leaving, null>) => {
    setItems((list) => list.map((it) => (it.n.id === id && !it.leaving ? { ...it, leaving: how } : it)));
  }, []);

  // M2a: retire war cards that went stale — a battle alert once its battle has ended, and the whole
  // war story (alerts, declarations, battle results) once the player is at peace with everyone.
  useEffect(() => {
    let atWar = false;
    const check = () => {
      const pid = crown.player;
      if (!pid) return;
      const wars = crown.data.wars.filter((w) => w.attackers.includes(pid) || w.defenders.includes(pid));
      const peaceNow = atWar && wars.length === 0;
      atWar = wars.length > 0;
      const stale = (it: Item) => {
        if (it.leaving) return false;
        if (it.battleId) {
          const b = crown.battle(it.battleId);
          if (!b || b.state === "ended") return true;
        }
        return peaceNow && !!it.n.kind && WAR_STORY_KINDS.has(it.n.kind);
      };
      if (!itemsRef.current.some(stale)) return;
      // On screen: fold away; still queued: dropped unseen.
      setItems((list) => {
        const out: Item[] = [];
        let shown = 0;
        for (const it of list) {
          if (it.leaving) {
            out.push(it);
            continue;
          }
          const onScreen = shown++ < maxVisRef.current;
          if (!stale(it)) out.push(it);
          else if (onScreen) out.push({ ...it, leaving: "expire" });
        }
        return out;
      });
    };
    const off = crown.subscribeData(check);
    return () => {
      off();
    };
  }, [crown]);

  const gone = useCallback(
    (id: number) => {
      setItems((list) => list.filter((it) => it.n.id !== id));
      bus.emit("noticeDismissed", { id });
    },
    [bus],
  );

  const flyTo = useCallback(
    (n: Notice) => {
      if (n.lon === undefined || n.lat === undefined) return false;
      bus.emit("flyTo", { lon: n.lon, lat: n.lat, widthKm: isArrivalKind(n.kind) ? 220 : flyWidthFor(n.kind) });
      return true;
    },
    [bus],
  );

  const showToast = useCallback((t: Omit<Toast, "id">) => {
    window.clearTimeout(toastTimer.current);
    setToast({ ...t, id: performance.now() });
    toastTimer.current = window.setTimeout(() => setToast(null), 5200);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const next = useCallback(() => {
    const top = itemsRef.current.find((it) => !it.leaving);
    if (!top) {
      setNudge((k) => k + 1);
      return;
    }
    if (!flyTo(top.n)) bus.emit("sfx", { name: "tick" });
    dismiss(top.n.id, "next");
  }, [bus, dismiss, flyTo]);

  useEffect(() => hud.onSignal((s) => s.type === "nextNotice" && next()), [next]);

  // Cards expire after a while of *running* time (paused time, incl. the menu, does not count).
  // At speeds 4–5, stale distant news (older than STALE_DAYS) is dropped from the queue unseen and
  // leaves the screen once it has been read for MIN_READ_S.
  useEffect(() => {
    const STEP = 0.5;
    const iv = window.setInterval(() => {
      const st = time.state;
      // Queue cap: past MAX_QUEUED hidden cards, the oldest quiet ones (that did not pause) leave
      // unseen — they stay in the Crônica. A long war never piles "+10 avisos".
      const live = itemsRef.current.filter((it) => !it.leaving);
      const vis = maxVisRef.current;
      if (live.length > vis + MAX_QUEUED) {
        const over = new Set<number>();
        // Distant news leaves first, then the player's own quiet cards; oldest first in each pass.
        for (const pass of [true, false])
          for (let k = live.length - 1; k >= vis && live.length - over.size > vis + MAX_QUEUED; k--) {
            const it = live[k];
            if (!it.n.paused && (it.n.category === "distant") === pass) over.add(it.n.id);
          }
        if (over.size) {
          setItems((list) => list.filter((it) => !over.has(it.n.id)));
          for (const id of over) {
            lifeRef.current.delete(id);
            bus.emit("noticeDismissed", { id });
          }
        }
      }
      if (st.paused) return;
      const fast = st.speed >= ROLL_MIN_SPEED;
      const isStale = (it: Item) => fast && it.n.category === "distant" && !it.n.paused && st.day - it.n.day > STALE_DAYS;
      let shownCount = 0;
      const drop: number[] = [];
      for (const it of itemsRef.current) {
        if (it.leaving) continue;
        if (shownCount++ >= maxVisRef.current) {
          if (isStale(it)) drop.push(it.n.id);
          continue;
        }
        const full = it.n.paused ? LIFE_PAUSED_S : LIFE_NOTIFY_S;
        const life = lifeRef.current.get(it.n.id) ?? full;
        if (life - STEP <= 0 || (isStale(it) && full - life >= MIN_READ_S)) {
          lifeRef.current.delete(it.n.id);
          dismiss(it.n.id, "expire");
        } else lifeRef.current.set(it.n.id, life - STEP);
      }
      if (drop.length) {
        const dropped = new Set(drop);
        setItems((list) => list.filter((it) => !dropped.has(it.n.id)));
        for (const id of drop) bus.emit("noticeDismissed", { id });
      }
    }, STEP * 1000);
    return () => window.clearInterval(iv);
  }, [time, dismiss, bus]);

  const silence = useCallback(
    (n: Notice) => {
      const cat = n.category;
      haptic([20, 50, 20]);
      if (time.isLawFixed(cat)) {
        showToast({ text: "As decisões da dinastia não podem ser silenciadas" });
        return;
      }
      const previous = time.lawFor(cat);
      time.setLaw(cat, "silence");
      bus.emit("sfx", { name: "close" });
      dismiss(n.id, "silence");
      showToast({
        text: `${CATEGORY_SHORT[cat]} silenciados`,
        undo: () => {
          time.setLaw(cat, previous);
          bus.emit("sfx", { name: "tick" });
          setToast(null);
        },
      });
    },
    [bus, dismiss, showToast, time],
  );

  // Leaving cards stay mounted until their exit animation ends (only visible cards can leave).
  const visible: Item[] = [];
  let shown = 0;
  for (const it of items) {
    if (it.leaving) visible.push(it);
    else if (shown < maxVisible) {
      visible.push(it);
      shown++;
    }
  }
  const visibleIds = new Set(visible.map((v) => v.n.id));
  const hiddenCount = items.filter((it) => !it.leaving && !visibleIds.has(it.n.id)).length;
  const activeCount = items.filter((it) => !it.leaving).length;

  return (
    <div
      className={styles.root}
      style={{ pointerEvents: "none" }}
      data-left={left || undefined}
      data-paused={paused || undefined}
      data-realm={realmMode || undefined}
      data-unit={unitSelected || undefined}
    >
      <div ref={stackRef} className={styles.stack} aria-live="polite">
        {visible.map((it) => (
          <NoticeCard
            key={it.n.id}
            rollCount={it.roll?.count ?? 0}
            item={it}
            left={left}
            onTap={(n) => {
              // M5: with a realm, a balloon opens the central decision modal (GDD §6c).
              if (realmMode) {
                const hasPlace = n.lon !== undefined && n.lat !== undefined;
                attachShell(bus).pushDecision({
                  key: `notice:${n.id}`,
                  kicker: CATEGORY_LABEL[n.category] ?? "Aviso",
                  title: n.title,
                  body: n.body ?? "",
                  glyph: n.kind ?? n.category,
                  choices: [
                    ...(hasPlace || n.polityId
                      ? [
                          {
                            label: hasPlace ? "Ir até lá" : "Ver o reino",
                            tone: "gold" as const,
                            pick: () => {
                              flyTo(n);
                              if (n.polityId) bus.emit("civSelect", { polityId: n.polityId });
                              dismiss(n.id, "next");
                            },
                          },
                        ]
                      : []),
                    ...warCardChoice(bus, n, () => dismiss(n.id, "next")),
                    { label: "Entendido", tone: "ink" as const, pick: () => dismiss(n.id, "swipe") },
                  ],
                });
                return;
              }
              if (!flyTo(n)) bus.emit("sfx", { name: "tick" });
              if (n.polityId) bus.emit("civSelect", { polityId: n.polityId });
            }}
            onSwipe={(id) => {
              bus.emit("sfx", { name: "tick" });
              haptic(6);
              dismiss(id, "swipe");
            }}
            onDismiss={(id) => {
              // Right click: notices are news only (decisions live in Decisions/DecisionModal and
              // never come through here), so nothing the sim waits for can be lost.
              bus.emit("sfx", { name: "close" });
              haptic(6);
              lifeRef.current.delete(id);
              dismiss(id, "pop");
            }}
            onLongPress={silence}
            onGone={gone}
          />
        ))}
        <div className={styles.more} data-show={hiddenCount > 0 || undefined}>
          <span>+{hiddenCount}</span> {hiddenCount === 1 ? "aviso" : "avisos"}
        </div>
      </div>

      <button
        type="button"
        key={`next${nudge}`}
        className={styles.next}
        data-empty={activeCount === 0 || undefined}
        data-nudge={nudge > 0 || undefined}
        onClick={next}
        onPointerEnter={(e) => e.pointerType === "mouse" && bus.emit("sfx", { name: "tick" })}
        aria-label={activeCount ? `Próximo aviso (${activeCount})` : "Nenhum aviso"}
      >
        <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
          <path d="M-9 4 C-4 4 1 1 4 -6" fill="none" stroke="#f6d98a" strokeWidth={1.4} strokeLinecap="round" />
          <path d="M9 -10 C3 -8 -2 -3 -4 4 C-1 1 3 -2 6 -5 C3 -2 0 1 -3 5" fill="#f6d98a" opacity={0.9} />
          <path d="M2 6 L9 6 M6 3 L9 6 L6 9" fill="none" stroke="#fff1c0" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={styles.nextLabel}>Próximo aviso</span>
        {activeCount > 0 && (
          <span key={activeCount} className={styles.badge}>
            {activeCount}
          </span>
        )}
      </button>

      {toast && (
        <div key={toast.id} className={styles.toast} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" className={styles.undo} onClick={toast.undo}>
              Desfazer
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------------------------- card

interface CardProps {
  item: Item;
  /** Events folded into this card (0 = a single event). */
  rollCount: number;
  left: boolean;
  onTap: (n: Notice) => void;
  onSwipe: (id: number) => void;
  /** Right click: dismiss at once (the whole card, every folded event with it). */
  onDismiss: (id: number) => void;
  onLongPress: (n: Notice) => void;
  onGone: (id: number) => void;
}

interface Drag {
  id: number;
  x0: number;
  y0: number;
  t0: number;
  dx: number;
  moved: boolean;
  long: boolean;
  timer: number;
  samples: Array<{ x: number; t: number }>;
}

const CATEGORY_TONE: Partial<Record<NoticeCategory, string>> = {
  omen: "lapis",
  distant: "ink",
  war: "vermilion",
  battle: "vermilion",
  siege: "vermilion",
  revolt: "vermilion",
  civBirth: "malachite",
  idea: "malachite",
};

/** Sim event kinds that override the category tone (births are green, cracks red, the sky violet). */
const KIND_TONE: Record<string, string> = {
  arrivalComing: "gold",
  arrivalSettled: "gold",
  arrivalFounded: "malachite",
  exodus: "malachite",
  tribalUnion: "malachite",
  colony: "malachite",
  secession: "vermilion",
  independence: "vermilion",
  collapse: "vermilion",
  lacuna: "violet",
  minguante: "violet",
  silence: "violet",
  numeBorn: "lapis",
  numeSplit: "lapis",
};

/** Which entrance the medallion plays: a wax stamp pressing in, a crack running through, a horn glint. */
const KIND_MOMENT: Record<string, string> = {
  arrivalComing: "horn",
  arrivalSettled: "stamp",
  arrivalFounded: "stamp",
  exodus: "stamp",
  tribalUnion: "stamp",
  colony: "horn",
  secession: "crack",
  independence: "crack",
  collapse: "crack",
  numeBorn: "glow",
  numeSplit: "glow",
  lacuna: "void",
};

function NoticeCard({ item, rollCount, left, onTap, onSwipe, onDismiss, onLongPress, onGone }: CardProps) {
  const { n, leaving } = item;
  const uid = svgId(useId());
  const wrapRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const exitedRef = useRef(false);
  const [pressing, setPressing] = useState(false);
  const [flown, setFlown] = useState(0);
  const dir = left ? 1 : -1; // swipe toward the nearest screen edge

  // Enter: open the slot smoothly (siblings glide down).
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || prefersReducedMotion() || typeof wrap.animate !== "function") return;
    const h = wrap.scrollHeight;
    wrap.animate([{ height: "0px", opacity: 0 }, { height: `${h}px`, opacity: 1 }], {
      duration: 420,
      easing: "cubic-bezier(.2,.8,.2,1)",
    });
  }, []);

  // Exit animations, then collapse the slot and report gone.
  useEffect(() => {
    if (!leaving || exitedRef.current) return;
    exitedRef.current = true;
    const wrap = wrapRef.current;
    const card = cardRef.current;
    if (!wrap || !card || prefersReducedMotion() || typeof card.animate !== "function") {
      onGone(n.id);
      return;
    }
    const w = card.offsetWidth;
    const from = dragRef.current?.dx ?? currentX(card);
    let exit: Animation;
    if (leaving === "expire") {
      exit = card.animate(
        [
          { transform: `translateX(${from}px)`, opacity: 1, filter: "blur(0)" },
          { transform: `translateX(${from + dir * 24}px)`, opacity: 0, filter: "blur(3px) sepia(1)" },
        ],
        { duration: 650, easing: "ease-in", fill: "forwards" },
      );
    } else if (leaving === "pop") {
      // Right-click dismiss: a short swell, then the seal shrinks away in a gold flash.
      exit = card.animate(
        [
          { transform: `translateX(${from}px) scale(1)`, opacity: 1, filter: "brightness(1)" },
          { transform: `translateX(${from}px) scale(1.18)`, opacity: 1, filter: "brightness(1.5) drop-shadow(0 0 6px #f6d98a)", offset: 0.3 },
          { transform: `translateX(${from}px) scale(0.2) rotate(${dir * 25}deg)`, opacity: 0, filter: "brightness(1) blur(1px)" },
        ],
        { duration: 340, easing: "cubic-bezier(.4,0,.6,1)", fill: "forwards" },
      );
    } else if (leaving === "silence") {
      exit = card.animate(
        [
          { transform: `translateX(${from}px) scale(1)`, opacity: 1, filter: "grayscale(0)" },
          { transform: `translateX(${from}px) scale(0.94)`, opacity: 0, filter: "grayscale(1) blur(2px)" },
        ],
        { duration: 520, easing: "ease-in", fill: "forwards" },
      );
    } else {
      const v = leaving === "swipe" ? Math.max(0.9, Math.abs(flingVelocity(dragRef.current))) : 1.4;
      const dist = w + 90 - Math.abs(from);
      exit = card.animate(
        [
          { transform: `translateX(${from}px) rotate(0deg)`, opacity: 1 },
          { transform: `translateX(${from + dir * dist}px) rotate(${dir * 7}deg)`, opacity: 0 },
        ],
        { duration: Math.max(170, Math.min(420, dist / v)), easing: "cubic-bezier(.3,.6,.4,1)", fill: "forwards" },
      );
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(fallback);
      onGone(n.id);
    };
    // Animations stall in hidden tabs; never leave a ghost card behind.
    const fallback = window.setTimeout(finish, 2000);
    exit.onfinish = () => {
      const h = wrap.offsetHeight;
      const collapse = wrap.animate([{ height: `${h}px` }, { height: "0px" }], {
        duration: 260,
        easing: "cubic-bezier(.4,0,.2,1)",
        fill: "forwards",
      });
      collapse.onfinish = finish;
    };
  }, [leaving, n.id, onGone, dir]);

  const life = n.paused ? LIFE_PAUSED_S : LIFE_NOTIFY_S;

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (leaving || (e.pointerType === "mouse" && e.button !== 0)) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const d: Drag = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      t0: performance.now(),
      dx: 0,
      moved: false,
      long: false,
      timer: 0,
      samples: [{ x: e.clientX, t: performance.now() }],
    };
    d.timer = window.setTimeout(() => {
      d.long = true;
      setPressing(false);
      onLongPress(n);
    }, LONG_PRESS_MS);
    dragRef.current = d;
    setPressing(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId || d.long) return;
    const raw = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.moved && Math.hypot(raw, dy) > 8) {
      d.moved = true;
      window.clearTimeout(d.timer);
      setPressing(false);
    }
    if (!d.moved) return;
    // Free toward the edge, rubber band the other way.
    const toward = raw * dir > 0;
    d.dx = toward ? raw : raw * 0.25;
    d.samples.push({ x: e.clientX, t: performance.now() });
    if (d.samples.length > 6) d.samples.shift();
    const card = cardRef.current;
    if (card) {
      const p = Math.min(1, Math.abs(d.dx) / 220);
      card.style.transform = `translateX(${d.dx}px) rotate(${(d.dx / 60).toFixed(2)}deg)`;
      card.style.opacity = toward ? String(1 - p * 0.6) : "1";
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>, cancelled = false) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    window.clearTimeout(d.timer);
    setPressing(false);
    if (d.long) {
      dragRef.current = null;
      return;
    }
    const card = cardRef.current;
    if (d.moved) {
      const v = flingVelocity(d);
      if (!cancelled && (d.dx * dir > 80 || v * dir > 0.45)) {
        onSwipe(n.id);
        return; // keep dragRef for the exit animation's start point
      }
      // Spring back.
      if (card) {
        const from = d.dx;
        card.style.transform = "";
        card.style.opacity = "";
        card.animate?.(
          [
            { transform: `translateX(${from}px) rotate(${from / 60}deg)` },
            { transform: `translateX(${-from * 0.08}px) rotate(0deg)`, offset: 0.7 },
            { transform: "translateX(0) rotate(0deg)" },
          ],
          { duration: 480, easing: "cubic-bezier(.2,.9,.3,1)" },
        );
      }
      dragRef.current = null;
      return;
    }
    dragRef.current = null;
    if (cancelled) return;
    // Tap: ink ripple + fly.
    if (card) inkRipple(card, e.clientX, e.clientY);
    setFlown((k) => k + 1);
    onTap(n);
  };

  const tone = (n.kind && KIND_TONE[n.kind]) || CATEGORY_TONE[n.category] || "lapis";
  const moment = n.kind ? KIND_MOMENT[n.kind] : undefined;

  return (
    <div ref={wrapRef} className={styles.slot}>
      <article
        ref={cardRef}
        className={styles.card}
        data-tone={tone}
        data-moment={moment}
        data-paused={n.paused || undefined}
        data-pressing={pressing || undefined}
        data-located={n.lon !== undefined || undefined}
        data-rolled={rollCount > 1 || undefined}
        role="button"
        tabIndex={0}
        aria-label={`${CATEGORY_LABEL[n.category]}: ${n.title}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => onPointerUp(e)}
        onPointerCancel={(e) => onPointerUp(e, true)}
        onContextMenu={(e) => {
          e.preventDefault();
          // A touch long-press also fires contextmenu on some browsers: that gesture silences (onLongPress).
          if (leaving || dragRef.current?.long) return;
          if (dragRef.current) window.clearTimeout(dragRef.current.timer);
          dragRef.current = null;
          setPressing(false);
          onDismiss(n.id);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") onTap(n);
          else if (e.key === "Delete" || e.key === "Backspace") onSwipe(n.id);
        }}
      >
        <span className={styles.paper} aria-hidden />
        {rollCount > 1 && <span key={`pulse${rollCount}`} className={styles.rollPulse} aria-hidden />}
        {flown > 0 && <span key={flown} className={styles.flash} aria-hidden />}
        <span className={styles.medallion} aria-hidden>
          <svg viewBox="-14 -14 28 28" width="100%" height="100%">
            <defs>
              <linearGradient id={`${uid}-g`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#fff3c4" />
                <stop offset="0.35" stopColor="#f0cd76" />
                <stop offset="0.65" stopColor="#b98a35" />
                <stop offset="1" stopColor="#f6dc94" />
              </linearGradient>
            </defs>
            <g transform="scale(0.92)">
              <EventGlyph kind={n.kind} category={n.category} paint={`url(#${uid}-g)`} />
              {moment === "crack" && rollCount < 2 && (
                <path className={styles.crack} d="M1 -13 L-2.6 -5 L2 -1 L-2.2 4 L1.4 8 L-0.6 13" fill="none" stroke="#fff1c0" strokeWidth={1.1} strokeLinejoin="round" />
              )}
            </g>
          </svg>
          {rollCount > 1 && (
            <span key={rollCount} className={styles.rollCount}>
              ×{rollCount}
            </span>
          )}
        </span>
        <span className={styles.text}>
          <span className={styles.title}>{n.title}</span>
          <span className={styles.meta}>
            <span className={styles.date}>{formatNoticeDate(n.day, n.lat)}</span>
            {n.lon !== undefined && (
              <span className={styles.fly} aria-hidden>
                <svg viewBox="-12 -12 24 24" width="11" height="11">
                  <path d="M-9 7 C-4 6 2 1 8 -8" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" />
                  <path d="M3 -8 L8 -8 L8 -3" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            )}
          </span>
          {n.body && <span className={styles.body}>{n.body}</span>}
          <span className={styles.hint}>Clique direito: dispensar</span>
        </span>
        {n.paused && (
          <span className={styles.seal} aria-label="Pausou o jogo" title="Pausou o jogo">
            <svg viewBox="-14 -14 28 28" width="100%" height="100%">
              <defs>
                <radialGradient id={`${uid}-wax`} cx="0.38" cy="0.32" r="0.75">
                  <stop offset="0" stopColor="#e2603d" />
                  <stop offset="0.6" stopColor="#ab2c17" />
                  <stop offset="1" stopColor="#661508" />
                </radialGradient>
              </defs>
              <path d={WAX} fill={`url(#${uid}-wax)`} />
              <circle r={7.6} fill="none" stroke="#5a1206" strokeWidth={0.9} opacity={0.6} />
              <circle r={5.4} fill="#f6d98a" opacity={0.9} />
              <circle r={4.4} fill="#4a0f05" />
              <circle cx={-0.9} cy={-0.9} r={4.4} fill="none" stroke="#f9b195" strokeWidth={0.5} opacity={0.5} />
            </svg>
          </span>
        )}
        <span key={`life${rollCount}`} className={styles.life} style={{ animationDuration: `${life}s` }} aria-hidden />
      </article>
    </div>
  );
}

const WAX = (() => {
  const pts: string[] = [];
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * Math.PI * 2;
    const r = 11.4 + Math.sin(i * 3.1) * 0.9 + Math.cos(i * 1.7) * 0.6;
    pts.push(`${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`);
  }
  return `M${pts.join(" L")} Z`;
})();

function flingVelocity(d: Drag | null): number {
  if (!d || d.samples.length < 2) return 0;
  const a = d.samples[0];
  const b = d.samples[d.samples.length - 1];
  const dt = b.t - a.t;
  return dt > 0 ? (b.x - a.x) / dt : 0;
}

function currentX(el: HTMLElement): number {
  const m = /translateX\((-?[\d.]+)px\)/.exec(el.style.transform);
  return m ? Number(m[1]) : 0;
}

/** An ink drop that spreads where the card was tapped (ephemeral DOM, removed when done). */
function inkRipple(card: HTMLElement, x: number, y: number): void {
  if (prefersReducedMotion()) return;
  const r = card.getBoundingClientRect();
  const host = (card.querySelector(`.${styles.paper}`) as HTMLElement | null) ?? card;
  const s = document.createElement("span");
  s.className = styles.ripple;
  s.style.left = `${x - r.left}px`;
  s.style.top = `${y - r.top}px`;
  host.appendChild(s);
  s.addEventListener("animationend", () => s.remove(), { once: true });
}

/**
 * A battle or siege notice of ours offers its card (user request 2026-12-04: these cards open only on
 * a click). The live battle / siege of the player nearest the notice's place.
 */
function warCardChoice(bus: Bus, n: Notice, done: () => void): { label: string; tone: "gold"; pick: () => void }[] {
  const crown = attachCrown(bus);
  const p = crown.player;
  if (!p || n.lon === undefined || n.lat === undefined) return [];
  const d2 = (lon: number, lat: number) => (lon - n.lon!) ** 2 + (lat - n.lat!) ** 2;
  if (n.kind === "battleStarted") {
    let best: { id: number; d: number } | null = null;
    for (const b of crown.data.battles) {
      if (b.state !== "fighting" || !crown.sideOf(b)) continue;
      const d = d2(b.lon, b.lat);
      if (!best || d < best.d) best = { id: b.id, d };
    }
    return best ? [{ label: "Ver a batalha", tone: "gold", pick: () => (crown.openBattle(best!.id), done()) }] : [];
  }
  if (n.kind === "siegeStarted" || n.kind === "besieged") {
    const s = crown.liveSiege();
    return s ? [{ label: "Ver o cerco", tone: "gold", pick: () => (crown.setSiegeOpen(s.id), done()) }] : [];
  }
  return [];
}
