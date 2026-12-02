"use client";
/**
 * The Enciclopédia window: search, categories, article with links and back-links, and the
 * Tutorial tab. Opened with openEncyclopedia(entryId?) (codexStore) or F1.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  closeEncyclopedia,
  codexSfx,
  openEncyclopedia,
  selectCodexEntry,
  setCodexTab,
  useCodex,
} from "./codexStore";
import {
  backlinks,
  CATEGORY_COLOR,
  CATEGORY_LABEL,
  CATEGORY_ORDER,
  ENTRIES,
  getEntry,
  normalize,
  plainText,
  type CodexCategory,
  type CodexEntry,
} from "./entries";
import { RichText } from "./Tip";
import { TUTORIAL } from "./tutorial";
import styles from "./Encyclopedia.module.css";

const DONE_KEY = "topkings.tutorial.done";

function loadDone(): Set<string> {
  try {
    const raw = window.localStorage.getItem(DONE_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveDone(s: Set<string>): void {
  try {
    window.localStorage.setItem(DONE_KEY, JSON.stringify([...s]));
  } catch {
    /* storage may be blocked */
  }
}

/** Search score: title > alias > summary > body. */
function score(e: CodexEntry, q: string): number {
  const t = normalize(e.title);
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  if (t.includes(q)) return 60;
  if ((e.aliases ?? []).some((a) => normalize(a).includes(q))) return 50;
  if (e.summary && normalize(plainText(e.summary)).includes(q)) return 30;
  if (normalize(plainText(e.body)).includes(q)) return 15;
  return 0;
}

export function Encyclopedia(): ReactNode {
  const codex = useCodex();
  const [mounted, setMounted] = useState(codex.open);
  const [prevOpen, setPrevOpen] = useState(codex.open);
  if (codex.open !== prevOpen) {
    setPrevOpen(codex.open);
    if (codex.open) setMounted(true);
  }
  const closing = mounted && !codex.open;
  useEffect(() => {
    if (!closing) return;
    const t = window.setTimeout(() => setMounted(false), 360);
    return () => window.clearTimeout(t);
  }, [closing]);

  // F1 toggles; Esc closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1") {
        e.preventDefault();
        if (codex.open) closeEncyclopedia();
        else openEncyclopedia();
      } else if (e.key === "Escape" && codex.open && !document.querySelector('[role="tooltip"]')) {
        closeEncyclopedia();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [codex.open]);

  if (!mounted) return null;
  return (
    <div
      className={styles.backdrop}
      data-closing={closing ? "" : undefined}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) closeEncyclopedia();
      }}
    >
      <section className={styles.book} data-closing={closing ? "" : undefined} aria-label="Enciclopédia">
        <header className={styles.header}>
          <BookGlyph />
          <h2 className={styles.heading}>Enciclopédia do Lume</h2>
          <nav className={styles.tabs}>
            <button
              type="button"
              className={styles.tab}
              data-active={codex.tab === "verbetes" ? "" : undefined}
              onClick={() => setCodexTab("verbetes")}
            >
              Verbetes
            </button>
            <button
              type="button"
              className={styles.tab}
              data-active={codex.tab === "tutorial" ? "" : undefined}
              onClick={() => setCodexTab("tutorial")}
            >
              Tutorial
            </button>
          </nav>
          <button type="button" className={styles.seal} onClick={closeEncyclopedia} aria-label="Fechar" title="Fechar (Esc)">
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d="M7 7l10 10M17 7L7 17" />
            </svg>
          </button>
        </header>
        {codex.tab === "verbetes" ? <EntriesView entryId={codex.entryId} nonce={codex.nonce} /> : <TutorialView />}
      </section>
    </div>
  );
}

// ---------------- Verbetes ----------------

