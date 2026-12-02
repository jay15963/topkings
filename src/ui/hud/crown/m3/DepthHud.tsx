"use client";

/**
 * M3 "Profundidade" HUD (ui-audio): era banner (illuminated header with gold leaf), Ideias panel
 * (adopted ideas by front: Escolas × Engenho × Mãos Nuas), diplomacy letters (casamento, união
 * pessoal, federação), the civil-war / pretender decision, colonial independence notices, and the
 * Salvar / Carregar menu (named slots). Mounted once by CrownHud. Mobile 844×390, touch ≥ 44 px.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { m3Sfx } from "./m3Sfx";
import type { Bus } from "@/game/core/bus";
import type { Order } from "@/game/sim/types";
import type { TimeController } from "@/game/time/TimeController";
import { attachSimHud, fmtYear } from "../../simHud";
import { haptic } from "../../hudStore";
import type { CrownStore } from "../crownStore";
import {
  attachM3,
  ERA_TEXT,
  FRONT_TEXT,
  PROPOSAL_TEXT,
  useM3,
  type EraKind,
  type M3Store,
} from "./m3View";
import {
  deleteNamed,
  listSlots,
  loadNamed,
  MAX_SLOTS,
  saveNamed,
  type NamedSlot,
} from "./saveSlots";
import { yearASFromDay } from "@/game/time/calendar";
import { attachShell, useShellWindow } from "../../shell/shellStore";
import styles from "./DepthHud.module.css";

interface Props {
  bus: Bus;
  store: CrownStore;
  time: TimeController;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function DepthHud({ bus, store, time }: Props) {
  const m3 = useMemo(() => attachM3(bus), [bus]);
  useM3(m3);
  const [open, setOpen] = useState<"" | "ideas" | "save">("");
  const shell = useMemo(() => attachShell(bus), [bus]);
  const shellWin = useShellWindow(shell);
  useIndependence(bus, store, m3);
  const toggle = (k: "ideas" | "save") => {
    const next = open === k ? "" : k;
    bus.emit("sfx", { name: next ? "open" : "close" });
    haptic(8);
    setOpen(next);
  };
  return (
    <>
      <EraBanner bus={bus} m3={m3} />
      {/* M5: Salvar / Carregar lives in the shell button row (ShellBar) when a realm is ruled. */}
      {!attachSimHud(bus).onboarding && !store.player && (
        <div className={styles.dock}>
          <button
            type="button"
            className={styles.dockBtn}
            aria-label="Salvar e carregar"
            aria-expanded={open === "save"}
            onClick={() => toggle("save")}
          >
            <SaveGlyph />
          </button>
        </div>
      )}
      {/* M5: "Pesquisa" in the shell button row; this panel is the fallback until the research tree
          (ui-windows) registers itself for the "research" shell window. */}
      {shellWin === "research" && !shell.hasOwner("research") && (
        <IdeasPanel
          m3={m3}
          cultureId={attachSimHud(bus).polity(store.player)?.cultureId ?? 0}
          onClose={() => {
            bus.emit("sfx", { name: "close" });
            shell.close();
          }}
        />
      )}
      {(open === "save" || shellWin === "save") && (
        <SaveMenu
          bus={bus}
          day={m3.day}
          onClose={() => {
            if (shellWin === "save") {
              bus.emit("sfx", { name: "close" });
              shell.close();
            } else toggle("save");
          }}
        />
      )}
      {store.player > 0 && <DiplomacyLetters bus={bus} store={store} m3={m3} />}
    </>
  );
}

/* ------------------------------------------------------------------ era banner */

const ERA_SEEN_KEY = "topkings.eraSeen";

