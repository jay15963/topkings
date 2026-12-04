"use client";
/**
 * ui-audio (docs/M1-SPEC.md §1.14, GDD §8 "Fim do protótipo"): the Year-0 ending. After bus "silence"
 * phase "end" a folio unrolls over the sepia world: on the left the Crônica of the followed lineage
 * (its great entries, oldest first), on the right the Legado (sim.query "legacy"): Sangue, Terra,
 * Filhas, Memória and Fratura Resistida filling one by one in gold, the total counting up, and the
 * last line about the Nume's sealed star blinking twice.
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { ChronicleEvent, LegacyScore, LineageDetail } from "@/game/sim/types";
import type { NoticeCategory } from "@/game/core/types";
import { yearASFromDay } from "@/game/time/calendar";
import { EventGlyph } from "./eventGlyphs";
import { prefersReducedMotion } from "./hudStore";
import { attachSimHud, fmtInt, fmtYear, useSimState } from "./simHud";
import { attachCrown, useCrownData } from "./crown/crownStore";
import { OathScreen } from "./crown/LumeSheets";
import SilenceCinematic, { sacredRealms, type SacredRealm } from "./silence/SilenceCinematic";
import SilenceBook from "./silence/SilenceBook";
import styles from "./Year0Screen.module.css";

export interface Year0ScreenProps {
  bus: Bus;
  sim: SimClient;
}

type PartKey = "sangue" | "terra" | "filhas" | "memoria" | "fratura";

const PARTS: { key: PartKey; label: string; hint: string }[] = [
  { key: "sangue", label: "Sangue", hint: "gente governada, ano após ano" },
  { key: "terra", label: "Terra", hint: "terras mantidas ao longo dos séculos" },
  { key: "filhas", label: "Filhas", hint: "povos que nasceram da linhagem" },
  { key: "memoria", label: "Memória", hint: "cidades, Numes e entradas na Crônica" },
  { key: "fratura", label: "Fratura Resistida", hint: "secessões suportadas, séculos de coesão" },
];

/**
 * Each bar is drawn on its own part's scale (not against the biggest part, which made Sangue fill the
 * bar and flattened the rest): frac = v / (v + HALF), HALF being what a solid 4000-year lineage scores
 * in that part. A full bar is never reached; an average lineage sits around the middle of each bar.
 * Tuned on seed A7F3 (Sangue ≈ 87k, Terra ≈ 3k, Filhas ≈ 6k, Memória ≈ 3k, Fratura ≈ 2.6k).
 */
const PART_HALF: Record<PartKey, number> = { sangue: 60000, terra: 2500, filhas: 5000, memoria: 2500, fratura: 2200 };

/** Most lines on the folio's Crônica. */
const CHRONICLE_LINES = 12;
/** Below this many recorded lineage events, the lineage tree fills in the milestones. */
const MIN_RECORDED = 8;

/** One line of the folio's Crônica: a recorded event, or a milestone read from the lineage tree. */
interface FolioLine {
  key: string;
  day: number;
  kind: string;
  category: NoticeCategory;
  text: string;
}

const PART_STAGGER_MS = 650;
const COUNT_MS = 1100;