function EntriesView({ entryId, nonce }: { entryId: string | null; nonce: number }): ReactNode {
  const [query, setQuery] = useState("");
  const [openCats, setOpenCats] = useState<Set<CodexCategory>>(() => new Set(["inicio"]));
  const [history, setHistory] = useState<string[]>([]);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const articleRef = useRef<HTMLDivElement | null>(null);
  const current = (entryId && getEntry(entryId)) || getEntry("topkings")!;

  // Open the category of the current entry (render-time adjust), scroll the article to the top.
  const [seenCat, setSeenCat] = useState<string>("");
  const catKey = `${current.id}:${nonce}`;
  if (seenCat !== catKey) {
    setSeenCat(catKey);
    if (!openCats.has(current.category)) setOpenCats(new Set(openCats).add(current.category));
  }
  useEffect(() => {
    articleRef.current?.scrollTo({ top: 0 });
  }, [current, nonce]);

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  const results = useMemo(() => {
    const q = normalize(query);
    if (q.length < 2) return null;
    return ENTRIES.map((e) => ({ e, s: score(e, q) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || a.e.title.localeCompare(b.e.title, "pt-BR"))
      .slice(0, 60)
      .map((r) => r.e);
  }, [query]);

  const byCat = useMemo(() => {
    const m = new Map<CodexCategory, CodexEntry[]>();
    for (const c of CATEGORY_ORDER) m.set(c, []);
    for (const e of ENTRIES) m.get(e.category)?.push(e);
    return m;
  }, []);

  // History follows every change of entry (index, links, terms, tooltips), except "Voltar".
  const prevId = useRef(current.id);
  const backing = useRef(false);
  useEffect(() => {
    if (prevId.current !== current.id) {
      const from = prevId.current;
      if (!backing.current) setHistory((h) => [...h.slice(-30), from]);
      backing.current = false;
      prevId.current = current.id;
    }
  }, [current.id]);

  const go = (id: string) => {
    if (id !== current.id) selectCodexEntry(id);
  };
  const back = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    backing.current = true;
    setHistory((h) => h.slice(0, -1));
    selectCodexEntry(prev);
  };

  const refs = backlinks(current.id).slice(0, 12);

  return (
    <div className={styles.split}>
      <aside className={styles.index}>
        <label className={styles.search}>
          <svg viewBox="0 0 20 20" aria-hidden>
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="M13 13l4.5 4.5" />
          </svg>
          <input
            ref={searchRef}
            value={query}
            placeholder="Buscar… (ex.: desgaste, ferro)"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && results?.[0]) go(results[0].id);
              if (e.key === "Escape") {
                if (query) setQuery("");
                else closeEncyclopedia();
              }
            }}
            spellCheck={false}
          />
          {query ? (
            <button type="button" className={styles.clear} onClick={() => setQuery("")} aria-label="Limpar busca">
              ×
            </button>
          ) : null}
        </label>
        <div className={styles.list}>
          {results ? (
            results.length ? (
              results.map((e) => <IndexItem key={e.id} e={e} active={e.id === current.id} onPick={go} showCat />)
            ) : (
              <p className={styles.empty}>Nenhum verbete com “{query}”.</p>
            )
          ) : (
            CATEGORY_ORDER.map((c) => {
              const list = byCat.get(c) ?? [];
              const isOpen = openCats.has(c);
              return (
                <div key={c} className={styles.cat} data-open={isOpen ? "" : undefined}>
                  <button
                    type="button"
                    className={styles.catHead}
                    style={{ ["--cat" as string]: CATEGORY_COLOR[c] }}
                    onClick={() => {
                      codexSfx("tick");
                      setOpenCats((s) => {
                        const n = new Set(s);
                        if (n.has(c)) n.delete(c);
                        else n.add(c);
                        return n;
                      });
                    }}
                  >
                    <span className={styles.catDot} />
                    <span className={styles.catName}>{CATEGORY_LABEL[c]}</span>
                    <span className={styles.catCount}>{list.length}</span>
                    <svg className={styles.chev} viewBox="0 0 10 10" aria-hidden>
                      <path d="M3 2l4 3-4 3" />
                    </svg>
                  </button>
                  {isOpen ? (
                    <div className={styles.catBody}>
                      {list.map((e) => (
                        <IndexItem key={e.id} e={e} active={e.id === current.id} onPick={go} />
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </aside>
      <article className={styles.article} ref={articleRef} key={`${current.id}:${nonce}`}>
        <div className={styles.crumbs}>
          <button type="button" className={styles.back} onClick={back} disabled={!history.length} title="Voltar">
            ‹ Voltar
          </button>
          <span className={styles.chip} style={{ ["--cat" as string]: CATEGORY_COLOR[current.category] }}>
            {CATEGORY_LABEL[current.category]}
          </span>
        </div>
        <h3 className={styles.title}>{current.title}</h3>
        <div className={styles.rule} aria-hidden />
        {current.summary ? (
          <p className={styles.lede}>
            <RichText text={current.summary} />
          </p>
        ) : null}
        <div className={styles.body}>
          <RichText text={current.body} paragraphs />
        </div>
        {refs.length ? (
          <footer className={styles.refs}>
            <span className={styles.refsLabel}>Citado em</span>
            {refs.map((r) => (
              <button key={r.id} type="button" className={styles.refLink} onClick={() => go(r.id)}>
                {r.title}
              </button>
            ))}
          </footer>
        ) : null}
      </article>
    </div>
  );
}

function IndexItem({
  e,
  active,
  onPick,
  showCat,
}: {
  e: CodexEntry;
  active: boolean;
  onPick: (id: string) => void;
  showCat?: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      className={styles.item}
      data-active={active ? "" : undefined}
      onClick={() => onPick(e.id)}
      ref={(el) => {
        if (active && el) el.scrollIntoView({ block: "nearest" });
      }}
    >
      {showCat ? <span className={styles.itemDot} style={{ background: CATEGORY_COLOR[e.category] }} /> : null}
      <span className={styles.itemTitle}>{e.title}</span>
      {showCat ? <span className={styles.itemCat}>{CATEGORY_LABEL[e.category]}</span> : null}
    </button>
  );
}

// ---------------- Tutorial ----------------

function TutorialView(): ReactNode {
  const [done, setDone] = useState<Set<string>>(() => loadDone());
  const [step, setStep] = useState(() => {
    const d = loadDone();
    const i = TUTORIAL.findIndex((s) => !d.has(s.id));
    return i < 0 ? 0 : i;
  });
  const s = TUTORIAL[step];
  const progress = done.size / TUTORIAL.length;

  const mark = (id: string, v: boolean) => {
    const n = new Set(done);
    if (v) n.add(id);
    else n.delete(id);
    setDone(n);
    saveDone(n);
    codexSfx(v ? "seal" : "tick");
  };
  const goStep = (i: number) => {
    if (i < 0 || i >= TUTORIAL.length || i === step) return;
    codexSfx("rustle");
    setStep(i);
  };

  return (
    <div className={styles.split}>
      <aside className={styles.index}>
        <div className={styles.progress} title={`${done.size} de ${TUTORIAL.length} passos`}>
          <div className={styles.progressFill} style={{ width: `${Math.round(progress * 100)}%` }} />
          <span>
            {done.size} / {TUTORIAL.length} passos
          </span>
        </div>
        <ol className={styles.steps}>
          {TUTORIAL.map((t, i) => (
            <li key={t.id}>
              <button
                type="button"
                className={styles.stepItem}
                data-active={i === step ? "" : undefined}
                data-done={done.has(t.id) ? "" : undefined}
                onClick={() => goStep(i)}
              >
                <span className={styles.stepNum}>{done.has(t.id) ? "✓" : i + 1}</span>
                <span className={styles.stepText}>
                  <span className={styles.stepTitle}>{t.title}</span>
                  <span className={styles.stepLead}>{t.lead}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </aside>
      <article className={styles.article} key={s.id}>
        <div className={styles.crumbs}>
          <span className={styles.chip} style={{ ["--cat" as string]: CATEGORY_COLOR.inicio }}>
            Passo {step + 1} de {TUTORIAL.length}
          </span>
        </div>
        <h3 className={styles.title}>{s.title}</h3>
        <div className={styles.rule} aria-hidden />
        <div className={styles.body}>
          <RichText text={s.body} paragraphs />
        </div>
        <div className={styles.stepNav}>
          <button type="button" className={styles.navBtn} onClick={() => goStep(step - 1)} disabled={step === 0}>
            ‹ Anterior
          </button>
          {s.entry ? (
            <button type="button" className={styles.navBtn} onClick={() => openEncyclopedia(s.entry)}>
              Ler o verbete
            </button>
          ) : null}
          <button
            type="button"
            className={styles.navBtnGold}
            onClick={() => {
              if (!done.has(s.id)) mark(s.id, true);
              if (step < TUTORIAL.length - 1) goStep(step + 1);
            }}
          >
            {step < TUTORIAL.length - 1 ? "Feito · próximo ›" : done.has(s.id) ? "Concluído" : "Concluir"}
          </button>
        </div>
        {done.has(s.id) ? (
          <button type="button" className={styles.undo} onClick={() => mark(s.id, false)}>
            desmarcar este passo
          </button>
        ) : null}
      </article>
    </div>
  );
}

function BookGlyph(): ReactNode {
  return (
    <svg className={styles.bookGlyph} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id="codexGold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f6d98a" />
          <stop offset="1" stopColor="#8a6421" />
        </linearGradient>
      </defs>
      <path d="M4 7c4-2 8-2 12 1 4-3 8-3 12-1v18c-4-2-8-2-12 1-4-3-8-3-12-1z" fill="#3b2a1a" stroke="url(#codexGold)" strokeWidth="1.6" />
      <path d="M16 8v18" stroke="url(#codexGold)" strokeWidth="1.2" />
      <circle cx="16" cy="16" r="2.2" fill="url(#codexGold)" className={styles.bookGem} />
    </svg>
  );
}
