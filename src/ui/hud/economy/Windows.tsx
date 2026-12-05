"use client";

/**
 * Detail windows (ui-econ, Paradox-style drill-down): floating parchment folios stacked on top of
 * the ledger / city card, up to three at once, newest in front, Esc closes the topmost.
 *  - Good: price history (range 10/50/120 months) and the price in every Feira, production ×
 *    consumption history, producers / consumers (cities and their lots), the per-good tax slider,
 *    the largest trade flows and a shortcut to propose a treaty for it.
 *  - Building: the catalog's method comparison table (inputs, outputs, workers, tools, estimated
 *    profit per level at current Feira prices and wages), with the Idea locks; from a lot it can
 *    switch the method.
 *  - Feira: two pages — Estoque (the national stock table, summed over the towns of this Feira; a
 *    foreign Feira shows its store with supply/demand when the sim sends it) and Mercado (all 30
 *    prices with trend, supply × demand scatter with the balance diagonal, and the table).
 * Everything reads the EconStore and the sim catalog (src/game/sim/economy/catalog.ts).
 */
import NavyHud from "../navy/NavyHud";
import { useMemo, useState } from "react";
import { BUILDINGS, DEPOSIT_GOOD, methodsMaskFor } from "@/game/sim/economy/catalog";
import { GOOD, GOOD_COUNT, GOOD_GROUP_LABEL, GOOD_TAX_MAX, GOOD_TAX_MIN, STRATUM_LABEL, type BuildingDef, type EconSnapshot, type MethodDef } from "@/game/sim/economy/types";
import { yearASFromDay } from "@/game/time/calendar";
import { fmtYear } from "../simHud";
import { LineChart, PairBars, Sparkline, type Series } from "./charts";
import GoodIcon from "./GoodIcon";
import { GOODS_UI, KIND_COLOR, KIND_LABEL, buildCostLabel, fmtMoney, fmtNum, ideaLabel } from "./meta";
import { HISTORY_RANGES, econSfx, type EconStore, type EconWindow, type FeiraPage } from "./econStore";
import { StockTable, feiraTrend, sumTowns } from "./StockView";
import styles from "./Economy.module.css";
import { attachM5 } from "../diplo/m5View";
import { attachSimHud } from "../simHud";
import { Tip } from "../codex/Tip";
import CountUp from "./CountUp";
import type { CityEconView, FeiraView, TeiaNodeView } from "@/game/sim/economy/types";

// ------------------------------------------------------------------ shared helpers

/** [start, n] of the last `range` months of history. */
export function histWindow(store: EconStore): [number, number] {
  const n = store.history?.n ?? 0;
  const k = Math.min(n, store.range);
  return [n - k, k];
}

/** Per-good series out of a row-major n × GOOD_COUNT history array, last `range` months. */
export function goodHist(store: EconStore, arr: Float32Array | undefined, good: number): Float32Array {
  const [s0, k] = histWindow(store);
  const out = new Float32Array(k);
  if (!arr) return out;
  for (let i = 0; i < k; i++) out[i] = arr[(s0 + i) * GOOD_COUNT + good] ?? 0;
  return out;
}

export function histLabel(store: EconStore): (i: number) => string {
  const h = store.history;
  const [s0] = histWindow(store);
  return (i: number) => (h ? `${fmtYear(yearASFromDay(h.day[s0 + i]))} · mês ${(Math.floor(h.day[s0 + i] / 30) % 12) + 1}` : "");
}

/** Range picker shown on every chart card: 10 / 50 / 120 months. */
export function RangePicker({ store }: { store: EconStore }) {
  return (
    <div className={styles.rangePick} role="group" aria-label="Período do gráfico">
      {HISTORY_RANGES.map((m) => (
        <button type="button" key={m} aria-pressed={store.range === m} onClick={() => store.setRange(m)}>
          {m === 120 ? "10 anos" : `${m} meses`}
        </button>
      ))}
    </div>
  );
}

const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

function priceOf(s: EconSnapshot, feira: number, g: number): number {
  const f = s.feiras.find((x) => x.id === feira) ?? s.feiras[0];
  return f ? f.price[g] : GOODS_UI[g].basePrice;
}

/** Per-level monthly margin of a method at the given prices / wages (mirrors production.methodMargin). */
export function methodMarginUi(md: MethodDef, price: (g: number) => number, wage: readonly number[], depositGood = -1): { revenue: number; inputs: number; wages: number; profit: number } {
  let revenue = 0;
  for (const o of md.outputs) {
    const g = o.good === DEPOSIT_GOOD ? depositGood : o.good;
    if (g >= 0) revenue += o.qty * price(g);
  }
  let inputs = md.tools * price(GOOD.ferramentas);
  for (const i of md.inputs) {
    let p = price(i.good);
    if (i.alt) for (const a of i.alt) p = Math.min(p, price(a));
    inputs += i.qty * p;
  }
  let wages = 0;
  for (let k = 0; k < 3; k++) wages += (md.workers[k] / 1000) * (wage[k] ?? 0);
  return { revenue, inputs, wages, profit: revenue - inputs - wages };
}