function PartGlyph({ k }: { k: PartKey }): ReactElement {
  switch (k) {
    case "sangue":
      return <path d="M0 -9 C3 -4.4 6 -1 6 2.6 C6 6.2 3.2 8.6 0 8.6 C-3.2 8.6 -6 6.2 -6 2.6 C-6 -1 -3 -4.4 0 -9 Z" fill="#c4342a" stroke="#5a1206" strokeWidth={0.8} />;
    case "terra":
      return (
        <g>
          <path d="M-9 7 L-3 -4 L0 1 L3 -6 L9 7 Z" fill="#6a8a3a" stroke="#2a3a14" strokeWidth={0.8} strokeLinejoin="round" />
          <path d="M-9.6 7.6 L9.6 7.6" stroke="#4d360f" strokeWidth={1} />
        </g>
      );
    case "filhas":
      return (
        <g fill="none" stroke="#226448" strokeWidth={1.6} strokeLinecap="round">
          <path d="M0 9 L0 0 M0 0 C0 -4 -5 -4 -6 -8 M0 0 C0 -4 5 -4 6 -8 M0 3 C-3 2 -6 3 -8 5" />
          <circle cx={-6} cy={-8} r={1.6} fill="#226448" stroke="none" />
          <circle cx={6} cy={-8} r={1.6} fill="#226448" stroke="none" />
        </g>
      );
    case "memoria":
      return (
        <g>
          <path d="M-8 8 L-8 -1 L-6 -3 L-4 -1 L-4 -5 L-1 -8 L2 -5 L2 0 L5 -3 L8 0 L8 8 Z" fill="#b98a35" stroke="#4d360f" strokeWidth={0.8} strokeLinejoin="round" />
        </g>
      );
    case "fratura":
      return (
        <g>
          <path d="M0 -9.4 L7.8 -6 L7.2 1.2 C6.4 5.4 3.2 7.8 0 9.6 C-3.2 7.8 -6.4 5.4 -7.2 1.2 L-7.8 -6 Z" fill="#1f3a8a" stroke="#0c1844" strokeWidth={0.8} />
          <path d="M0.4 -9 L-1.4 -3.4 L1.2 -0.4 L-0.8 3.6" fill="none" stroke="#f6d98a" strokeWidth={1.1} strokeLinejoin="round" />
        </g>
      );
  }
}

/** Counts from 0 to `to` after `delay` ms (ease-out), returning the shown value. */
function useCountUp(to: number, delay: number, run: boolean): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (!run) return;
    if (prefersReducedMotion()) {
      const t = window.setTimeout(() => setV(to), 0);
      return () => window.clearTimeout(t);
    }
    let raf = 0;
    const t0 = performance.now() + delay;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / COUNT_MS));
      setV(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, delay, run]);
  return v;
}

