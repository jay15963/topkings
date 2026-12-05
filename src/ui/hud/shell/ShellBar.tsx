"use client";

/**
 * M5 shell (docs/M5-SPEC.md "Casca da interface"): the rank medallion that sits on the realm card
 * (flag or "?" + the realm's place in the Ranking de potências in a gold / silver / bronze frame) and
 * the row of round buttons right under the card: Lume, Pesquisa, Livro de Contas, Diplomacia,
 * Ranking, Enciclopédia.
 */
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { Bus } from "@/game/core/bus";
import type { SfxName } from "@/game/core/types";
import Flag from "../flags/Flag";
import { haptic } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { attachCrown, useCrownData, useCrownView } from "../crown/crownStore";
import { attachEcon, useEcon } from "../economy/econStore";
import { getCodex, toggleEncyclopedia, useCodex } from "../codex/codexStore";
import { Tip } from "../codex/Tip";
import { attachShell, tierOf, useShell, type ShellWindow } from "./shellStore";
import styles from "./Shell.module.css";

function sfx(bus: Bus, name: SfxName): void {
  bus.emit("sfx", { name });
}

const TIER_LABEL = { gold: "Grande potência (1–10)", silver: "Potência (11–32)", bronze: "Reino menor (33+)" } as const;

/** Flag + rank in its tier frame. Click opens the Ranking window. */
export function RankBadge({ bus }: { bus: Bus }) {
  const shell = useMemo(() => attachShell(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useShell(shell);
  useCrownData(crown);
  useSimWorld(hud);
  const player = crown.player;
  if (!player) return null;
  const p = hud.polity(player);
  const rank = shell.myRank || shell.rankOf(player)?.rank || 0;
  const tier = rank ? tierOf(rank) : "bronze";
  return (
    <Tip
      title={rank ? `${rank}º no Ranking de potências` : "Ranking de potências"}
      text={rank ? `${TIER_LABEL[tier]}. Clique para ver o [[ranking]].` : "A pontuação sai no começo do mês. Clique para ver o [[ranking]]."}
      style={{ display: "inline-flex", position: "relative", zIndex: 3, pointerEvents: "auto" }}
    >
    <button
      type="button"
      className={styles.rankBadge}
      data-tier={rank ? tier : undefined}
      aria-label={rank ? `Ranking de potências: ${rank}º lugar. Abrir o Ranking` : "Abrir o Ranking de potências"}
      onClick={(e) => {
        e.stopPropagation();
        haptic(8);
        sfx(bus, shell.window === "ranking" ? "close" : "open");
        shell.toggle("ranking");
      }}
    >
      <span className={styles.rankFlag}>{p ? <Flag spec={p.flag} size={26} animated /> : <span className={styles.unknownFlag}>?</span>}</span>
      <span className={styles.rankNum}>{rank ? rank : "–"}</span>
    </button>
    </Tip>
  );
}

/* ------------------------------------------------------------------ glyphs (gold line, 24×24) */

const G = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

function LumeGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path d="M0 -10 C4 -4 7 -1 7 3 C7 7 4 10 0 10 C-4 10 -7 7 -7 3 C-7 -1 -4 -4 0 -10 Z" fill="#f6d98a" stroke="#a87522" strokeWidth={1} />
      <path d="M0 -2 C2 1 3 3 3 5 C3 7 1.6 8 0 8 C-1.6 8 -3 7 -3 5 C-3 3 -2 1 0 -2 Z" fill="#fff6dc" />
    </svg>
  );
}
function ResearchGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <circle cx={0} cy={-8} r={2.6} {...G} />
      <circle cx={-7} cy={6} r={2.6} {...G} />
      <circle cx={7} cy={6} r={2.6} {...G} />
      <circle cx={0} cy={0} r={2.2} fill="currentColor" />
      <path d="M0 -5.4 L0 -2.2 M-1.6 1.4 L-5.2 4.4 M1.6 1.4 L5.2 4.4" {...G} />
    </svg>
  );
}
function LedgerGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path d="M-8 -9 L6 -9 Q8 -9 8 -7 L8 9 L-6 9 Q-8 9 -8 7 Z" {...G} />
      <path d="M-4 -4 L4 -4 M-4 0 L4 0 M-4 4 L1 4" {...G} strokeWidth={1.3} />
      <circle cx={5} cy={5} r={3} fill="#f6d98a" stroke="#a87522" strokeWidth={0.9} />
    </svg>
  );
}
function DiploGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path d="M-10 -1 L-5 -6 L-1 -3 L3 -6 L10 -1 L4 5 Q2 7 0 5 L-4 1" {...G} />
      <path d="M-10 -1 L-4 5 Q-2 7 0 5" {...G} />
      <path d="M-1 -3 L-4 0 Q-3 2 -1 1 L2 -1" {...G} strokeWidth={1.3} />
    </svg>
  );
}
function RankGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path d="M-9 9 L-9 2 L-3 2 L-3 9 M-3 9 L-3 -4 L3 -4 L3 9 M3 9 L3 0 L9 0 L9 9 Z" {...G} />
      <path d="M0 -10 L1.3 -7.4 L4 -7 L2 -5.2 L2.5 -2.6 L0 -3.9 L-2.5 -2.6 L-2 -5.2 L-4 -7 L-1.3 -7.4 Z" fill="#f6d98a" stroke="#a87522" strokeWidth={0.7} />
    </svg>
  );
}
function CodexGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>
      <path d="M0 -6 Q-5 -9 -10 -7 L-10 8 Q-5 6 0 9 Q5 6 10 8 L10 -7 Q5 -9 0 -6 Z" {...G} />
      <path d="M0 -6 L0 9" {...G} strokeWidth={1.2} />
      <path d="M-7 -3 Q-4 -4 -2.5 -3 M-7 1 Q-4 0 -2.5 1 M2.5 -3 Q4 -4 7 -3 M2.5 1 Q4 0 7 1" {...G} strokeWidth={1} />
    </svg>
  );
}