function ioList(list: { good: number; qty: number; alt?: number[] }[], depositGood = -1) {
  if (!list.length) return <span className={styles.muted}>—</span>;
  return (
    <span className={styles.ioList}>
      {list.map((x, i) => {
        const g = x.good === DEPOSIT_GOOD ? depositGood : x.good;
        return (
          <span key={i} title={g >= 0 ? GOODS_UI[g].name + (x.alt?.length ? ` (ou ${x.alt.map((a) => GOODS_UI[a].name.toLowerCase()).join(", ")})` : "") : "minério da jazida"}>
            {g >= 0 ? <GoodIcon good={g} size={16} /> : <i className={styles.oreDot} />}
            {fmtNum(x.qty, x.qty < 10 ? 1 : 0)}
          </span>
        );
      })}
    </span>
  );
}

// ------------------------------------------------------------------ root

/** M5 Passada B: the naval HUD (fleet card, map picks, city opener) rides with the economy windows. */
export default function EconWindows({ store }: { store: EconStore }) {
  return (
    <>
      <NavyHud bus={store.bus} />
      <EconFolios store={store} />
    </>
  );
}

function EconFolios({ store }: { store: EconStore }) {
  const s = store.snap;
  if (!s || !store.windows.length) return null;
  return (
    <div className={styles.windowLayer}>
      {store.windows.map((w, i) => (
        <section
          key={`${w.kind}-${w.id}`}
          className={styles.folio}
          data-front={i === store.windows.length - 1}
          style={{ ["--stack" as string]: store.windows.length - 1 - i }}
          role="dialog"
          aria-label="Detalhe"
          onPointerDown={() => i !== store.windows.length - 1 && store.openWindow(w)}
        >
          <button type="button" className={styles.closeBtn} aria-label="Fechar (Esc)" title="Fechar (Esc)" onClick={() => store.closeWindow(w)}>
            ✕
          </button>
          {w.kind === "good" && <GoodWindow store={store} s={s} g={w.id} />}
          {w.kind === "building" && <BuildingWindow store={store} s={s} w={w} />}
          {w.kind === "feira" && <FeiraWindow store={store} s={s} id={w.id} view={w.view} />}
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Good

function GoodWindow({ store, s, g }: { store: EconStore; s: EconSnapshot; g: number }) {
  const gd = GOODS_UI[g];
  const price = priceOf(s, store.feira, g);
  const ps = goodHist(store, store.history?.price, g);
  const pr = goodHist(store, store.history?.produced, g);
  const co = goodHist(store, store.history?.consumed, g);
  const st = goodHist(store, store.history?.stock, g);
  const xl = histLabel(store);
  const rate = s.taxes ? s.taxes.goodRate[g] : 0;
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? rate;
  // Producers / consumers: cities, and which lots make or use the good.
  const cityRows = store.cities
    .map((c) => ({ c, p: c.produced[g], u: c.consumed[g] }))
    .filter((r) => r.p > 0.05 || r.u > 0.05);
  const producers = [...cityRows].sort((a, b) => b.p - a.p).filter((r) => r.p > 0.05).slice(0, 6);
  const consumers = [...cityRows].sort((a, b) => b.u - a.u).filter((r) => r.u > 0.05).slice(0, 6);
  const makers = useMemo(() => BUILDINGS.filter((b) => b.methods.some((m) => m.outputs.some((o) => o.good === g) || (o_any(m) && depositMayGive(b, g)))), [g]);
  const users = useMemo(() => BUILDINGS.filter((b) => b.methods.some((m) => m.inputs.some((i) => i.good === g || i.alt?.includes(g)) || (g === GOOD.ferramentas && m.tools > 0))), [g]);
  const flows = s.flows.filter((f) => f.good === g).sort((a, b) => b.qty - a.qty).slice(0, 6);
  const treaties = s.treaties.filter((t) => t.terms.good === g && t.state === "active");
  return (
    <>
      <header className={styles.folioHead}>
        <GoodIcon good={g} size={52} />
        <div>
          <span className={styles.ledgerKicker}>{GOOD_GROUP_LABEL[gd.group]} · bem</span>
          <h2>{gd.name}</h2>
          <span className={styles.muted}>
            {fmtNum(price, 2)} moedas na Feira · base {fmtNum(gd.basePrice, 1)} ·{" "}
            <b className={price > gd.basePrice * 1.3 ? styles.bad : price < gd.basePrice * 0.77 ? styles.good : undefined}>{fmtNum((price / gd.basePrice) * 100)}% da base</b>
          </span>
        </div>
        <RangePicker store={store} />
      </header>
      <div className={styles.folioBody}>
        <div className={styles.folioCol}>
          <h4>Preço</h4>
          <LineChart series={[{ label: "Preço (Feira da capital)", color: "#8a5a1c", values: ps }, { label: "Preço base", color: "#b8a77f", values: new Float32Array(ps.length).fill(gd.basePrice) }]} height={130} fmt={(v) => fmtNum(v, 2)} xLabel={xl} zero={false} />
          {knownFeiras(store, s).length > 0 && (
            <>
              <h4>Em cada Feira</h4>
              <PairBars
                rows={knownFeiras(store, s).map((f) => ({ key: f.id, label: <span>{f.name} · {realmShort(store, f.polityId, s.polityId)} · sobra {fmtNum(Math.max(0, f.supply[g] - f.demand[g]), 1)}/mês ›</span>, a: f.price[g], b: gd.basePrice, color: hex(f.color) }))}
                onPick={(id) => store.openWindow({ kind: "feira", id })}
                fmt={(v) => fmtNum(v, 2)}
              />
            </>
          )}
          <h4>Produção, consumo e estoque do reino</h4>
          <LineChart
            series={[
              { label: "Produzido", color: "#5d8a3a", values: pr },
              { label: "Consumido", color: "#a8321e", values: co },
              { label: "Estoque", color: "#5d7fa3", values: st },
            ]}
            height={130}
            xLabel={xl}
          />
        </div>
        <div className={styles.folioCol}>
          <h4>Imposto sobre o bem</h4>
          <div className={styles.taxRow}>
            <input
              type="range"
              min={GOOD_TAX_MIN}
              max={GOOD_TAX_MAX}
              step={25}
              value={shown}
              aria-label={`Imposto sobre ${gd.name}`}
              onChange={(e) => setDraft(Number(e.target.value))}
              onPointerUp={() => {
                if (draft === null || draft === rate) return setDraft(null);
                void store.order({ kind: "setGoodTax", polityId: s.polityId, good: g, rate: draft }, draft < 0 ? "coins" : "tick").then(() => setDraft(null));
              }}
              onKeyUp={(e) => {
                if (draft !== null && draft !== rate && (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End"))
                  void store.order({ kind: "setGoodTax", polityId: s.polityId, good: g, rate: draft }, draft < 0 ? "coins" : "tick").then(() => setDraft(null));
              }}
            />
            <b className={shown < 0 ? styles.good : shown > 0 ? styles.bad : undefined}>{shown > 0 ? "+" : ""}{shown}%</b>
          </div>
          <p className={styles.muted}>{shown < 0 ? "Negativo = subsídio: o Tesouro paga parte do preço." : shown > 0 ? "Cobrado nas vendas dentro do reino." : "Sem imposto nem subsídio."}</p>
          <div className={styles.twoLists}>
            <div>
              <h4>Quem produz</h4>
              {producers.length === 0 && <p className={styles.muted}>Nenhuma cidade do reino.</p>}
              {producers.map((r) => (
                <button type="button" key={r.c.settlementId} className={styles.listRow} onClick={() => store.setCity(r.c.settlementId)}>
                  <span>{r.c.name}</span>
                  <b className={styles.good}>+{fmtNum(r.p, 1)}</b>
                </button>
              ))}
              <div className={styles.chips}>
                {makers.slice(0, 6).map((b) => (
                  <button type="button" key={b.id} className={styles.chip} style={{ ["--k" as string]: KIND_COLOR[b.kind] }} onClick={() => store.openWindow({ kind: "building", id: b.id })}>{b.name}</button>
                ))}
              </div>
            </div>
            <div>
              <h4>Quem consome</h4>
              {consumers.length === 0 && <p className={styles.muted}>Nenhuma cidade do reino.</p>}
              {consumers.map((r) => (
                <button type="button" key={r.c.settlementId} className={styles.listRow} onClick={() => store.setCity(r.c.settlementId)}>
                  <span>{r.c.name}</span>
                  <b className={styles.bad}>−{fmtNum(r.u, 1)}</b>
                </button>
              ))}
              <div className={styles.chips}>
                {users.slice(0, 6).map((b) => (
                  <button type="button" key={b.id} className={styles.chip} style={{ ["--k" as string]: KIND_COLOR[b.kind] }} onClick={() => store.openWindow({ kind: "building", id: b.id })}>{b.name}</button>
                ))}
              </div>
            </div>
          </div>
          <h4>Maiores fluxos</h4>
          {flows.length === 0 && treaties.length === 0 && <p className={styles.muted}>Nenhuma caravana leva {gd.name.toLowerCase()} agora.</p>}
          {flows.map((f, i) => (
            <div key={i} className={styles.flowRow} data-blocked={f.blocked}>
              <span className={styles.flowKind}>{FLOW_LABEL[f.kind]}</span>
              <span>{fmtNum(f.qty, 1)}/mês</span>
              {f.blocked && <b className={styles.bad}>rota fechada</b>}
            </div>
          ))}
          {treaties.map((t) => (
            <div key={t.id} className={styles.flowRow}>
              <span className={styles.flowKind}>tratado</span>
              <span>{t.fromId === s.polityId ? t.toName : t.fromName} · {fmtNum(t.terms.qty, 1)}/mês a {fmtNum(t.terms.price, 2)}</span>
            </div>
          ))}
          <button type="button" className={styles.goldBtn} onClick={() => store.setPropose(true, g)}>Propor tratado de {gd.name.toLowerCase()}</button>
        </div>
      </div>
    </>
  );
}

const FLOW_LABEL = { terra: "caravana", rio: "barco de rio", mar: "navio", tratado: "tratado" } as const;
function o_any(m: MethodDef): boolean {
  return m.outputs.some((o) => o.good === DEPOSIT_GOOD);
}
function depositMayGive(b: BuildingDef, g: number): boolean {
  return b.source?.type === "deposit" && b.source.goods.includes(g);
}

// ------------------------------------------------------------------ Building

function BuildingWindow({ store, s, w }: { store: EconStore; s: EconSnapshot; w: Extract<EconWindow, { kind: "building" }> }) {
  const b = BUILDINGS[w.id];
  const city = w.settlementId ? store.cities.find((c) => c.settlementId === w.settlementId) : undefined;
  const lot = city && w.lot !== undefined ? city.lots[w.lot] : undefined;
  const depGood = lot && lot.depositId >= 0 ? (store.deposits.find((d) => d.id === lot.depositId)?.good ?? -1) : -1;
  const feira = city ? city.feira : store.feira;
  const wage = city ? city.wage : avgWage(store);
  const mask = lot ? lot.methodsMask : maskFromCities(store, b.id);
  const rows = b.methods.map((m, i) => ({ m, i, mg: methodMarginUi(m, (g) => priceOf(s, feira, g), wage, depGood), unlocked: !!(mask & (1 << i)) }));
  const best = rows.reduce((a, r) => (r.unlocked && r.mg.profit > a ? r.mg.profit : a), -Infinity);
  if (!b) return null;
  const idea = ideaLabel(b.idea);
  return (
    <>
      <header className={styles.folioHead}>
        <span className={styles.kindBadge} style={{ ["--k" as string]: KIND_COLOR[b.kind] }}>{KIND_LABEL[b.kind]}</span>
        <div>
          <span className={styles.ledgerKicker}>{city ? `${city.name} · lote ${(w.lot ?? 0) + 1}` : "prédio"}{idea ? ` · requer ${idea.name}` : ""}</span>
          <h2>{b.name}</h2>
          <span className={styles.muted}>
            até nível {b.maxLevel} · custo {buildCostLabel(b)}
            {b.coastal ? " · só no litoral" : ""}
          </span>
        </div>
      </header>
      <div className={styles.folioBody} data-single>
        <table className={`${styles.table} ${styles.methodTable}`}>
          <thead>
            <tr>
              <th>Método</th>
              <th>Ideia</th>
              <th>Insumos</th>
              <th>Produtos</th>
              <th title="Por nível: camponeses · artesãos · letrados">Trabalhadores</th>
              <th>Ferramentas</th>
              <th title="Por nível e por mês, a preços da Feira e salários atuais">Lucro/nível</th>
              {lot && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ m, i, mg, unlocked }) => {
              const il = ideaLabel(m.idea);
              const active = lot?.method === i;
              return (
                <tr key={m.key} data-locked={!unlocked} data-active={active}>
                  <td>
                    <b>{m.name}</b>
                    <small className={styles.blurb}>{m.blurb}</small>
                  </td>
                  <td>{il ? <span className={styles.ideaSeal} style={{ borderColor: il.color }}>{unlocked ? "✓ " : "🔒 "}{il.name}</span> : <span className={styles.muted}>sempre</span>}</td>
                  <td>{ioList(m.inputs)}</td>
                  <td>{m.institution ? <span className={styles.muted}>{instLabel(m)}</span> : ioList(m.outputs, depGood)}</td>
                  <td className={styles.num}>{m.workers.map((x, k) => <span key={k} title={STRATUM_LABEL[k]} className={styles.wk} data-k={k}>{x}</span>)}</td>
                  <td className={styles.num}>{m.tools ? fmtNum(m.tools, 1) : "—"}</td>
                  <td className={styles.num}>
                    <span className={styles.profitBar} data-best={unlocked && mg.profit === best}>
                      <i style={{ width: `${Math.min(100, (Math.abs(mg.profit) / Math.max(1, ...rows.map((r) => Math.abs(r.mg.profit)))) * 100)}%`, background: mg.profit >= 0 ? "#5d8a3a" : "#a8321e" }} />
                      <b className={mg.profit >= 0 ? styles.good : styles.bad} title={`receita ${fmtMoney(mg.revenue)} − insumos ${fmtMoney(mg.inputs)} − salários ${fmtMoney(mg.wages)}`}>
                        {mg.profit >= 0 ? "+" : ""}{fmtMoney(mg.profit)}
                      </b>
                    </span>
                  </td>
                  {lot && city && (
                    <td>
                      {active ? (
                        <span className={styles.stateChip} data-state="active">em uso</span>
                      ) : (
                        <button type="button" className={styles.inkBtn} disabled={!unlocked} onClick={() => void store.order({ kind: "setMethod", polityId: s.polityId, settlementId: city.settlementId, lot: lot.lot, method: i }, "stamp")}>
                          Usar
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className={styles.formula}>lucro = produtos × preço − insumos × preço − ferramentas − salários (por nível, staff completo, eficiência 100%)</p>
      </div>
    </>
  );
}

function instLabel(m: MethodDef): string {
  const x = m.institution ?? {};
  const parts: string[] = [];
  if (x.instrucao) parts.push(`instrução +${fmtNum(x.instrucao * 100)}%`);
  if (x.fe) parts.push(`fé +${fmtNum(x.fe, 1)}`);
  if (x.lealdade) parts.push(`lealdade +${fmtNum(x.lealdade, 1)}`);
  if (x.comercio) parts.push(`comércio +${fmtNum(x.comercio * 100)}%`);
  if (x.armazem) parts.push(`armazém +${fmtNum(x.armazem)}`);
  if (x.obras) parts.push(`obras +${fmtNum(x.obras)}`);
  if (x.lume) parts.push(`Lume +${fmtNum(x.lume, 1)}`);
  if (x.governo) parts.push("sede do governo (cidades até ~200 km contam a distância daqui)");
  return parts.join(" · ") || "efeito";
}

function avgWage(store: EconStore): number[] {
  const out = [0, 0, 0];
  if (!store.cities.length) return out;
  for (const c of store.cities) for (let k = 0; k < 3; k++) out[k] += c.wage[k] / store.cities.length;
  return out;
}

/** Without a lot: the union of what our lots show unlocked (all methods lit if any lot of the kind exists). */
function maskFromCities(store: EconStore, b: number): number {
  let m = 0;
  for (const c of store.cities) for (const l of c.lots) if (l.building === b) m |= l.methodsMask;
  if (m) return m;
  // No lot of this building: the methods without an Idea, plus anything any lot unlocked through the same Ideas.
  const ideas = new Set<string>();
  for (const c of store.cities)
    for (const l of c.lots) {
      const bd = BUILDINGS[l.building];
      if (bd) bd.methods.forEach((mm, i) => mm.idea && l.methodsMask & (1 << i) && ideas.add(mm.idea));
    }
  BUILDINGS[b]?.methods.forEach((mm, i) => (!mm.idea || ideas.has(mm.idea)) && (m |= 1 << i));
  return m || methodsMaskFor(b, 0);
}

// ------------------------------------------------------------------ Feira

/** Feiras the player may see: their own and those of discovered realms (GDD §6c "Exploração e névoa"). */
export function knownFeiras(store: EconStore, s: EconSnapshot): EconSnapshot["feiras"] {
  const m5 = attachM5(store.bus);
  return s.feiras.filter((f) => f.polityId === s.polityId || m5.knows(f.polityId));
}

/** "nosso reino" or the realm's short name. */
export function realmShort(store: EconStore, polityId: number, me: number): string {
  if (polityId === me) return "nosso reino";
  const p = attachSimHud(store.bus).polity(polityId);
  return p?.shortName || p?.name || "reino";
}

function FeiraWindow({ store, s, id, view }: { store: EconStore; s: EconSnapshot; id: number; view?: FeiraPage }) {
  const node = store.teia?.nodes.find((n) => n.id === id) ?? null;
  const exact = s.feiras.find((x) => x.id === id);
  const f = exact ?? (node ? undefined : s.feiras[0]);
  const [hover, setHover] = useState(-1);
  const [page, setPage] = useState<FeiraPage>(view ?? "mercado");
  const capital = s.feiras[0]?.id === f?.id;
  // A Feira of the web we have no prices for (far away): the centrality folio only.
  if (!f && node) return <TeiaNodeFolio store={store} s={s} n={node} />;
  if (!f) return <p className={styles.muted}>Feira desfeita.</p>;
  const own = f.polityId === s.polityId;
  const towns = own ? store.feiraTowns(f.id) : [];
  // Own Feira: its towns' celeiros; a foreign one: only the store the sim lets us see (prices band).
  const hasStock = own ? towns.length > 0 : !!f.stock;
  const shown: FeiraPage = page === "estoque" && hasStock ? "estoque" : "mercado";
  const pick = (p: FeiraPage) => {
    if (p === shown) return;
    econSfx(store.bus, "rustle");
    setPage(p);
  };
  const maxV = Math.max(1, ...Array.from(f.supply), ...Array.from(f.demand));
  const L = (v: number) => Math.log10(1 + v) / Math.log10(1 + maxV);
  const totalS = f.supply.reduce((a, v, g) => a + v * f.price[g], 0);
  const totalD = f.demand.reduce((a, v, g) => a + v * f.price[g], 0);
  return (
    <>
      <header className={styles.folioHead}>
        <span className={styles.feiraBadge} style={{ background: hex(f.color) }} />
        <div>
          <span className={styles.ledgerKicker}>
            <Tip term="feiras">Feira</Tip> · {own && towns.length ? towns.length : f.members} {(own && towns.length ? towns.length : f.members) === 1 ? "cidade" : "cidades"} · {realmShort(store, f.polityId, s.polityId)}
          </span>
          <h2>{f.name}</h2>
          <span className={styles.muted}>oferta {fmtMoney(totalS)} · demanda {fmtMoney(totalD)} por mês em valor</span>
          <button
            type="button"
            className={styles.reachBtn}
            onClick={() => {
              store.bus.emit("flyTo", { lon: f.lon, lat: f.lat, widthKm: 420 });
              store.closeWindow();
            }}
          >
            ◎ Ver no mapa
          </button>
          <button type="button" className={styles.reachBtn} onClick={() => store.showOnTeia(f.lon, f.lat)}>
            ✦ Ver na Teia
          </button>
        </div>
        <nav className={`${styles.segmented} ${styles.feiraPages}`} role="group" aria-label="Página da feira">
          <button
            type="button"
            aria-pressed={shown === "estoque"}
            disabled={!hasStock}
            title={hasStock ? "O estoque desta feira: os celeiros das suas cidades somados" : "O estoque desta feira estrangeira não chega até nós"}
            onClick={() => pick("estoque")}
          >
            Estoque
          </button>
          <button type="button" aria-pressed={shown === "mercado"} onClick={() => pick("mercado")}>
            Mercado
          </button>
        </nav>
        {shown === "mercado" && <RangePicker store={store} />}
      </header>
      {shown === "estoque" ? (
        <FeiraStock store={store} f={f} own={own} towns={towns} />
      ) : (
        <FeiraMarket store={store} s={s} f={f} node={node} capital={capital} hover={hover} setHover={setHover} L={L} />
      )}
    </>
  );
}

/** Page Estoque of the Feira card: the national stock table, for the towns of this Feira only. */
function FeiraStock({ store, f, own, towns }: { store: EconStore; f: FeiraView; own: boolean; towns: CityEconView[] }) {
  const sum = own ? sumTowns(towns) : null;
  const samples = own ? store.feiraHist.get(f.id) : undefined;
  const k = samples?.length ?? 0;
  return (
    <div className={`${styles.folioBody} ${styles.feiraPage}`} data-single>
      <div className={styles.folioCol}>
        {own && (
          <>
            <h4>Cidades desta feira</h4>
            <div className={styles.chips}>
              {towns.map((c) => (
                <button
                  type="button"
                  key={c.settlementId}
                  className={styles.chip}
                  style={{ ["--k" as string]: hex(f.color) }}
                  title={`Abrir ${c.name}`}
                  onClick={() => {
                    store.closeWindow();
                    store.setCity(c.settlementId);
                  }}
                >
                  {c.name} · {fmtNum(c.strataPop[0] + c.strataPop[1] + c.strataPop[2])}
                </button>
              ))}
            </div>
          </>
        )}
        <div className={styles.toolbar}>
          {own ? (
            <Tip text="O mesmo quadro do estoque do reino ([[livro-de-contas|Livro de Contas]] → Estoque), somando só os [[celeiro|celeiros]] das cidades desta [[feiras|feira]]. Obras usam primeiro esse estoque da mesma feira, sem frete: veja [[estoque-nacional]]. Clique num bem para abrir a janela dele.">
              <span className={styles.muted}>
                Unidades por mês, só desta feira. Tendência: desde que o jogo abriu ({k} {k === 1 ? "mês" : "meses"}).
              </span>
            </Tip>
          ) : (
            <Tip text="Feira estrangeira: vemos o que está no depósito dela e o que ofereceu e procurou no último mês, não os celeiros de cada cidade. Veja [[feiras]].">
              <span className={styles.muted}>Feira estrangeira: depósito, oferta e demanda do último mês.</span>
            </Tip>
          )}
        </div>
        {sum ? (
          <StockTable store={store} stock={sum.stock} prod={sum.prod} cons={sum.cons} trend={(g) => feiraTrend(samples, g)} />
        ) : (
          f.stock && <StockTable store={store} stock={f.stock} prod={f.supply} cons={f.demand} trend={() => null} prodLabel="Oferta" consLabel="Demanda" />
        )}
      </div>
    </div>
  );
}

/** Page Mercado of the Feira card: centrality, supply × demand scatter and the 30 prices. */
function FeiraMarket({
  store,
  s,
  f,
  node,
  capital,
  hover,
  setHover,
  L,
}: {
  store: EconStore;
  s: EconSnapshot;
  f: FeiraView;
  node: TeiaNodeView | null;
  capital: boolean;
  hover: number;
  setHover: (g: number) => void;
  L: (v: number) => number;
}) {
  return (
    <div className={`${styles.feiraPage} ${styles.feiraPageWrap}`}>
      <TeiaBlock store={store} s={s} f={f} node={node} />
      <div className={styles.folioBody}>
        <div className={styles.folioCol}>
          <h4>Oferta × demanda</h4>
          <div className={styles.scatter} onPointerLeave={() => setHover(-1)}>
            <svg viewBox="0 0 300 300" className={styles.scatterSvg}>
              <defs>
                <linearGradient id="sdShort" x1="0" y1="1" x2="1" y2="0">
                  <stop offset="0" stopColor="#a8321e" stopOpacity={0.14} />
                  <stop offset="1" stopColor="#a8321e" stopOpacity={0} />
                </linearGradient>
              </defs>
              <path d="M0,300 L0,0 L300,0 Z" fill="url(#sdShort)" />
              <path d="M0,300 L300,300 L300,0 Z" fill="#5d8a3a" opacity={0.07} />
              {[0.25, 0.5, 0.75].map((t) => (
                <g key={t} stroke="#8a6421" strokeOpacity={0.15}>
                  <line x1={t * 300} y1={0} x2={t * 300} y2={300} />
                  <line x1={0} y1={t * 300} x2={300} y2={t * 300} />
                </g>
              ))}
              <line x1={0} y1={300} x2={300} y2={0} stroke="#6b4a1c" strokeDasharray="4 4" strokeOpacity={0.6} />
              <text x={8} y={16} className={styles.scatterNote}>falta → preço sobe</text>
              <text x={292} y={292} textAnchor="end" className={styles.scatterNote}>sobra → preço cai</text>
              {Array.from({ length: GOOD_COUNT }, (_, g) => {
                const x = L(f.supply[g]) * 290 + 5;
                const y = 295 - L(f.demand[g]) * 290;
                return (
                  <circle
                    key={g}
                    cx={x}
                    cy={y}
                    r={hover === g ? 9 : 6}
                    fill={GOODS_UI[g].color}
                    stroke="#3c2508"
                    strokeWidth={hover === g ? 2 : 1}
                    className={styles.scatterDot}
                    style={{ animationDelay: `${g * 18}ms` }}
                    onPointerEnter={() => setHover(g)}
                    onClick={() => store.openWindow({ kind: "good", id: g })}
                  />
                );
              })}
            </svg>
            {hover >= 0 && (
              <div className={styles.tooltip} style={{ left: 8, top: 8 }}>
                <div className={styles.ttHead}>{GOODS_UI[hover].name}</div>
                <div className={styles.ttRow}><i style={{ background: "#5d8a3a" }} /><span>Oferta</span><b>{fmtNum(f.supply[hover], 1)}</b></div>
                <div className={styles.ttRow}><i style={{ background: "#a8321e" }} /><span>Demanda</span><b>{fmtNum(f.demand[hover], 1)}</b></div>
                <div className={styles.ttRow}><i style={{ background: "#8a5a1c" }} /><span>Preço</span><b>{fmtNum(f.price[hover], 2)}</b></div>
              </div>
            )}
            <span className={styles.axisX}>oferta →</span>
            <span className={styles.axisY}>demanda →</span>
          </div>
        </div>
        <div className={styles.folioCol}>
          <h4>Os 30 preços</h4>
          <div className={styles.scrollBox}>
            <table className={`${styles.table} ${styles.priceTable}`}>
              <thead>
                <tr><th>Bem</th><th>Preço</th><th className={styles.nowrap}>× base</th><th>Oferta</th><th>Demanda</th><th className={styles.trendCol}>{capital ? "Tendência" : ""}</th></tr>
              </thead>
              <tbody>
                {GOODS_UI.map((gd) => {
                  const r = f.price[gd.id] / gd.basePrice;
                  return (
                    <tr key={gd.id} className={styles.rowLink} data-hover={hover === gd.id} onPointerEnter={() => setHover(gd.id)} onClick={() => store.openWindow({ kind: "good", id: gd.id })}>
                      <td className={styles.goodCell}><GoodIcon good={gd.id} size={18} />{gd.name}</td>
                      <td className={styles.num}>{fmtNum(f.price[gd.id], 2)}</td>
                      <td className={`${styles.num} ${r > 1.3 ? styles.bad : r < 0.77 ? styles.good : ""}`}>{fmtNum(r, 2)}</td>
                      <td className={styles.num}>{fmtNum(f.supply[gd.id], 1)}</td>
                      <td className={styles.num}>{fmtNum(f.demand[gd.id], 1)}</td>
                      <td>{capital && <Sparkline values={goodHist(store, store.history?.price, gd.id)} color={gd.color} w={64} h={16} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

export type { Series };

// ------------------------------------------------------------------ M5 Teia: Feira centrality

const HUB_LABEL = ["", "Centro regional", "Centro mundial"] as const;
const MODE_GLYPH: Record<string, string> = { terra: "⛰", rio: "≈", mar: "⛵" };
const MODE_NAME: Record<string, string> = { terra: "terra", rio: "rio", mar: "mar" };

/**
 * Centrality of a Feira (GDD §6d "Centralidade"): hub seal, what passes through it, toll income, origin
 * and destination volume, links (mode, km, open/closed, volume), variety and merchants' capacity, and
 * "Ver na Teia". Reads FeiraView extras (SIM-WEB) and falls back to the web node.
 */
function TeiaBlock({ store, s, f, node }: { store: EconStore; s: EconSnapshot; f: FeiraView | null; node: TeiaNodeView | null }) {
  const teia = store.teia;
  const hub = f?.hubTier ?? node?.hubTier ?? 0;
  const through = f?.throughput ?? node?.throughput;
  const toll = f?.tollIncome ?? node?.tollIncome;
  if (through === undefined && toll === undefined && f?.variety === undefined) {
    return (
      <p className={styles.teiaEmpty}>
        A <Tip term="teia-de-comercio"><u>Teia de Comércio</u></Tip> ainda está se formando: no próximo mês esta feira mostra o que passa por ela, o pedágio e as ligações.
      </p>
    );
  }
  const fid = f?.id ?? node?.id ?? 0;
  const links = (teia?.edges ?? [])
    .filter((e) => e.a === fid || e.b === fid)
    .map((e) => ({ e, other: teia?.nodes.find((n) => n.id === (e.a === fid ? e.b : e.a)) }))
    .filter((x) => x.other)
    .sort((x, y) => y.e.volume - x.e.volume || x.e.km - y.e.km);
  const maxV = Math.max(1, ...links.map((x) => x.e.volume));
  const m5 = attachM5(store.bus);
  return (
    <div className={styles.teiaBlock} data-hub={hub || undefined}>
      <div className={styles.teiaStats}>
        {hub > 0 && (
          <Tip term="centros-comerciais">
            <span className={styles.hubSeal} data-tier={hub}>
              <i aria-hidden />
              {HUB_LABEL[hub]}
            </span>
          </Tip>
        )}
        <Tip text="Mercadoria que atravessa esta feira a caminho de outra (último mês). Cada feira de passagem ganha volume e cobra [[pedagio|pedágio]].">
          <span className={styles.teiaStat}>
            <small>passam por aqui</small>
            <b><CountUp value={through ?? 0} format={(v) => fmtNum(v)} /></b>
            <em>/mês</em>
          </span>
        </Tip>
        <Tip text="O que o dono desta feira cobrou no último mês: [[pedagio|pedágio]] de 3% sobre o valor da mercadoria estrangeira de passagem, mais metade do imposto sobre bens.">
          <span className={styles.teiaStat}>
            <small>pedágio</small>
            <b><CountUp value={toll ?? 0} format={fmtMoney} /></b>
            <em>moedas/mês</em>
          </span>
        </Tip>
        {f?.originVol !== undefined && (
          <Tip text="Unidades que saíram desta feira para outras (origem) e que chegaram de outras (destino), no último mês.">
            <span className={styles.teiaStat}>
              <small>origem · destino</small>
              <b>
                <CountUp value={f.originVol} format={(v) => fmtNum(v)} /> · <CountUp value={f.destVol ?? 0} format={(v) => fmtNum(v)} />
              </b>
            </span>
          </Tip>
        )}
        {f?.variety !== undefined && (
          <Tip term="variedade">
            <span className={styles.teiaStat}>
              <small>variedade</small>
              <b><CountUp value={f.variety} format={(v) => fmtNum(v)} /></b>
              <em>bens</em>
            </span>
          </Tip>
        )}
        {f?.merchantCap !== undefined && (
          <Tip text="Quanto os mercadores desta feira conseguem levar por mês. Cresce com a população e com a [[variedade]] de bens em estoque.">
            <span className={styles.teiaStat}>
              <small>mercadores</small>
              <b><CountUp value={f.merchantCap} format={(v) => fmtNum(v)} /></b>
              <em>/mês</em>
            </span>
          </Tip>
        )}
      </div>
      {links.length > 0 && (
        <ul className={styles.linkList}>
          {links.slice(0, 8).map(({ e, other }, i) => {
            const n = other!;
            const known = n.polityId === s.polityId || m5.knows(n.polityId) || n.memberPolities.some((p) => m5.knows(p));
            return (
              <li key={`${e.a}-${e.b}`} className={styles.linkItem} data-open={e.open} data-mode={e.mode} style={{ animationDelay: `${i * 40}ms` }}>
                <Tip text={`Ligação por ${MODE_NAME[e.mode]}: ${fmtNum(e.km)} km, capacidade ${fmtNum(e.cap)} por mês, ${fmtNum(e.volume)} passaram no último mês. ${e.open ? "Aberta." : "Fechada pela guerra entre os donos: o comércio desvia."}`}>
                  <button type="button" className={styles.linkBtn} disabled={!known} onClick={() => known && store.openWindow({ kind: "feira", id: n.id })}>
                    <i className={styles.modeGlyph} aria-hidden>{MODE_GLYPH[e.mode]}</i>
                    {known ? n.name : "feira desconhecida"}
                  </button>
                </Tip>
                <span className={styles.muted}>{fmtNum(e.km)} km</span>
                <span className={styles.linkBar}>
                  <i style={{ width: `${Math.round((100 * e.volume) / maxV)}%` }} />
                </span>
                <span className={e.open ? styles.good : styles.bad}>{e.open ? "aberta" : "fechada"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** A far Feira of the web (no prices known): header + centrality. */
function TeiaNodeFolio({ store, s, n }: { store: EconStore; s: EconSnapshot; n: TeiaNodeView }) {
  return (
    <>
      <header className={styles.folioHead}>
        <span className={styles.feiraBadge} style={{ background: hex(n.color) }} />
        <div>
          <span className={styles.ledgerKicker}>Feira · {n.seat === "regiao" && n.memberPolities.length > 1 ? `${realmShort(store, n.polityId, s.polityId)} e mais ${n.memberPolities.length - 1} ${n.memberPolities.length === 2 ? "povo" : "povos"}` : realmShort(store, n.polityId, s.polityId)}</span>
          <h2>{n.name}</h2>
          <span className={styles.muted}>preços desta feira chegam só por tratados ou vizinhança</span>
          <button type="button" className={styles.reachBtn} onClick={() => store.showOnTeia(n.lon, n.lat)}>
            ✦ Ver na Teia
          </button>
        </div>
      </header>
      <TeiaBlock store={store} s={s} f={null} node={n} />
    </>
  );
}