export default function Year0Screen({ bus, sim }: Year0ScreenProps) {
  const store = useMemo(() => attachSimHud(bus), [bus]);
  useSimState(store);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [score, setScore] = useState<LegacyScore | null>(null);
  const [nume, setNume] = useState("");
  const [tree, setTree] = useState<LineageDetail | null>(null);
  const openedRef = useRef(false);
  /** M2a "Fim da linhagem" (docs/M2-SPEC.md §9.9): the same folio, opened when the dynasty dies out. */
  const [extinct, setExtinct] = useState(false);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useCrownData(crown);
  const dynastyExtinct = crown.data.dynasty?.status === "extinct";
  const extinctRef = useRef(false);
  /** M2b Juramento do Silêncio: a ruling dynasty swears before the Legado unrolls. */
  const [oath, setOath] = useState(false);
  /** M3 ui-silence: cinematic beats (Lacuna, Desmandato, Juízo) → Legado folio / Livro do Silêncio. */
  const [stage, setStage] = useState<"cine" | "folio" | "book">("folio");
  const [realms, setRealms] = useState<SacredRealm[]>([]);

  // Dev: `?silence=1` jumps to Year 0's ending once the sim answered (the sweep itself: ?day=1460000).
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    if (new URLSearchParams(window.location.search).get("silence") !== "1") return;
    const t = window.setInterval(() => {
      if (!sim.latest) return;
      window.clearInterval(t);
      bus.emit("silence", { phase: "end", t: 1 });
    }, 500);
    return () => window.clearInterval(t);
  }, [bus, sim]);

  const loadLegacy = (lineageId: number, polityId: number) => {
    if (lineageId) {
      void sim.query({ kind: "legacy", lineageId }).then((r) => {
        if (r.kind === "legacy") setScore(r.score);
      });
      void sim.query({ kind: "lineage", lineageId }).then((r) => {
        if (r.kind === "lineage") setTree(r.detail);
      });
    }
    if (polityId)
      void sim.query({ kind: "polity", id: polityId }).then((r) => {
        if (r.kind === "polity" && r.detail?.nume) setNume(r.detail.nume.fullName);
      });
  };

  useEffect(() => {
    if (!dynastyExtinct || extinctRef.current || openedRef.current) return;
    extinctRef.current = true;
    const d = crown.data.dynasty!;
    setExtinct(true);
    setHidden(false);
    bus.emit("civSelect", { polityId: 0 });
    loadLegacy(d.lineageId, store.follow.polityId);
    setOpen(true);
    bus.emit("sfx", { name: "open" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dynastyExtinct]);

  useEffect(
    () =>
      bus.on("silence", ({ phase }) => {
        if (phase !== "end" || openedRef.current) return;
        openedRef.current = true;
        setExtinct(false);
        setHidden(false);
        store.setEnded(true);
        bus.emit("civSelect", { polityId: 0 });
        bus.emit("chronicleToggle", { open: false });
        const lineageId = store.follow.lineageId || sim.latest?.follow.lineageId || 0;
        const polityId = store.follow.polityId || sim.latest?.follow.polityId || 0;
        if (lineageId) {
          void sim.query({ kind: "legacy", lineageId }).then((r) => {
            if (r.kind === "legacy") setScore(r.score);
          });
          void sim.query({ kind: "lineage", lineageId }).then((r) => {
            if (r.kind === "lineage") setTree(r.detail);
          });
        }
        if (polityId)
          void sim.query({ kind: "polity", id: polityId }).then((r) => {
            if (r.kind === "polity" && r.detail?.nume) setNume(r.detail.nume.fullName);
          });
        setOpen(true);
        setStage("cine");
        setRealms(sacredRealms(sim, crown.data.dynasty?.polityId ?? polityId, !!crown.data.dynasty?.divine));
        const dy = crown.data.dynasty;
        if (dy && dy.status === "ruling" && !dy.oath) setOath(true);
        else bus.emit("sfx", { name: "open" });
      }),
    [bus, sim, store, crown],
  );

  const lineage = store.follow.lineageId;
  const chronicle = useMemo((): FolioLine[] => {
    if (!open) return [];
    const mine = lineage ? store.events.filter((e) => e.lineages.includes(lineage)) : [];
    const pool = mine.length || lineage ? mine : store.events;
    // The great moments first, then put them back in order of time.
    const picked: FolioLine[] = pool
      .slice()
      .sort((a, b) => b.importance - a.importance || a.day - b.day)
      .slice(0, CHRONICLE_LINES)
      .map(lineOfEvent);
    // A thin record (the HUD only hears events from when the page opened, e.g. after a `?day=` skip):
    // the lineage tree still knows the founding, every daughter and every fall.
    if (picked.length < MIN_RECORDED && tree) {
      const have = new Set(picked.map((l) => `${l.kind}:${Math.floor(l.day / 365)}`));
      for (const m of milestones(tree)) {
        if (picked.length >= CHRONICLE_LINES) break;
        const k = `${m.kind}:${Math.floor(m.day / 365)}`;
        if (have.has(k)) continue;
        have.add(k);
        picked.push(m);
      }
    }
    return picked.sort((a, b) => a.day - b.day);
  }, [open, lineage, store.events, tree]);

  const numeName = useMemo(() => {
    if (nume) return nume;
    if (!lineage) return "";
    const born = store.events.find((e) => e.type === "numeBorn" && e.lineages.includes(lineage));
    return born ? born.actorNames[born.actorNames.length - 1] ?? "" : "";
  }, [nume, lineage, store.events]);

  if (!open) return null;

  if (oath)
    return (
      <OathScreen
        bus={bus}
        store={crown}
        onDone={() => {
          setOath(false);
          bus.emit("sfx", { name: "open" });
        }}
      />
    );

  if (stage === "cine")
    return (
      <SilenceCinematic
        bus={bus}
        houseName={crown.data.dynasty?.houseName ?? score?.name ?? ""}
        realms={realms}
        score={score}
        oath={crown.data.dynasty?.oath}
        onLegacy={() => {
          bus.emit("sfx", { name: "open" });
          setStage("folio");
        }}
        onBook={() => setStage("book")}
      />
    );

  if (stage === "book")
    return <SilenceBook bus={bus} sim={sim} houseName={crown.data.dynasty?.houseName ?? score?.name ?? ""} onClose={() => setStage("folio")} />;

  if (hidden) {
    return (
      <button
        type="button"
        className={styles.reopen}
        style={{ pointerEvents: "auto" }}
        onClick={() => {
          bus.emit("sfx", { name: "open" });
          setHidden(false);
        }}
      >
        Legado
      </button>
    );
  }

  const house = crown.data.dynasty?.houseName ?? "";
  const name = (extinct ? house : "") || score?.name || store.follow.name || "o mundo";
  return (
    <div className={styles.root} role="dialog" data-autopause aria-modal="true" aria-label="O Silêncio: Crônica e Legado" style={{ pointerEvents: "auto" }}>
      <div className={styles.folio}>
        <span className={styles.paper} aria-hidden />
        <header className={styles.header}>
          <p className={styles.kicker}>{extinct ? `${fmtYear(store.yearAS)} · Fim da linhagem` : "Ano 0 · o Silêncio"}</p>
          <h2 className={styles.title}>
            <span className={styles.initial} aria-hidden>
              <span className={styles.initialLetter}>{name.charAt(0).toUpperCase()}</span>
            </span>
            <span>{name.slice(1)}</span>
          </h2>
          <p className={styles.sub}>
            {extinct
              ? `${crown.data.dynasty?.rulers ?? 0} governantes, e nenhum herdeiro. Os povos que ela fez seguem sem ela.`
              : "O ouro se apagou. Resta o que foi escrito."}
          </p>
        </header>

        <div className={styles.cols}>
          <section className={styles.chronicle} aria-label="Crônica da linhagem">
            <h3 className={styles.h}>Crônica</h3>
            {chronicle.length === 0 ? (
              <p className={styles.blank}>Nenhuma linha foi escrita para esta linhagem.</p>
            ) : (
              <ol className={styles.events}>
                {chronicle.map((e, i) => (
                  <ChronicleLine key={e.key} e={e} delay={0.9 + i * 0.18} />
                ))}
              </ol>
            )}
          </section>

          <section className={styles.legacy} aria-label="Legado">
            <h3 className={styles.h}>Legado</h3>
            {score ? (
              <Legacy score={score} bus={bus} />
            ) : (
              <p className={styles.blank}>
                {lineage ? "O Legado ainda está sendo pesado…" : "Nenhum bando foi acompanhado: o Legado só se mede para quem foi seguido."}
              </p>
            )}
          </section>
        </div>

        <footer className={styles.footer}>
          <p className={styles.star} hidden={extinct}>
            <span className={styles.starGlyph} aria-hidden>
              <svg viewBox="-12 -12 24 24" width="22" height="22">
                <path d="M0 -10.5 L2.2 -2.6 L10 0 L2.2 2.6 L0 10.5 L-2.2 2.6 L-10 0 L-2.2 -2.6 Z" fill="#f6d98a" />
              </svg>
            </span>
            {numeName
              ? `A estrela-lacre de ${numeName} pisca duas vezes. Em 1950 d.S., alguém vai apontar um telescópio para ela.`
              : "Uma estrela-lacre pisca duas vezes no céu calado. Em 1950 d.S., alguém vai apontar um telescópio para ela."}
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                bus.emit("sfx", { name: "close" });
                setHidden(true);
              }}
            >
              {extinct ? "Continuar como espectador" : "Contemplar o mundo"}
            </button>
            {!extinct && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => {
                  setStage("book");
                }}
              >
                Livro do Silêncio
              </button>
            )}
            <button
              type="button"
              className={styles.primary}
              onClick={() => {
                const u = new URL(window.location.href);
                u.searchParams.delete("seed");
                u.searchParams.delete("day");
                window.location.assign(u.toString());
              }}
            >
              Novo mundo
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function lineOfEvent(e: ChronicleEvent): FolioLine {
  return { key: `e${e.id}`, day: e.day, kind: e.type, category: e.category, text: e.text || e.title };
}