function SaveGlyph() {
  return (
    <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
      <path d="M-8 -9 L5 -9 L9 -5 L9 9 L-8 9 Z" {...G} />
      <path d="M-4 -9 L-4 -3 L4 -3 L4 -9 M-4 9 L-4 3 L5 3 L5 9" {...G} strokeWidth={1.3} />
    </svg>
  );
}

interface BtnProps {
  label: string;
  hint: string;
  active: boolean;
  badge?: ReactNode;
  onClick: () => void;
  children: ReactNode;
  delay: number;
  small?: boolean;
}

function ShellBtn({ label, hint, active, badge, onClick, children, delay, small }: BtnProps) {
  return (
    <Tip title={label} text={hint} style={{ display: "inline-flex", pointerEvents: "auto" }}>
    <button
      type="button"
      className={styles.shellBtn}
      aria-label={label}
      aria-pressed={active}
      data-active={active || undefined}
      data-small={small || undefined}
      style={{ animationDelay: `${delay}ms` }}
      onClick={(e) => {
        e.stopPropagation();
        haptic(8);
        onClick();
      }}
    >
      {children}
      {badge}
    </button>
    </Tip>
  );
}

/** The button row under the realm card. */
export default function ShellBar({ bus }: { bus: Bus }) {
  const shell = useMemo(() => attachShell(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const econ = useMemo(() => attachEcon(bus), [bus]);
  useShell(shell);
  useCrownView(crown);
  useCrownData(crown);
  useEcon(econ);
  const codex = useCodex();
  // The notice icon row runs along this bar's line, from its right end to the right column: publish where.
  const barRef = useRef<HTMLDivElement>(null);
  const hasPlayer = crown.player !== 0;
  useEffect(() => {
    const el = barRef.current;
    const root = document.documentElement;
    if (!el) return;
    const put = () => {
      const r = el.getBoundingClientRect();
      root.style.setProperty("--shell-bar-right", `${Math.ceil(r.right)}px`);
      root.style.setProperty("--shell-bar-top", `${Math.round(r.top)}px`);
    };
    put();
    const ro = new ResizeObserver(put);
    ro.observe(el);
    window.addEventListener("resize", put);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", put);
      root.style.removeProperty("--shell-bar-right");
      root.style.removeProperty("--shell-bar-top");
    };
  }, [hasPlayer]);
  if (!crown.player) return null;
  const lume = Math.floor(crown.data.realm?.lume ?? 0);
  const win = shell.window;
  const toggle = (w: ShellWindow) => {
    sfx(bus, win === w ? "close" : "open");
    if (win !== w) {
      crown.setLumeOpen(false);
      crown.setWarsOpen(false);
    }
    shell.toggle(w);
  };
  return (
    <div ref={barRef} className={styles.shellBar} role="toolbar" aria-label="Painéis do reino">
      <ShellBtn
        label="Lume"
        hint="[[lume|Lume]]: Profecia, Rei-Nume, Heróis e Relicários."
        active={crown.lumeOpen}
        delay={0}
        badge={<span className={styles.btnNum}>{lume}</span>}
        onClick={() => {
          sfx(bus, crown.lumeOpen ? "close" : "lumeGain");
          if (!crown.lumeOpen) {
            bus.emit("civSelect", { polityId: 0 });
            crown.setWarsOpen(false);
            shell.close();
          }
          crown.setLumeOpen(!crown.lumeOpen);
        }}
      >
        <LumeGlyph />
      </ShellBtn>
      <ShellBtn label="Pesquisa" hint="A árvore de [[pesquisa|Ideias]]: escolha o que o reino estuda." active={win === "research"} delay={50} onClick={() => toggle("research")}>
        <ResearchGlyph />
      </ShellBtn>
      <ShellBtn
        label="Livro de Contas"
        hint="Tesouro, [[orcamento|orçamento por setor]], impostos e comércio."
        active={econ.open}
        delay={100}
        onClick={() => {
          sfx(bus, econ.open ? "close" : "open");
          econ.setOpen(!econ.open);
        }}
      >
        <LedgerGlyph />
      </ShellBtn>
      <ShellBtn label="Diplomacia" hint="[[diplomacia|Relações, tratados e alianças]] com os reinos conhecidos." active={win === "diplomacy"} delay={150} onClick={() => toggle("diplomacy")}>
        <DiploGlyph />
      </ShellBtn>
      <ShellBtn label="Ranking" hint="O [[ranking|Ranking de potências]]: ouro 1–10, prata 11–32, bronze 33+." active={win === "ranking"} delay={200} onClick={() => toggle("ranking")}>
        <RankGlyph />
      </ShellBtn>
      <ShellBtn
        label="Enciclopédia"
        hint="Todos os termos do jogo e o Tutorial."
        active={codex.open}
        delay={250}
        onClick={() => {
          sfx(bus, getCodex().open ? "close" : "open");
          toggleEncyclopedia();
        }}
      >
        <CodexGlyph />
      </ShellBtn>
      <span className={styles.shellSep} aria-hidden />
      <ShellBtn label="Salvar e carregar" hint="Salvar o mundo num espaço ou carregar outro." active={win === "save"} delay={300} onClick={() => toggle("save")} small>
        <SaveGlyph />
      </ShellBtn>
    </div>
  );
}
