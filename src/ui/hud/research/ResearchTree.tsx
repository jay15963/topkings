"use client";

/**
 * Research tree (ui-windows, GDD §6c "Pesquisa"): a large card with every Idea as a node, laid out in
 * columns by prerequisite depth, ink lines from each prerequisite, and the state of each node: known
 * (gold leaf), being researched (progress ring + pulse), available (bright, click to research), locked
 * (faded, lists what it needs). The spread bonus (up to +75% from neighbours) shows as a green badge.
 * The header shows points per month, the current research and its months left.
 */
import { useState } from "react";
import type { Bus } from "@/game/core/bus";
import { IDEAS, IDEA_KIND_LABEL, type IdeaDef } from "@/game/sim/ideas/catalog";
import { POLITY_STAGES, POLITY_STAGE_LABEL } from "@/game/sim/types";
import { CHIEFDOM_POP, KINGDOM_POP } from "@/game/sim/society/tuning";
import type { CrownStore } from "../crown/crownStore";
import { Term, Tip } from "../codex/Tip";
import { M5Store, useM5 } from "../diplo/m5View";
import styles from "./Research.module.css";

const COL_W = 200;
const ROW_H = 62;
const NODE_W = 172;
const NODE_H = 50;

interface Laid {
  d: IdeaDef;
  col: number;
  row: number;
}

function layout(): { nodes: Laid[]; cols: number; rows: number } {
  const depth = new Map<number, number>();
  const dep = (i: number, seen = 0): number => {
    const c = depth.get(i);
    if (c !== undefined) return c;
    if (seen > 40) return 0;
    const v = IDEAS[i].needs.length ? 1 + Math.max(...IDEAS[i].needs.map((n) => dep(n, seen + 1))) : 0;
    depth.set(i, v);
    return v;
  };
  const byCol: IdeaDef[][] = [];
  for (const d of IDEAS) (byCol[dep(d.index)] ??= []).push(d);
  const nodes: Laid[] = [];
  const rowOf = new Map<number, number>();
  byCol.forEach((list, col) => {
    // Order a column by the mean row of its prerequisites (fewer crossing lines), then by era.
    const key = (d: IdeaDef) => (d.needs.length ? d.needs.reduce((a, n) => a + (rowOf.get(n) ?? 0), 0) / d.needs.length : -d.fromYearAS / 1000);
    list.sort((a, b) => key(a) - key(b) || b.fromYearAS - a.fromYearAS);
    list.forEach((d, row) => {
      rowOf.set(d.index, row);
      nodes.push({ d, col, row });
    });
  });
  return { nodes, cols: byCol.length, rows: Math.max(...byCol.map((l) => l?.length ?? 0)) };
}

let LAYOUT: ReturnType<typeof layout> | null = null;

const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

/** Pt-BR reason an Idea is closed beyond its prerequisites (research has no year gate). */
function lockReason(d: IdeaDef, blocked: "stage" | "lume" | "lean" | undefined): { short: string; tip: string } | null {
  if (blocked === "lume") return { short: "Lume", tip: "Escola do Lume: o reino precisa ter Lume guardado para pesquisá-la." };
  if (blocked === "lean") return { short: "outra inclinação", tip: "O reino pende às Escolas do Lume: os engenhos ficam fechados enquanto a inclinação passar de 30%." };
  if (blocked === "stage") {
    const st = POLITY_STAGES[Math.max(0, Math.min(POLITY_STAGES.length - 1, d.minStage))];
    const how =
      st === "chiefdom"
        ? `O povo vira Chefia ao somar ${(CHIEFDOM_POP / 1000).toFixed(0)} mil pessoas.`
        : st === "kingdom"
          ? `O povo vira Reino ao somar ${(KINGDOM_POP / 1000).toFixed(0)} mil pessoas, com capital Vila e escrita.`
          : st === "tribe"
            ? "O bando vira Tribo ao se fixar numa aldeia."
            : "O reino vira Império ao crescer muito além de um Reino.";
    return { short: POLITY_STAGE_LABEL[st], tip: `Exige o porte de ${POLITY_STAGE_LABEL[st]}. ${how} Não depende do ano: só do porte do povo.` };
  }
  return null;
}