/** Founding, daughters and falls of a lineage, from its tree (oldest first; at most ~16). */
function milestones(tree: LineageDetail): FolioLine[] {
  const byId = new Map(tree.nodes.map((n) => [n.id, n]));
  const out: FolioLine[] = [];
  const nodes = tree.nodes.slice().sort((a, b) => a.bornDay - b.bornDay || a.id - b.id);
  const root = nodes.find((n) => !n.parentId || !byId.has(n.parentId)) ?? nodes[0];
  if (root)
    out.push({ key: `t${root.id}`, day: root.bornDay, kind: "exodus", category: "civBirth", text: `${root.name} se põe a caminho: começa a linhagem.` });
  for (const n of nodes) {
    if (n === root) continue;
    const parent = byId.get(n.parentId);
    out.push({
      key: `t${n.id}`,
      day: n.bornDay,
      kind: "secession",
      category: "civBirth",
      text: parent ? `${n.name} nasce de ${parent.name}.` : `Nasce ${n.name}.`,
    });
  }
  for (const n of nodes)
    if (n.diedDay > 0) out.push({ key: `d${n.id}`, day: n.diedDay, kind: "collapse", category: "distant", text: `${n.name} deixa de existir.` });
  // Keep the founding, then spread the rest evenly over time.
  if (out.length <= 16) return out;
  const rest = out.slice(1).sort((a, b) => a.day - b.day);
  const step = rest.length / 15;
  return [out[0], ...Array.from({ length: 15 }, (_, i) => rest[Math.floor(i * step)])];
}