function EraBanner({ bus, m3 }: { bus: Bus; m3: M3Store }) {
  const kind = m3.data.era?.kind;
  const hud = attachSimHud(bus);
  // The era banner never shares the screen with the follow onboarding: it waits until that closes.
  const onboarding = useSyncExternalStore(hud.subscribeState, () => hud.onboarding, () => false);
  const [shown, setShown] = useState<EraKind | null>(null);
  const seen = useRef<EraKind | null>(null);
  const eraKey = kind ? `${kind}:${m3.data.era?.startDay ?? 0}` : "";
  useEffect(() => {
    if (!kind || kind === seen.current || onboarding) return;
    // Loading a saved game reloads the page: an era already announced in this tab stays quiet.
    let announced = false;
    try {
      announced = window.sessionStorage.getItem(ERA_SEEN_KEY) === eraKey;
    } catch {
      /* storage blocked: announce */
    }
    if (announced) {
      seen.current = kind;
      return;
    }
    // Let the onboarding charter finish folding away before the banner unfurls.
    const delay = seen.current === null ? 900 : 0;
    const before = seen.current;
    seen.current = kind;
    let hide = 0;
    let fired = false;
    const show = window.setTimeout(() => {
      fired = true;
      try {
        window.sessionStorage.setItem(ERA_SEEN_KEY, eraKey);
      } catch {
        /* storage blocked */
      }
      setShown(kind);
      m3Sfx(bus, kind === "elipse" ? "elipse" : "era");
      hide = window.setTimeout(() => setShown(null), 7000);
    }, delay);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
      if (!fired) seen.current = before;
    };
  }, [kind, eraKey, bus, onboarding]);
  // Never drawn over the onboarding sheet (it may reopen while a banner is up).
  if (!shown || onboarding) return null;
  const e = ERA_TEXT[shown];
  return (
    <div
      className={styles.era}
      style={{ ["--era" as string]: e.tone }}
      role="status"
      onClick={() => setShown(null)}
    >
      <span className={styles.eraRays} aria-hidden />
      <span className={styles.eraVellum} aria-hidden />
      <span className={styles.eraKicker}>Começa uma era</span>
      <h2 className={styles.eraTitle}>
        <span className={styles.eraCap}>
          {e.title.replace(/^(O |A )/, "")[0]}
        </span>
        {e.title}
      </h2>
      <span className={styles.eraRule} aria-hidden>
        <svg viewBox="0 0 200 12" width="200" height="12">
          <path d="M0 6 H80 M120 6 H200" stroke="#d4a94a" strokeWidth="1.2" />
          <path
            d="M100 0 L108 6 L100 12 L92 6 Z"
            fill="#f6d98a"
            stroke="#4d360f"
            strokeWidth="0.8"
          />
          <circle cx="84" cy="6" r="2" fill="#d4a94a" />
          <circle cx="116" cy="6" r="2" fill="#d4a94a" />
        </svg>
      </span>
      <p className={styles.eraLine}>{e.line}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ Ideias */

function IdeasPanel({
  m3,
  cultureId,
  onClose,
}: {
  m3: M3Store;
  cultureId: number;
  onClose: () => void;
}) {
  const ideas = m3.data.ideas ?? [];
  const fronts = ["comuns", "escolas", "engenho", "maos"];
  const faith = m3.faithOf(cultureId);
  return (
    <section className={styles.sheet} aria-label="Ideias">
      <span className={styles.paper} aria-hidden />
      <header className={styles.sheetHead}>
        <h3>Ideias</h3>
        <button
          type="button"
          className={styles.x}
          aria-label="Fechar"
          onClick={onClose}
        >
          ✕
        </button>
      </header>
      {faith && (
        <div className={styles.faith}>
          <span className={styles.faithFlame} aria-hidden />
          <div>
            <b>Fé · {faith.pantheon}</b>
            <small>
              Fervor {Math.round(faith.fervour * 100)}%
              {faith.state
                ? ` · ${FAITH_STATE[faith.state] ?? faith.state}`
                : ""}
              {faith.numes?.length ? ` · ${faith.numes.join(", ")}` : ""}
            </small>
          </div>
        </div>
      )}
      {!ideas.length && (
        <p className={styles.empty}>
          Nenhuma ideia ainda. Os sábios do reino observam o mundo.
        </p>
      )}
      <div className={styles.fronts}>
        {fronts.map((f) => {
          const list = ideas.filter((i) => i.front === f);
          if (!list.length) return null;
          return (
            <div key={f} className={styles.front} data-front={f}>
              <h4>{FRONT_TEXT[f] ?? f}</h4>
              {list.map((i) => (
                <div
                  key={i.id}
                  className={styles.idea}
                  data-adopted={i.adopted || undefined}
                >
                  <span className={styles.ideaName}>
                    {i.adopted ? "✦ " : ""}
                    {i.name}
                  </span>
                  {i.effect && <small>{i.effect}</small>}
                  {!i.adopted && (
                    <span className={styles.bar}>
                      <span
                        style={{
                          width: `${Math.round(Math.min(1, i.progress) * 100)}%`,
                        }}
                      />
                    </span>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const FAITH_STATE: Record<string, string> = {
  unida: "unida",
  cisma: "em Cisma",
  sincretica: "sincrética",
  apagada: "Numes Apagados",
};

/* ------------------------------------------------------------------ diplomacy + civil war */

function DiplomacyLetters({
  bus,
  store,
  m3,
}: {
  bus: Bus;
  store: CrownStore;
  m3: M3Store;
}) {
  const p = (m3.data.proposals ?? []).find((x) => !m3.answered.has(`p${x.id}`));
  const cw =
    m3.data.civilWar && !m3.answered.has(`c${m3.data.civilWar.id}`)
      ? m3.data.civilWar
      : null;
  const key = p ? `p${p.id}` : cw ? `c${cw.id}` : "";
  useEffect(() => {
    if (!key) return;
    if (key.startsWith("c")) bus.emit("sfx", { name: "warDeclared" });
    else m3Sfx(bus, "letter");
    haptic([8, 40, 12]);
  }, [key, bus]);
  if (!p && !cw) return null;
  const send = (
    order: Record<string, unknown>,
    k: string,
    ok: string,
    sfx: "peace" | "close" | "warDeclared" | "crack",
  ) => {
    haptic([10, 30, 14]);
    m3.answer(k);
    bus.emit("sfx", { name: sfx });
    void store
      .submit({ polityId: store.player, ...order } as unknown as Order, null)
      .then((r) => {
        if (r.ok) store.say(ok, "gold", 3000);
      });
  };
  const days = (d: number) => Math.max(0, Math.round(d - m3.day));
  if (cw) {
    return (
      <section
        className={styles.letter}
        data-tone="war"
        data-proposal
        aria-label="Guerra civil"
        role="alertdialog"
      >
        <span className={styles.paper} aria-hidden />
        <span className={styles.illum} aria-hidden />
        <span className={styles.waxSeal} aria-hidden>
          <span className={styles.waxHalfL} />
          <span className={styles.waxHalfR} />
          <b>{cw.pretender[0]}</b>
        </span>
        <span className={styles.ribbon}>Guerra civil</span>
        <h3 className={styles.letterTitle}>{cw.pretender} reclama a coroa</h3>
        <p>
          {Math.round(cw.support * 100)}% do reino segue o pretendente. Responda
          em {days(cw.expiresDay)} dias.
        </p>
        <span className={styles.support}>
          <span style={{ width: `${Math.round(cw.support * 100)}%` }} />
        </span>
        <div className={styles.actions}>
          <button
            type="button"
            data-kind="war"
            onClick={() =>
              send(
                { kind: "civilWar", civilWarId: cw.id, choice: "fight" },
                `c${cw.id}`,
                "Os leais erguem as bandeiras.",
                "warDeclared",
              )
            }
          >
            Esmagar
          </button>
          <button
            type="button"
            onClick={() =>
              send(
                { kind: "civilWar", civilWarId: cw.id, choice: "concede" },
                `c${cw.id}`,
                "Terras entregues ao pretendente.",
                "close",
              )
            }
          >
            Ceder terras
          </button>
        </div>
      </section>
    );
  }
  const t = PROPOSAL_TEXT[p!.kind];
  const sender =
    p!.fromName ||
    (p!.fromPolity ? attachSimHud(bus).polity(p!.fromPolity)?.name : "") ||
    "Um reino vizinho";
  // Ultimatum: "yes" = concede (no war), "no" = fight; every other letter: yes = accept.
  const war = p!.kind === "civilWarUltimatum";
  return (
    <section
      key={p!.id}
      className={styles.letter}
      data-proposal
      data-tone={t.tone}
      aria-label={t.title}
      role="alertdialog"
    >
      <span className={styles.paper} aria-hidden />
      <span className={styles.illum} aria-hidden />
      <span className={styles.waxSeal} aria-hidden>
        <span className={styles.waxHalfL} />
        <span className={styles.waxHalfR} />
        <b>{sender.replace(/^(Reino|Império|Povo|Liga|Casa|Tribo) (de |do |da |dos |das )?/i, "")[0] ?? "✦"}</b>
      </span>
      <span className={styles.ribbon}>{t.ribbon}</span>
      <h3 className={styles.letterTitle}>{t.title}</h3>
      <p className={styles.letterBody}>
        <span className={styles.dropCap}>{sender[0]}</span>
        <b>{sender.slice(1)}</b> {t.ask}
      </p>
      {p!.terms && <p className={styles.terms}>“{p!.terms}”</p>}
      {p!.expiresDay > 0 && (
        <small className={styles.expire}>A carta espera {days(p!.expiresDay)} dias.</small>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          data-kind={war ? undefined : "ok"}
          onClick={() =>
            send(
              { kind: "answerProposal", proposalId: p!.id, accept: true },
              `p${p!.id}`,
              t.okSay,
              war ? "close" : "peace",
            )
          }
        >
          {t.yes}
        </button>
        <button
          type="button"
          data-kind={war ? "war" : undefined}
          onClick={() =>
            send(
              { kind: "answerProposal", proposalId: p!.id, accept: false },
              `p${p!.id}`,
              t.noSay,
              war ? "warDeclared" : "close",
            )
          }
        >
          {t.no}
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ colonial independence */

function useIndependence(bus: Bus, store: CrownStore, m3: M3Store) {
  const seen = useRef(new Set<number>());
  useEffect(
    () =>
      m3.subscribe(() => {
        for (const ev of m3.data.independence ?? []) {
          if (seen.current.has(ev.id)) continue;
          seen.current.add(ev.id);
          if (m3.day - ev.day > 60) continue;
          store.say(
            `${ev.colony} proclama a independência.`,
            "vermilion",
            4200,
          );
          bus.emit("sfx", { name: "crack" });
          window.setTimeout(() => bus.emit("sfx", { name: "colony" }), 700);
        }
      }),
    [bus, store, m3],
  );
}

/* ------------------------------------------------------------------ save / load */

function SaveMenu({
  bus,
  day,
  onClose,
}: {
  bus: Bus;
  day: number;
  onClose: () => void;
}) {
  const [slots, setSlots] = useState<NamedSlot[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [confirmDel, setConfirmDel] = useState("");
  const refresh = () => void listSlots().then(setSlots);
  useEffect(refresh, []);
  const yearNow = fmtYear(yearASFromDay(Math.floor(day)));
  const doSave = async () => {
    if (busy) return;
    if (
      (slots?.length ?? 0) >= MAX_SLOTS &&
      !slots?.some((s) => s.name === name.trim())
    ) {
      setMsg(`No máximo ${MAX_SLOTS} jogos salvos. Apague um antes.`);
      bus.emit("sfx", { name: "orderRejected" });
      return;
    }
    setBusy(true);
    const ok = await saveNamed(name || yearNow);
    setBusy(false);
    if (ok) {
      bus.emit("sfx", { name: "seal" });
      haptic([10, 30, 14]);
      setMsg("Salvo no livro.");
      setName("");
      refresh();
    } else {
      bus.emit("sfx", { name: "orderRejected" });
      setMsg(
        ok === null
          ? "Ainda não dá para salvar agora."
          : "Não foi possível salvar.",
      );
    }
  };
  return (
    <section className={styles.sheet} data-save aria-label="Salvar e carregar">
      <span className={styles.paper} aria-hidden />
      <header className={styles.sheetHead}>
        <h3>Livro de jogos</h3>
        <button
          type="button"
          className={styles.x}
          aria-label="Fechar"
          onClick={onClose}
        >
          ✕
        </button>
      </header>
      <div className={styles.saveRow}>
        <input
          className={styles.input}
          value={name}
          maxLength={28}
          placeholder={yearNow}
          aria-label="Nome do jogo salvo"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") void doSave();
          }}
        />
        <button
          type="button"
          className={styles.gold}
          disabled={busy}
          onClick={() => void doSave()}
        >
          Salvar
        </button>
      </div>
      {msg && <p className={styles.msg}>{msg}</p>}
      <ul className={styles.slots}>
        {slots && !slots.length && (
          <li className={styles.empty}>Nenhum jogo salvo com nome.</li>
        )}
        {slots?.map((s) => (
          <li key={s.key} className={styles.slot}>
            <div className={styles.slotText}>
              <b>{s.name}</b>
              <small>
                {fmtYear(s.summary.yearAS)}
                {s.summary.houseName ? ` · ${s.summary.houseName}` : ""} ·{" "}
                {new Date(s.summary.savedAt).toLocaleDateString("pt-BR")}
              </small>
            </div>
            <button
              type="button"
              className={styles.gold}
              onClick={() => {
                bus.emit("sfx", { name: "awaken" });
                setMsg("Abrindo o livro…");
                void loadNamed(s.key);
              }}
            >
              Carregar
            </button>
            <button
              type="button"
              className={styles.del}
              data-armed={confirmDel === s.key || undefined}
              aria-label={
                confirmDel === s.key
                  ? `Confirmar: apagar ${s.name}`
                  : `Apagar ${s.name}`
              }
              onClick={() => {
                if (confirmDel !== s.key) {
                  setConfirmDel(s.key);
                  bus.emit("sfx", { name: "rustle" });
                  return;
                }
                setConfirmDel("");
                bus.emit("sfx", { name: "crack" });
                void deleteNamed(s.key).then(refresh);
              }}
            >
              {confirmDel === s.key ? "Apagar?" : "✕"}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ glyphs */

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for the research fallback icon
function IdeaGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path
        d="M0 -9 C5 -9 7 -5 7 -2 C7 2 3 3 3 6 H-3 C-3 3 -7 2 -7 -2 C-7 -5 -5 -9 0 -9 Z"
        fill="#f6d98a"
        stroke="#4d360f"
        strokeWidth="1"
      />
      <path d="M-3 8 H3" stroke="#4d360f" strokeWidth="1.6" />
      <path
        d="M0 -13 V-11 M10 -6 L8 -5 M-10 -6 L-8 -5"
        stroke="#f6d98a"
        strokeWidth="1.2"
      />
    </svg>
  );
}

function SaveGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path
        d="M-8 -9 H6 L9 -6 V9 H-8 Z"
        fill="#ead5a6"
        stroke="#4d360f"
        strokeWidth="1"
      />
      <path
        d="M-5 -9 V-3 H4 V-9"
        fill="none"
        stroke="#4d360f"
        strokeWidth="1"
      />
      <circle
        cx="0.5"
        cy="4"
        r="3"
        fill="#a8241a"
        stroke="#5a120a"
        strokeWidth="0.8"
      />
    </svg>
  );
}