export default function ResearchTree({ bus, crown, m5 }: { bus: Bus; crown: CrownStore; m5: M5Store }) {
  useM5(m5);
  const lay = (LAYOUT ??= layout());
  const [hover, setHover] = useState(-1);
  if (!m5.researchOpen) return null;
  const r = m5.research;
  const pid = crown.player;
  const known = new Set(r?.known ?? []);
  const avail = new Set(r?.available ?? []);
  const cur = r?.current ?? -1;
  const pos = new Map(lay.nodes.map((n) => [n.d.index, n]));
  const W = lay.cols * COL_W;
  const H = lay.rows * ROW_H + 8;
  const monthsLeft = r && cur >= 0 && r.perMonth > 0 ? Math.ceil((r.cost - r.progress) / r.perMonth) : -1;

  const pick = (i: number) => {
    if (!pid || known.has(i) || !avail.has(i)) {
      bus.emit("sfx", { name: "orderRejected" });
      return;
    }
    void crown.submit(M5Store.order({ kind: "research", polityId: pid, idea: i }), "stamp");
  };
  const lit = (i: number) => hover >= 0 && (i === hover || IDEAS[hover].needs.includes(i));

  return (
    <div className={styles.backdrop} onPointerDown={(e) => e.target === e.currentTarget && m5.openResearch(false)}>
      <section className={styles.card} role="dialog" aria-label="Árvore de pesquisa">
        <header className={styles.head}>
          <div>
            <span className={styles.kicker}>Escola do reino</span>
            <h2>Pesquisa</h2>
            <span className={styles.muted}>
              Pesquise qualquer Ideia cujos pré-requisitos o reino já tenha. Ideias que chegam pelos vizinhos rendem mais (<Term id="difusao">difusão</Term>).
            </span>
          </div>
          <div className={styles.stats}>
            <Tip term="pesquisa">
              <span className={styles.stat}>
                <small>Pontos por mês</small>
                <b>{r ? r.perMonth.toFixed(1) : "—"}</b>
                <i>Letrados, Instrução e orçamento de educação</i>
              </span>
            </Tip>
            <span className={styles.stat} data-current>
              <small>Pesquisando</small>
              <b>{cur >= 0 ? IDEAS[cur]?.name : "Nada"}</b>
              {cur < 0 && r && (r.banked ?? 0) > 0 && (
                <i data-bank>{(r.banked ?? 0).toFixed(1)} pontos guardados: entram na próxima Ideia que você escolher</i>
              )}
              {cur >= 0 && r && (
                <>
                  <span className={styles.bar}>
                    <i style={{ width: `${Math.min(100, (r.progress / r.cost) * 100)}%` }} />
                  </span>
                  <i>
                    {Math.floor(r.progress)}/{Math.ceil(r.cost)} · {monthsLeft >= 0 ? `${monthsLeft} ${monthsLeft === 1 ? "mês" : "meses"}` : "parada"}
                    {r.next !== undefined && r.next >= 0 ? ` · depois ${IDEAS[r.next]?.name}` : ""}
                  </i>
                </>
              )}
            </span>
          </div>
          <button type="button" className={styles.close} aria-label="Fechar (Esc)" onClick={() => m5.openResearch(false)}>
            ✕
          </button>
        </header>
        {!r && <p className={styles.wait}>A escola ainda não abriu: o reino precisa de uma dinastia e de letrados.</p>}
        <div className={styles.scroll}>
          <div className={styles.canvas} style={{ width: W, height: H }}>
            <svg className={styles.edges} width={W} height={H} aria-hidden>
              {lay.nodes.flatMap((n) =>
                n.d.needs.map((need) => {
                  const a = pos.get(need);
                  if (!a) return null;
                  const x1 = a.col * COL_W + NODE_W + 8;
                  const y1 = a.row * ROW_H + 4 + NODE_H / 2;
                  const x2 = n.col * COL_W + 8;
                  const y2 = n.row * ROW_H + 4 + NODE_H / 2;
                  const mx = (x1 + x2) / 2;
                  const done = known.has(need);
                  return (
                    <path
                      key={`${need}-${n.d.index}`}
                      d={`M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`}
                      className={styles.edge}
                      data-done={done || undefined}
                      data-lit={lit(need) && n.d.index === hover ? true : undefined}
                    />
                  );
                }),
              )}
            </svg>
            {lay.nodes.map((n, k) => {
              const i = n.d.index;
              const state = known.has(i) ? "known" : i === cur ? "current" : avail.has(i) ? "available" : "locked";
              const rawBonus = r?.spreadBonus[i] ?? 0;
              const bonus = rawBonus > 1.5 ? rawBonus / 100 : rawBonus;
              const missing = n.d.needs.filter((x) => !known.has(x)).map((x) => IDEAS[x].name);
              const why = state === "locked" ? lockReason(n.d, r?.blocked?.[i]) : null;
              const tip = `${IDEA_KIND_LABEL[n.d.kind]}. ${n.d.blurb}${missing.length && state === "locked" ? ` Precisa de: ${missing.join(", ")}.` : ""}${why ? ` ${why.tip}` : ""}${bonus > 0 ? ` Vizinhos já a conhecem: +${Math.round(bonus * 100)}% de pesquisa nela.` : ""}`;
              return (
                <Tip key={i} text={tip}>
                  <button
                    type="button"
                    className={styles.node}
                    data-state={state}
                    data-kind={n.d.kind}
                    style={{ left: n.col * COL_W + 8, top: n.row * ROW_H + 4, width: NODE_W, height: NODE_H, ["--c" as string]: hex(n.d.color), animationDelay: `${0.015 * k}s` }}
                    onPointerEnter={() => setHover(i)}
                    onPointerLeave={() => setHover(-1)}
                    onClick={() => pick(i)}
                    aria-label={`${n.d.name}: ${state === "known" ? "conhecida" : state === "current" ? "em pesquisa" : state === "available" ? "disponível" : "bloqueada"}`}
                  >
                    <span className={styles.seal} />
                    <span className={styles.nodeText}>
                      <b>{n.d.name}</b>
                      <small>{state === "known" ? "Conhecida" : state === "current" ? "Pesquisando…" : state === "available" ? "Disponível" : `Requer ${[...missing.slice(0, 2), ...(why ? [why.short] : [])].join(", ") || "estágio maior"}`}</small>
                    </span>
                    {bonus > 0 && state !== "known" && <span className={styles.bonus}>+{Math.round(bonus * 100)}%</span>}
                    {state === "current" && r && (
                      <svg className={styles.ring} viewBox="0 0 20 20" width="20" height="20" aria-hidden>
                        <circle cx="10" cy="10" r="8" />
                        <circle cx="10" cy="10" r="8" data-fill style={{ strokeDasharray: `${(r.progress / r.cost) * 50.3} 60` }} />
                      </svg>
                    )}
                  </button>
                </Tip>
              );
            })}
          </div>
        </div>
        <footer className={styles.legend}>
          <span data-state="known">Conhecida</span>
          <span data-state="current">Em pesquisa</span>
          <span data-state="available">Disponível (clique)</span>
          <span data-state="locked">Bloqueada</span>
          <span className={styles.bonusKey}>+N% bônus de difusão (até 75%)</span>
        </footer>
      </section>
    </div>
  );
}