function ChronicleLine({ e, delay }: { e: FolioLine; delay: number }) {
  return (
    <li className={styles.event} style={{ animationDelay: `${delay}s` }}>
      <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden className={styles.eventGlyph}>
        <EventGlyph kind={e.kind} category={e.category} paint="#8a6421" />
      </svg>
      <span className={styles.eventYear}>{fmtYear(yearASFromDay(e.day))}</span>
      <span className={styles.eventText}>{e.text}</span>
    </li>
  );
}

function Legacy({ score, bus }: { score: LegacyScore; bus: Bus }) {
  const total = useCountUp(score.total, PARTS.length * PART_STAGGER_MS + 300, true);
  // A paper tick as each part lands (the world itself stays silent).
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const timers = PARTS.map((_, i) => window.setTimeout(() => bus.emit("sfx", { name: "tick" }), 900 + i * PART_STAGGER_MS + COUNT_MS * 0.8));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [bus]);
  return (
    <>
      <ul className={styles.parts}>
        {PARTS.map((p, i) => (
          <Part key={p.key} label={p.label} hint={p.hint} k={p.key} value={score[p.key]} frac={partFrac(p.key, score[p.key])} delay={600 + i * PART_STAGGER_MS} />
        ))}
      </ul>
      <p className={styles.total}>
        <span className={styles.totalLabel}>Legado</span>
        <span className={styles.totalValue}>{fmtInt(total)}</span>
      </p>
      {score.lines.length > 0 && (
        <ul className={styles.lines}>
          {score.lines.slice(0, 4).map((l, i) => (
            <li key={i} style={{ animationDelay: `${4.2 + i * 0.25}s` }}>
              {l}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Bar fill on the part's own scale (see PART_HALF). */
function partFrac(k: PartKey, v: number): number {
  const x = Math.max(0, v);
  return x / (x + PART_HALF[k]);
}

function Part({ label, hint, k, value, frac, delay }: { label: string; hint: string; k: PartKey; value: number; frac: number; delay: number }) {
  const v = useCountUp(value, delay, true);
  return (
    <li className={styles.part} style={{ animationDelay: `${delay}ms` }}>
      <svg viewBox="-12 -12 24 24" width="26" height="26" aria-hidden className={styles.partGlyph}>
        <PartGlyph k={k} />
      </svg>
      <span className={styles.partText}>
        <span className={styles.partLabel}>{label}</span>
        <span className={styles.partHint}>{hint}</span>
      </span>
      <span className={styles.bar} aria-hidden>
        <span className={styles.fill} style={{ ["--frac" as string]: Math.max(0.02, frac).toFixed(3), animationDelay: `${delay}ms` }} />
      </span>
      <span className={styles.partValue}>{fmtInt(v)}</span>
    </li>
  );
}
