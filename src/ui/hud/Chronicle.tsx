"use client";
/**
 * ui-audio (docs/M1-SPEC.md §6, GDD §4 "Crônica"): the Crônica panel — an illuminated manuscript page
 * that unrolls from the right. Sim ChronicleEvents (bus "chronicleEvent", kept by simHud) newest first,
 * century dividers in rubric, illuminated initials on the great entries, causes as marginal notes,
 * filters (Tudo · Nascimentos · Migrações · Reinos · Cidades · Lume · Deuses · Minha linhagem).
 * Tap an entry = bus "flyTo" + "civSelect". Opens on bus "chronicleToggle" (TopBar button, key C).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";
import type { SimClient } from "@/game/sim/SimClient";
import { BIRTH_EVENT_TYPES, type ChronicleEvent, type ChronicleEventType } from "@/game/sim/types";
import { EventGlyph } from "./eventGlyphs";
import { svgId } from "./glyphs";
import { hud, prefersReducedMotion, shortcutsBlocked } from "./hudStore";
import { attachSimHud, fmtYear, roman, useSimEvents, useSimState } from "./simHud";
import { CITY_FLY_WIDTH_KM, flyWidthFor } from "./fly";
import { ARRIVAL_KIND, arrivalPhase } from "@/game/demo/simEvents";
import styles from "./Chronicle.module.css";

export interface ChronicleProps {
  bus: Bus;
  time: TimeController;
  sim: SimClient;
}

type FilterId = "tudo" | "nascimentos" | "migracoes" | "reinos" | "guerra" | "cidades" | "lume" | "deuses" | "linhagem";

const FILTERS: { id: FilterId; label: string; types?: readonly ChronicleEventType[] }[] = [
  { id: "tudo", label: "Tudo" },
  { id: "nascimentos", label: "Nascimentos", types: [...BIRTH_EVENT_TYPES, "cultureSplit", "languageSplit"] },
  { id: "migracoes", label: "Migrações" },
  { id: "reinos", label: "Reinos", types: ["tribalUnion", "secession", "collapse", "stageUp", "stageDown", "polityEnd", "capitalMoved", "unrest"] },
  // M2a (docs/M2-SPEC.md §9.10): wars, battles, sieges, peace, and the dynasty's line.
  {
    id: "guerra",
    label: "Guerra",
    types: ["warDeclared", "peace", "battle", "siegeBegan", "siegeFell", "siegeLifted", "prodigy", "dynastyFounded", "rulerDied", "rulerCrowned", "heirFollowed", "lineageExtinct", "colonyFounded"],
  },
  { id: "cidades", label: "Cidades", types: ["cityFounded", "cityGrew", "capitalMoved"] },
  { id: "lume", label: "Lume", types: ["nascenteCaptured", "nascenteDepleted", "nascenteRelit", "minguante", "lacuna", "silence"] },
  { id: "deuses", label: "Deuses", types: ["numeBorn", "numeSplit", "numeFaded"] },
  { id: "linhagem", label: "Minha linhagem" },
];

const PAGE = 80;
const TONE: Partial<Record<ChronicleEventType, string>> = {
  secession: "vermilion",
  collapse: "vermilion",
  unrest: "vermilion",
  polityEnd: "ink",
  stageDown: "ink",
  lacuna: "violet",
  minguante: "violet",
  silence: "violet",
  numeBorn: "lapis",
  numeSplit: "lapis",
  numeFaded: "lapis",
  nascenteCaptured: "gold",
  nascenteDepleted: "gold",
  nascenteRelit: "gold",
};

function century(yearAS: number): number {
  return yearAS > 0 ? Math.ceil(yearAS / 100) : 0;
}

export default function Chronicle({ bus, sim }: ChronicleProps) {
  void sim;
  const store = useMemo(() => attachSimHud(bus), [bus]);
  useSimEvents(store);
  useSimState(store);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [filter, setFilter] = useState<FilterId>("tudo");
  const [limit, setLimit] = useState(PAGE);
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef<HTMLOListElement>(null);
  const openRef = useRef(false);
  const closeTimer = useRef(0);

  const show = useCallback(
    (v: boolean) => {
      if (v === openRef.current) return;
      openRef.current = v;
      store.setChronicleOpen(v);
      window.clearTimeout(closeTimer.current);
      bus.emit("sfx", { name: v ? "open" : "close" });
      if (v) {
        setClosing(false);
        setOpen(true);
        setLimit(PAGE);
      } else {
        setClosing(true);
        closeTimer.current = window.setTimeout(() => {
          setOpen(false);
          setClosing(false);
        }, prefersReducedMotion() ? 0 : 340);
      }
    },
    [bus, store],
  );

  useEffect(
    () =>
      bus.on("chronicleToggle", ({ open: o, eventId }) => {
        const next = (o ?? !openRef.current) && !hud.getMenuOpen();
        show(next);
        if (next && eventId) {
          setFilter("tudo");
          setHighlight(eventId);
        }
      }),
    [bus, show],
  );

  // The settings scroll always wins: opening it rolls the Crônica away.
  useEffect(
    () =>
      hud.subscribe(() => {
        if (hud.getMenuOpen() && openRef.current) show(false);
      }),
    [show],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e) || hud.getMenuOpen()) return;
      if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        bus.emit("chronicleToggle", {});
      } else if (e.key === "Escape" && openRef.current) {
        e.preventDefault();
        show(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(closeTimer.current);
    };
  }, [bus, show]);

  // Scroll a requested entry into view and let it glow.
  useEffect(() => {
    if (!open || !highlight) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-eid="${highlight}"]`);
    el?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    const t = window.setTimeout(() => setHighlight(0), 2600);
    return () => window.clearTimeout(t);
  }, [open, highlight]);

  const lineage = store.follow.lineageId;
  const all = store.events;
  const filtered = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!;
    const out: ChronicleEvent[] = [];
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i];
      if (filter === "migracoes" ? !arrivalPhase(e) : f.types && !f.types.includes(e.type) && !(filter === "nascimentos" && arrivalPhase(e) === "found")) continue;
      if (filter === "linhagem" && (!lineage || !e.lineages.includes(lineage))) continue;
      out.push(e);
    }
    return out;
    // eventsVersion drives re-computation through the store's array identity being mutated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, all.length, store.eventsVersion, filter, lineage]);

  const onEntry = useCallback(
    (e: ChronicleEvent) => {
      // Arrivals: land close on the camp / new settlement (the miniature, the dotted trail).
      const widthKm = arrivalPhase(e) ? CITY_FLY_WIDTH_KM * 2 : flyWidthFor(e.type);
      if (Number.isFinite(e.place.lon) && Number.isFinite(e.place.lat)) bus.emit("flyTo", { lon: e.place.lon, lat: e.place.lat, widthKm });
      else bus.emit("sfx", { name: "tick" });
      if (e.actors[0]) bus.emit("civSelect", { polityId: e.actors[0] });
      // Phones: get out of the way so the place can be seen.
      if (window.innerWidth < 900) show(false);
    },
    [bus, show],
  );

  if (!open) return null;

  const items = filtered.slice(0, limit);
  let lastCentury = -1;
  let index = 0;

  return (
    <section className={styles.root} data-closing={closing || undefined} role="dialog" data-nopause aria-label="Crônica" aria-modal={false} style={{ pointerEvents: "auto" }}>
      <span className={styles.paper} aria-hidden />
      <span className={styles.roll} aria-hidden />
      <header className={styles.header}>
        <h2 className={styles.title}>
          <span className={styles.initial} aria-hidden>
            <span className={styles.initialLetter}>C</span>
          </span>
          <span>
            rônica
            <small className={styles.subtitle}>
              {store.follow.name ? `do mundo · acompanhando ${store.follow.name}` : "do mundo, desde 4000 a.S."}
            </small>
          </span>
        </h2>
        <button type="button" className={styles.close} onClick={() => show(false)} aria-label="Fechar a Crônica">
          <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
            <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
          </svg>
        </button>
      </header>

      <div className={styles.filters} role="radiogroup" aria-label="Filtrar a Crônica">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="radio"
            aria-checked={filter === f.id}
            className={styles.chip}
            data-on={filter === f.id || undefined}
            disabled={f.id === "linhagem" && !lineage}
            onClick={() => {
              bus.emit("sfx", { name: "tick" });
              setFilter(f.id);
              setLimit(PAGE);
              listRef.current?.scrollTo({ top: 0 });
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      <ol ref={listRef} className={styles.list}>
        {items.length === 0 && (
          <li className={styles.empty}>
            <svg viewBox="-12 -12 24 24" width="40" height="40" aria-hidden className={styles.emptyQuill}>
              <path d="M9 -10 C2 -8 -4 -2 -6 6 C-2 2 3 -1 6 -4 C3 -1 -1 2 -5 7" fill="#8a6421" />
              <path d="M-6 6 L-8 10" stroke="#8a6421" strokeWidth={1.2} strokeLinecap="round" />
            </svg>
            <p>{filter === "tudo" ? "A Crônica ainda está em branco. O mundo mal começou." : "Nada assim foi escrito ainda."}</p>
          </li>
        )}
        {items.map((e) => {
          const c = century(e.yearAS);
          const divider = c !== lastCentury;
          lastCentury = c;
          const i = index++;
          return (
            <Entry key={e.id} e={e} divider={divider ? c : null} delay={i < 14 ? i * 45 : 0} highlight={highlight === e.id} onTap={onEntry} />
          );
        })}
        {filtered.length > limit && (
          <li className={styles.moreRow}>
            <button
              type="button"
              className={styles.more}
              onClick={() => {
                bus.emit("sfx", { name: "rustle" });
                setLimit((l) => l + PAGE);
              }}
            >
              Folhear mais antigos ({filtered.length - limit})
            </button>
          </li>
        )}
      </ol>
    </section>
  );
}

function Entry({
  e,
  divider,
  delay,
  highlight,
  onTap,
}: {
  e: ChronicleEvent;
  divider: number | null;
  delay: number;
  highlight: boolean;
  onTap: (e: ChronicleEvent) => void;
}) {
  const uid = svgId(useId());
  const great = e.importance >= 3;
  const text = e.text || e.title;
  const first = great ? text.charAt(0) : "";
  const rest = great ? text.slice(1) : text;
  const phase = arrivalPhase(e);
  const glyphKind = phase ? ARRIVAL_KIND[phase] : e.type;
  const tone = phase ? (phase === "found" ? "malachite" : "gold") : (TONE[e.type] ?? "malachite");
  const causes = e.causes.slice().sort((a, b) => b.weight - a.weight).slice(0, 2);
  return (
    <>
      {divider !== null && (
        <li className={styles.divider} aria-hidden>
          <span>{divider > 0 ? `Século ${roman(divider)} a.S.` : "Ano 0"}</span>
        </li>
      )}
      <li className={styles.item} data-eid={e.id} data-highlight={highlight || undefined} style={{ animationDelay: `${delay}ms` }}>
        <button type="button" className={styles.entry} data-tone={tone} data-importance={e.importance} onClick={() => onTap(e)}>
          <span className={styles.gutter}>
            <span className={styles.year}>{fmtYear(e.yearAS)}</span>
            <span className={styles.medal} aria-hidden>
              <svg viewBox="-13 -13 26 26" width="100%" height="100%">
                <defs>
                  <linearGradient id={`${uid}-g`} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#fff3c4" />
                    <stop offset="0.35" stopColor="#f0cd76" />
                    <stop offset="0.65" stopColor="#b98a35" />
                    <stop offset="1" stopColor="#f6dc94" />
                  </linearGradient>
                </defs>
                <g transform="scale(0.86)">
                  <EventGlyph kind={glyphKind} category={e.category} paint={`url(#${uid}-g)`} />
                </g>
              </svg>
            </span>
          </span>
          <span className={styles.body}>
            <span className={styles.entryTitle}>{e.title}</span>
            <span className={styles.text}>
              {great && <span className={styles.dropCap}>{first}</span>}
              {rest}
            </span>
            {(causes.length > 0 || e.place.name) && (
              <span className={styles.notes}>
                {e.place.name && <span className={styles.place}>{e.place.name}</span>}
                {causes.map((c, ci) => (
                  <span key={`${c.kind}-${ci}`} className={styles.cause}>
                    {c.text}
                  </span>
                ))}
              </span>
            )}
          </span>
        </button>
      </li>
    </>
  );
}

/** Opens the Crônica (for other HUD pieces that only have the bus). */
export function openChronicle(bus: Bus, eventId?: number): void {
  hud.signal({ type: "closeMenu" });
  bus.emit("chronicleToggle", { open: true, eventId });
}
