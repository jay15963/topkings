"use client";

/**
 * "Livro de Contas do Reino" (ui-econ, docs/M4-SPEC.md §16): the PC-first ledger window, 8 tabs —
 * Visão geral, Estoque, Produção, Mercado, Impostos, População, Orçamento, Tratados. Opens with the
 * top-bar ledger button or the L key; Esc closes. Reads EconStore only; orders go through store.order.
 */
import { useEffect, useMemo, useState } from "react";
import { BAND_GOODS, GOOD_COUNT, GOOD_GROUP_LABEL, GOOD_TAX_MAX, GOOD_TAX_MIN, STRATUM_LABEL, type BudgetView, type EconSnapshot, type TreatyView } from "@/game/sim/economy/types";
import { yearASFromDay } from "@/game/time/calendar";
import { attachSimHud, fmtYear } from "../simHud";
import { haptic } from "../hudStore";
import { Donut, LineChart, Meter, PairBars, Sparkline, StackedArea, type Series } from "./charts";
import GoodIcon from "./GoodIcon";
import { BUILDINGS_UI, GOODS_UI, GROUP_ORDER, KIND_COLOR, KIND_LABEL, TAX_LEVEL_LABEL, fmtMoney, fmtNum, ideaLabel } from "./meta";
import { LEDGER_TABS, type EconStore, type LedgerTab } from "./econStore";
import { RangePicker } from "./Windows";
import styles from "./Economy.module.css";
import { attachM5, SECTOR_EFFECT, SECTOR_LABEL, useM5, type BudgetSector } from "../diplo/m5View";
import { Tip } from "../codex/Tip";
import CrownRoutesTab from "./CrownRoutesTab";
import { feirasOfPolity, ownFeiras, pickTreatyFeiras, previewFreight, straightKm, teiaKm } from "./teiaPick";

const STRATA_COLOR = ["#7fa35a", "#c9804a", "#5d7fa3"];
const INCOME_LABEL: Record<string, [string, string]> = {
  capitacao: ["Capitação", "#e0b23c"],
  comercio: ["Comércio", "#5fa8c9"],
  producao: ["Produção", "#c9804a"],
  bens: ["Impostos sobre bens", "#7fa35a"],
  tratados: ["Tratados", "#b98ae0"],
  terra: ["Terras", "#9c968a"],
};
const EXPENSE_LABEL: Record<string, [string, string]> = {
  subsidios: ["Subsídios", "#7fa35a"],
  exercito: ["Exército", "#a04040"],
  obras: ["Obras", "#8b5e34"],
  tratados: ["Tratados", "#b98ae0"],
  corte: ["Corte", "#5d3a6a"],
  manutencao: ["Manutenção", "#6b6f7a"],
  educacao: ["Educação", "#3f6fa0"],
  fretes: ["Fretes", "#2f5d9a"],
};

type DonutItem = { label: string; color: string; value: number };
/** Income slices of a month's budget, with the Tesouro moves outside the fixed lines (budget.extra). */
function incomeItems(b: BudgetView): DonutItem[] {
  const out: DonutItem[] = Object.entries(b.income).map(([k, v]) => ({ label: INCOME_LABEL[k]?.[0] ?? k, color: INCOME_LABEL[k]?.[1] ?? "#9c968a", value: v }));
  const x = b.extra;
  if (x) {
    if (x.coroa > 0) out.push({ label: "Oficinas da Coroa", color: "#d4a35a", value: x.coroa });
    if (x.saques > 0) out.push({ label: "Tributos e saques", color: "#b0503a", value: x.saques });
    if (x.ordens < 0) out.push({ label: "Ordens devolvidas", color: "#8aa0b8", value: -x.ordens });
    if (x.outras > 0.005) out.push({ label: "Outras receitas", color: "#6f6a60", value: x.outras });
  }
  return out;
}
/** Expense slices of a month's budget, with the realm's own orders and any other outflow. */
function expenseItems(b: BudgetView): DonutItem[] {
  const out: DonutItem[] = Object.entries(b.expense).map(([k, v]) => ({ label: EXPENSE_LABEL[k]?.[0] ?? k, color: EXPENSE_LABEL[k]?.[1] ?? "#9c968a", value: v }));
  const x = b.extra;
  if (x) {
    if (x.ordens > 0) out.push({ label: "Ordens do reino", color: "#4a6a8a", value: x.ordens });
    if (x.outras < -0.005) out.push({ label: "Outras despesas", color: "#6f6a60", value: -x.outras });
  }
  return out;
}
const itemsTotal = (items: DonutItem[]) => items.reduce((a, it) => a + it.value, 0);

export default function Ledger({ store }: { store: EconStore }) {
  const s = store.snap;
  // Esc is handled by EconHud (store.escape: topmost surface first).
  if (!store.open || !s) return null;
  return (
    <div className={styles.ledgerBackdrop} onPointerDown={(e) => e.target === e.currentTarget && store.setOpen(false)}>
      <section className={styles.ledger} role="dialog" aria-label="Livro de Contas do Reino">
        <div className={styles.ledgerSpine} />
        <header className={styles.ledgerHead}>
          <div className={styles.ledgerTitle}>
            <span className={styles.ledgerKicker}>Livro de Contas do Reino</span>
            <h2>{LEDGER_TABS.find((t) => t.key === store.tab)?.label}</h2>
          </div>
          <div className={styles.headStats}>
            <Stat label="Tesouro Real" value={fmtMoney(s.treasury)} coin />
            <Stat label="Saldo do mês" value={((s.forecast ?? s.budget) && (s.forecast ?? s.budget)!.net >= 0 ? "+" : "") + fmtMoney((s.forecast ?? s.budget)?.net ?? 0)} tone={((s.forecast ?? s.budget)?.net ?? 0) >= 0 ? "good" : "bad"} />
            <Stat label="Mês" value={`${s.month}`} />
          </div>
          <RangePicker store={store} />
          <button type="button" className={styles.closeBtn} aria-label="Fechar" onClick={() => store.setOpen(false)}>
            ✕
          </button>
        </header>
        <nav className={styles.tabs}>
          {LEDGER_TABS.map((t, i) => (
            <button
              type="button"
              key={t.key}
              role="tab"
              aria-selected={store.tab === t.key}
              className={styles.tab}
              onClick={() => {
                haptic(6);
                store.setTab(t.key);
              }}
            >
              <span className={styles.tabNum}>{["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"][i]}</span>
              {t.label}
              {t.key === "tratados" && s.treaties.some((x) => x.awaitingPlayer) && <i className={styles.tabDot} />}
              {t.key === "rotas" && (s.crownRoutes ?? []).some((x) => x.status !== "ok" && x.status !== "paused") && <i className={styles.tabDot} />}
            </button>
          ))}
        </nav>
        <div className={styles.page} key={store.tab}>
          <TabBody tab={store.tab} store={store} s={s} />
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, tone, coin }: { label: string; value: string; tone?: "good" | "bad"; coin?: boolean }) {
  return (
    <div className={styles.stat} data-tone={tone}>
      <span>{label}</span>
      <b>
        {coin && <i className={styles.coin} />}
        {value}
      </b>
    </div>
  );
}

function TabBody({ tab, store, s }: { tab: LedgerTab; store: EconStore; s: EconSnapshot }) {
  switch (tab) {
    case "geral":
      return <Overview store={store} s={s} />;
    case "estoque":
      return <Stock store={store} s={s} />;
    case "producao":
      return <Production store={store} s={s} />;
    case "mercado":
      return <Market store={store} s={s} />;
    case "impostos":
      return <Taxes store={store} s={s} />;
    case "populacao":
      return <People store={store} s={s} />;
    case "orcamento":
      return <Budget store={store} s={s} />;
    case "tratados":
      return <Treaties store={store} s={s} />;
    case "rotas":
      return <CrownRoutesTab store={store} s={s} />;
  }
}

function monthLabel(store: EconStore) {
  const h = store.history;
  return (i: number) => (h ? `${fmtYear(yearASFromDay(h.day[i]))} · mês ${Math.floor(h.day[i] / 30) % 12 + 1}` : "");
}

function goodSeries(arr: Float32Array | undefined, n: number, good: number): Float32Array {
  const out = new Float32Array(n);
  if (!arr) return out;
  for (let i = 0; i < n; i++) out[i] = arr[i * GOOD_COUNT + good];
  return out;
}

function Card({ title, children, wide, tall, first }: { title: string; children: React.ReactNode; wide?: boolean; tall?: boolean; first?: boolean }) {
  return (
    <div className={styles.card} data-wide={wide} data-tall={tall} data-first={first}>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ I. Visão geral

function Overview({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const h = store.history;
  const n = h?.n ?? 0;
  const pop = s.strataPop[0] + s.strataPop[1] + s.strataPop[2];
  const sol = pop > 0 ? (s.sol[0] * s.strataPop[0] + s.sol[1] * s.strataPop[1] + s.sol[2] * s.strataPop[2]) / pop : 0;
  const shortages = useMemo(() => {
    const out: { g: number; gap: number }[] = [];
    for (let g = 0; g < GOOD_COUNT; g++) {
      const gap = s.consumed[g] - s.produced[g];
      if (gap > 0.5 && s.stock[g] < s.consumed[g] * 3) out.push({ g, gap });
    }
    return out.sort((a, b) => b.gap * GOODS_UI[b.g].basePrice - a.gap * GOODS_UI[a.g].basePrice).slice(0, 6);
  }, [s]);
  const tSeries: Series[] = h ? [{ label: "Tesouro", color: "#c99a2e", values: h.treasury.subarray(0, n) }] : [];
  return (
    <div className={styles.grid2}>
      <div className={styles.kpis}>
        <Kpi label="Tesouro Real" value={fmtMoney(s.treasury)} spark={h?.treasury.subarray(0, n)} color="#c99a2e" />
        <Kpi label={s.forecast ? "Receita / mês (prevista)" : "Receita / mês"} value={fmtMoney((s.forecast ?? s.budget) ? itemsTotal(incomeItems((s.forecast ?? s.budget)!)) : 0)} spark={h?.income.subarray(0, n)} color="#3f7a3a" />
        <Kpi label={s.forecast ? "Despesa / mês (prevista)" : "Despesa / mês"} value={fmtMoney((s.forecast ?? s.budget) ? itemsTotal(expenseItems((s.forecast ?? s.budget)!)) : 0)} spark={h?.expense.subarray(0, n)} color="#a8321e" />
        <Kpi label="População" value={fmtNum(pop)} />
        <Kpi label="Padrão de vida" value={`${sol.toFixed(1).replace(".", ",")} / 10`} meter={sol / 10} />
        <Kpi label="Instrução" value={`${Math.round(s.instrucao * 100)}%`} meter={s.instrucao} spark={h?.instrucao.subarray(0, n)} color="#5d7fa3" />
        <Kpi label="Exército equipado" value={`${Math.round(s.armySupply * 100)}%`} meter={s.armySupply} />
      </div>
      <Card title="Tesouro nos últimos dez anos" wide>
        <LineChart series={tSeries} height={170} fmt={fmtMoney} xLabel={monthLabel(store)} tail={store.range} />
      </Card>
      <Card title="Faltas no reino">
        {shortages.length === 0 ? (
          <p className={styles.muted}>Nenhum bem em falta. Os celeiros estão cheios.</p>
        ) : (
          <ul className={styles.shortList}>
            {shortages.map(({ g, gap }) => (
              <li key={g}>
                <GoodIcon good={g} />
                <span>{GOODS_UI[g].name}</span>
                <b className={styles.bad}>−{fmtNum(gap, 1)}/mês</b>
                <button type="button" className={styles.linkBtn} onClick={() => { store.setGood(g); store.setTab("mercado"); }}>
                  mercado →
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Cidades do reino">
        <table className={styles.table}>
          <thead>
            <tr><th>Cidade</th><th>Pop.</th><th>Vida</th><th>Lotes</th><th /></tr>
          </thead>
          <tbody>
            {store.cities.map((c) => {
              const p = c.strataPop[0] + c.strataPop[1] + c.strataPop[2];
              const sl = p > 0 ? (c.sol[0] * c.strataPop[0] + c.sol[1] * c.strataPop[1] + c.sol[2] * c.strataPop[2]) / p : 0;
              return (
                <tr key={c.settlementId} className={styles.rowLink} onClick={() => store.setCity(c.settlementId)}>
                  <td>{c.name}</td>
                  <td>{fmtNum(p)}</td>
                  <td><Meter value={sl} max={10} /></td>
                  <td>{c.lots.filter((l) => l.building >= 0).length}/{c.lotsMax}</td>
                  <td className={styles.chev}>›</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function Kpi({ label, value, spark, color, meter }: { label: string; value: string; spark?: ArrayLike<number>; color?: string; meter?: number }) {
  return (
    <div className={styles.kpi}>
      <span>{label}</span>
      <b>{value}</b>
      {spark && spark.length > 1 && <Sparkline values={spark} color={color} w={110} h={22} />}
      {meter !== undefined && <Meter value={meter} />}
    </div>
  );
}

// ------------------------------------------------------------------ II. Estoque

function Stock({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const [scope, setScope] = useState(0);
  const city = store.cities.find((c) => c.settlementId === scope);
  const stock = city ? city.stock : s.stock;
  const prod = city ? city.produced : s.produced;
  const cons = city ? city.consumed : s.consumed;
  const h = store.history;
  const n = h?.n ?? 0;
  return (
    <div>
      <div className={styles.toolbar}>
        <label>
          Mostrar:
          <select value={scope} onChange={(e) => setScope(Number(e.target.value))}>
            <option value={0}>Reino inteiro</option>
            {store.cities.map((c) => (
              <option key={c.settlementId} value={c.settlementId}>{c.name}</option>
            ))}
          </select>
        </label>
        <span className={styles.muted}>Unidades por mês. Tendência: estoque do reino em 10 anos.</span>
      </div>
      <table className={`${styles.table} ${styles.stockTable}`}>
        <thead>
          <tr><th>Bem</th><th>Estoque</th><th>Produção</th><th>Consumo</th><th>Saldo</th><th>Meses</th><th>Tendência</th></tr>
        </thead>
        {GROUP_ORDER.map((grp) => (
          <tbody key={grp}>
            <tr className={styles.groupRow}><td colSpan={7}>{GOOD_GROUP_LABEL[grp]}</td></tr>
            {GOODS_UI.filter((g) => g.group === grp).map((g) => {
              const bal = prod[g.id] - cons[g.id];
              const months = cons[g.id] > 0.01 ? stock[g.id] / cons[g.id] : Infinity;
              return (
                <tr key={g.id} className={styles.rowLink} onClick={() => { store.setGood(g.id); store.openWindow({ kind: "good", id: g.id }); }}>
                  <td className={styles.goodCell}><GoodIcon good={g.id} />{g.name}</td>
                  <td>{fmtNum(stock[g.id], stock[g.id] < 10 ? 1 : 0)}</td>
                  <td>{fmtNum(prod[g.id], 1)}</td>
                  <td>{fmtNum(cons[g.id], 1)}</td>
                  <td className={bal >= 0 ? styles.good : styles.bad}>{bal >= 0 ? "+" : "−"}{fmtNum(Math.abs(bal), 1)}</td>
                  <td className={months < 2 ? styles.bad : undefined}>{Number.isFinite(months) ? fmtNum(months, 1) : "∞"}</td>
                  <td>{h && <Sparkline values={goodSeries(h.stock, n, g.id)} color={g.color === "#f0ead6" || g.color === "#e8e4da" ? "#8a7a5a" : g.color} />}</td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ III. Produção

function Production({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const rows = useMemo(() => {
    const out: { b: number; m: number; levels: number; eff: number; staff: number; profit: number; cities: number }[] = [];
    for (const c of store.cities)
      for (const l of c.lots) {
        if (l.building < 0) continue;
        let r = out.find((x) => x.b === l.building && x.m === l.method);
        if (!r) out.push((r = { b: l.building, m: l.method, levels: 0, eff: 0, staff: 0, profit: 0, cities: 0 }));
        r.levels += l.level;
        r.eff += l.eff * l.level;
        r.staff += l.staff * l.level;
        r.profit += l.profit;
        r.cities++;
      }
    return out.sort((a, b) => a.b - b.b);
  }, [store.cities]);
  return (
    <div className={styles.grid2}>
      <Card title="Cadeia de produção" wide>
        <ChainDiagram s={s} />
      </Card>
      <Card title="Construções do reino" wide>
        <table className={styles.table}>
          <thead>
            <tr><th>Construção</th><th>Método</th><th>Ideia</th><th>Níveis</th><th>Empregados</th><th>Eficiência</th><th>Lucro/mês</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const b = BUILDINGS_UI[r.b];
              const m = b.methods[r.m];
              const idea = ideaLabel(m?.idea ?? null);
              const eff = r.levels ? r.eff / r.levels : 0;
              return (
                <tr key={`${r.b}-${r.m}`}>
                  <td><span className={styles.kindDot} style={{ background: KIND_COLOR[b.kind] }} />{b.name} <small className={styles.muted}>×{r.cities}</small></td>
                  <td>{m?.name}</td>
                  <td>{idea ? <span className={styles.ideaSeal} style={{ borderColor: idea.color }}>{idea.name}</span> : <span className={styles.muted}>—</span>}</td>
                  <td>{r.levels}</td>
                  <td><Meter value={r.levels ? r.staff / r.levels : 0} /></td>
                  <td className={eff >= 1 ? styles.good : eff < 0.6 ? styles.bad : undefined}>{Math.round(eff * 100)}%</td>
                  <td className={r.profit >= 0 ? styles.good : styles.bad}>{fmtMoney(r.profit)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className={styles.formula}>Eficiência = base × trabalhadores × ferramentas (até +50%) × instrução × Ideias</p>
      </Card>
    </div>
  );
}

/** Three columns: raw goods → workshops → destinations; links from the method tables; red = short. */
function ChainDiagram({ s }: { s: EconSnapshot }) {
  const W = 1100;
  const H = 360;
  const raw = [0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15];
  const shops = BUILDINGS_UI.filter((b) => b.kind === "oficina");
  const made = [16, 17, 18, 19, 20, 21, 22, 23, 24, 28];
  const sinks = ["Cestas do povo", "Exército", "Obras", "Templos", "Escolas"];
  const yRaw = (i: number) => 20 + (i * (H - 40)) / (raw.length - 1);
  const yShop = (i: number) => 30 + (i * (H - 60)) / (shops.length - 1);
  const yMade = (i: number) => 20 + (i * (H - 40)) / (made.length - 1);
  const ySink = (i: number) => 50 + (i * (H - 100)) / (sinks.length - 1);
  const x = [70, 420, 720, 1010];
  const short = (g: number) => s.consumed[g] > s.produced[g] + s.stock[g] * 0.1;
  const links: { d: string; color: string; bad: boolean; key: string }[] = [];
  shops.forEach((b, si) => {
    const m = b.methods[0];
    for (const [g] of m.inputs) {
      const ri = raw.indexOf(g);
      const mi = made.indexOf(g);
      const y0 = ri >= 0 ? yRaw(ri) : mi >= 0 ? yMade(mi) : -1;
      if (y0 < 0) continue;
      const x0 = ri >= 0 ? x[0] + 70 : x[2];
      links.push({ key: `i${si}-${g}`, d: `M${x0},${y0}C${(x0 + x[1]) / 2},${y0} ${(x0 + x[1]) / 2},${yShop(si)} ${x[1] - 70},${yShop(si)}`, color: GOODS_UI[g].color, bad: short(g) });
    }
    for (const [g] of b.methods[b.methods.length - 1].outputs) {
      const mi = made.indexOf(g);
      if (mi < 0) continue;
      links.push({ key: `o${si}-${g}`, d: `M${x[1] + 70},${yShop(si)}C${(x[1] + x[2]) / 2},${yShop(si)} ${(x[1] + x[2]) / 2},${yMade(mi)} ${x[2] - 60},${yMade(mi)}`, color: GOODS_UI[g].color, bad: false });
    }
  });
  const sinkOf: Record<number, number[]> = { 16: [1, 2], 17: [2], 18: [1], 19: [0], 20: [0, 1], 21: [0, 3, 4], 22: [0], 23: [0, 3], 24: [4], 28: [0, 3] };
  made.forEach((g, mi) =>
    (sinkOf[g] ?? []).forEach((k) =>
      links.push({ key: `s${g}-${k}`, d: `M${x[2] + 60},${yMade(mi)}C${(x[2] + x[3]) / 2},${yMade(mi)} ${(x[2] + x[3]) / 2},${ySink(k)} ${x[3] - 60},${ySink(k)}`, color: GOODS_UI[g].color, bad: short(g) }),
    ),
  );
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.chain}>
      {links.map((l, i) => (
        <path key={l.key} d={l.d} fill="none" stroke={l.bad ? "#b8321e" : l.color} strokeOpacity={l.bad ? 0.9 : 0.55} strokeWidth={l.bad ? 2.6 : 1.8} className={l.bad ? styles.flowBad : styles.flow} style={{ animationDelay: `${(i % 17) * -0.3}s` }} />
      ))}
      {raw.map((g, i) => (
        <g key={g} transform={`translate(${x[0]},${yRaw(i)})`}>
          <foreignObject x={-62} y={-11} width={140} height={22}>
            <div className={styles.chainNode} data-bad={short(g)}><GoodIcon good={g} size={18} />{GOODS_UI[g].name}</div>
          </foreignObject>
        </g>
      ))}
      {shops.map((b, i) => (
        <foreignObject key={b.key} x={x[1] - 70} y={yShop(i) - 12} width={140} height={24}>
          <div className={styles.chainShop}>{b.name}</div>
        </foreignObject>
      ))}
      {made.map((g, i) => (
        <foreignObject key={g} x={x[2] - 60} y={yMade(i) - 11} width={130} height={22}>
          <div className={styles.chainNode} data-bad={short(g)}><GoodIcon good={g} size={18} />{GOODS_UI[g].name}</div>
        </foreignObject>
      ))}
      {sinks.map((k, i) => (
        <foreignObject key={k} x={x[3] - 60} y={ySink(i) - 13} width={130} height={26}>
          <div className={styles.chainSink}>{k}</div>
        </foreignObject>
      ))}
    </svg>
  );
}

// ------------------------------------------------------------------ IV. Mercado

function Market({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const feira = s.feiras.find((f) => f.id === store.feira) ?? s.feiras[0];
  const g = store.good;
  const h = store.history;
  const n = h?.n ?? 0;
  if (!feira) return <p className={styles.muted}>Nenhuma Feira ainda: o reino não tem praça de mercado.</p>;
  const ps = goodSeries(h?.price, n, g);
  const rows = GOODS_UI.map((gd) => ({
    key: gd.id,
    label: (
      <>
        <GoodIcon good={gd.id} size={18} />
        <span>{gd.name}</span>
        <em className={feira.price[gd.id] > gd.basePrice * 1.3 ? styles.bad : feira.price[gd.id] < gd.basePrice * 0.77 ? styles.good : undefined}>{fmtNum(feira.price[gd.id], 2)}</em>
      </>
    ),
    a: feira.supply[gd.id],
    b: feira.demand[gd.id],
    color: gd.color,
  }));
  return (
    <div className={styles.marketGrid}>
      <div>
        <div className={styles.toolbar}>
          <div className={styles.feiraTabs}>
            {s.feiras.map((f) => (
              <button type="button" key={f.id} aria-pressed={f.id === feira.id} onClick={() => store.setFeira(f.id)}>
                <i style={{ background: `#${f.color.toString(16).padStart(6, "0")}` }} />
                {f.name}
                <small>{f.members} cidades</small>
              </button>
            ))}
          </div>
        </div>
        <div className={styles.legendRow}><span><i className={styles.barKeyA} />Oferta</span><span><i className={styles.barKeyB} />Demanda</span><span>preço em moedas</span></div>
        <div className={styles.scrollBox}>
          <PairBars rows={rows} picked={g} onPick={(k) => (k === g ? store.openWindow({ kind: "good", id: k }) : store.setGood(k))} fmt={(v) => fmtNum(v, v < 10 ? 1 : 0)} />
        </div>
      </div>
      <div className={styles.col}>
        <Card title={`${GOODS_UI[g].name}: preço`}>
          <div className={styles.goodHead}>
            <GoodIcon good={g} size={40} />
            <div>
              <b>{fmtNum(feira.price[g], 2)} moedas</b>
              <span className={styles.muted}>preço base {fmtNum(GOODS_UI[g].basePrice, 1)} · {GOOD_GROUP_LABEL[GOODS_UI[g].group]}</span>
            </div>
            <span className={styles.grow} />
            <button type="button" className={styles.linkBtn} onClick={() => store.openWindow({ kind: "good", id: g })}>Ficha do bem ›</button>
            <button type="button" className={styles.linkBtn} onClick={() => store.openWindow({ kind: "feira", id: feira.id })}>Ficha da Feira ›</button>
          </div>
          <LineChart series={[{ label: "Preço", color: "#8a5a1c", values: ps }]} height={170} fmt={(v) => fmtNum(v, 2)} xLabel={monthLabel(store)} tail={store.range} zero={false} />
          <p className={styles.formula}>preço = base × (demanda ÷ oferta)^0,75, entre 0,2× e 5×</p>
        </Card>
        <Card title="Comparação entre Feiras">
          <PairBars
            rows={s.feiras.map((f) => ({ key: f.id, label: <span>{f.name}</span>, a: f.price[g], b: GOODS_UI[g].basePrice, color: `#${f.color.toString(16).padStart(6, "0")}` }))}
            fmt={(v) => fmtNum(v, 2)}
          />
          <p className={styles.muted}>Barra clara: preço base. Mercadores levam o bem de onde é barato para onde é caro.</p>
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ V. Impostos

function Taxes({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const t = s.taxes;
  const [draft, setDraft] = useState<Record<number, number>>({});
  if (!t) return <p className={styles.muted}>Só um reino cobra impostos.</p>;
  const feira = s.feiras[0];
  const price = (g: number) => feira?.price[g] ?? GOODS_UI[g].basePrice;
  const rateOf = (g: number) => draft[g] ?? t.goodRate[g];
  // Same rule as the sim (fiscal.ts): a positive rate is a sales tax the buyers inside the realm pay
  // on what they consume; a negative one is paid by the Tesouro to the producers on what they sell,
  // and is cut while the Tesouro is in the red.
  // The sim's own sales-tax base (last month: baskets, workshop inputs and tools, building materials,
  // army goods, at the capital Feira price) and the share of the incentives it actually paid.
  const paidShare = t.incentivePaid ?? 1;
  const broke = s.treasury < 0 || paidShare < 0.01;
  const soldOf = (g: number) => (t.soldValue ? t.soldValue[g] : s.consumed[g] * price(g));
  const revenue = (g: number) => {
    const r = rateOf(g) / 100;
    if (r > 0) return soldOf(g) * r;
    if (r < 0) return broke ? 0 : s.produced[g] * price(g) * r * paidShare;
    return 0;
  };
  let soldAll = 0;
  let soldTaxed = 0;
  for (let g = 0; g < GOOD_COUNT; g++) {
    soldAll += soldOf(g);
    if (rateOf(g) > 0) soldTaxed += soldOf(g);
  }
  let taxIn = 0;
  let paidOut = 0;
  for (let g = 0; g < GOOD_COUNT; g++) {
    const v = revenue(g);
    if (v >= 0) taxIn += v;
    else paidOut -= v;
  }
  const total = taxIn - paidOut;
  const commit = (g: number, v: number) => {
    void store.order({ kind: "setGoodTax", polityId: s.polityId, good: g, rate: v }, v < 0 ? "coins" : "tick").then(() =>
      setDraft((d) => {
        const n = { ...d };
        delete n[g];
        return n;
      }),
    );
  };
  return (
    <div className={styles.taxGrid}>
      <div>
        <div className={styles.taxExplain}>
          <div className={styles.taxSide} data-kind="tax">
            <b>Alíquota positiva · imposto sobre a venda</b>
            <span>Quem compra o bem dentro do reino paga o preço mais a alíquota; a diferença vai para o Tesouro. O bem fica mais caro e a cesta do povo encolhe.</span>
          </div>
          <div className={styles.taxSide} data-kind="sub">
            <b>Alíquota negativa · incentivo ao produtor</b>
            <span>O Tesouro paga essa parte do valor vendido a quem produz o bem: mais oficinas e lotes se abrem para ele.{broke ? " O Tesouro está no vermelho: os incentivos estão cortados." : " Se o Tesouro ficar no vermelho, o incentivo é cortado."}</span>
          </div>
        </div>
        <div className={styles.taxPreview}>
          <span>Previsão do mês</span>
          <span className={styles.good}>Impostos +{fmtMoney(taxIn)}</span>
          <span className={paidOut > 0 ? styles.bad : styles.muted}>Incentivos −{fmtMoney(paidOut)}</span>
          <b className={total >= 0 ? styles.good : styles.bad}>
            Saldo {total >= 0 ? "+" : "−"}
            {fmtMoney(Math.abs(total))}/mês
          </b>
        </div>
        <p className={styles.taxBase}>
          Vendido no reino no último mês (cestas do povo, insumos das oficinas, obras e exército): <b>{fmtMoney(soldAll)}</b>. Só{" "}
          <b>{fmtMoney(soldTaxed)}</b> são de bens com alíquota positiva{soldAll > 0 ? ` (${Math.round((soldTaxed / soldAll) * 100)}%)` : ""}: os bens crus (grão, peixe, madeira…) saem a 0% por padrão.
          {paidShare < 0.999 && paidShare > 0.01 ? ` Incentivos pagos em ${Math.round(paidShare * 100)}%: o Tesouro não cobriu tudo.` : ""}
        </p>
        <div className={styles.taxHead} aria-hidden>
          <span />
          <span>Bem</span>
          <span>
            <i>incentivo</i>
            <i>0</i>
            <i>imposto</i>
          </span>
          <span>Alíquota</span>
          <span>Efeito/mês</span>
        </div>
        <div className={styles.scrollBox}>
          {GOODS_UI.map((g) => {
            const r = rateOf(g.id);
            const rev = revenue(g.id);
            const basis =
              r > 0
                ? `Imposto: ${r}% sobre ${fmtMoney(soldOf(g.id))} vendidos no reino por mês`
                : r < 0
                  ? broke
                    ? "Incentivo cortado: Tesouro no vermelho"
                    : `Incentivo: o Tesouro paga ${-r}% de ${fmtMoney(s.produced[g.id] * price(g.id))} produzidos por mês`
                  : "Sem imposto nem incentivo";
            return (
              <div key={g.id} className={styles.taxRow} data-sub={r < 0} data-cut={r < 0 && broke} title={basis}>
                <GoodIcon good={g.id} size={20} />
                <span className={styles.taxName}>
                  {g.name}
                  <small>{soldOf(g.id) >= 0.05 ? `${fmtMoney(soldOf(g.id))} vendidos` : "nada vendido"}</small>
                </span>
                <input
                  type="range"
                  min={GOOD_TAX_MIN}
                  max={GOOD_TAX_MAX}
                  step={10}
                  value={r}
                  className={styles.taxSlider}
                  style={{ ["--f" as string]: `${((r - GOOD_TAX_MIN) / (GOOD_TAX_MAX - GOOD_TAX_MIN)) * 100}%` }}
                  onChange={(e) => setDraft((d) => ({ ...d, [g.id]: Number(e.target.value) }))}
                  onPointerUp={(e) => commit(g.id, Number((e.target as HTMLInputElement).value))}
                  onKeyUp={(e) => commit(g.id, Number((e.target as HTMLInputElement).value))}
                />
                <b className={r < 0 ? styles.good : r > 100 ? styles.bad : undefined}>{r > 0 ? "+" : ""}{r}%</b>
                <span className={r === 0 ? styles.muted : r > 0 ? styles.good : styles.bad}>
                  {r === 0 ? "—" : r < 0 && broke ? "cortado" : `${r > 0 ? "+" : "−"}${fmtMoney(Math.abs(rev))}`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div className={styles.col}>
        <Card title="Capitação por camada">
          {STRATUM_LABEL.map((lab, st) => (
            <div key={lab} className={styles.levelRow}>
              <span><i style={{ background: STRATA_COLOR[st] }} />{lab}</span>
              <div className={styles.segmented}>
                {TAX_LEVEL_LABEL.map((l, lv) => (
                  <button
                    type="button"
                    key={l}
                    aria-pressed={t.stratum[st] === lv}
                    data-heavy={lv >= 3}
                    onClick={() => void store.order({ kind: "setStratumTax", polityId: s.polityId, stratum: st as 0 | 1 | 2, level: lv }, "tick")}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <p className={styles.muted}>Impostos pesados enchem o Tesouro e esvaziam a cesta: o padrão de vida cai e a lealdade vai junto.</p>
        </Card>
        <Card title="Pedágios e produção">
          <RateSlider label="Tarifa de fronteira" value={t.tariff} onCommit={(v) => void store.order({ kind: "setTradeTax", polityId: s.polityId, tariff: v, production: t.production }, "tick")} />
          <RateSlider label="Imposto sobre produção" value={t.production} onCommit={(v) => void store.order({ kind: "setTradeTax", polityId: s.polityId, tariff: t.tariff, production: v }, "tick")} />
        </Card>
        {(s.forecast ?? s.budget) && (
          <Card title="Receita do mês">
            <Donut items={incomeItems((s.forecast ?? s.budget)!)} fmt={fmtMoney} center={<><b>{fmtMoney(itemsTotal(incomeItems((s.forecast ?? s.budget)!)))}</b><span>moedas</span></>} size={130} />
          </Card>
        )}
      </div>
    </div>
  );
}

function RateSlider({ label, value, onCommit }: { label: string; value: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState<number | null>(null);
  const cur = v ?? value;
  return (
    <div className={styles.rateRow}>
      <span>{label}</span>
      <input
        type="range"
        min={0}
        max={50}
        value={cur}
        className={styles.taxSlider}
        style={{ ["--f" as string]: `${(cur / 50) * 100}%` }}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={() => {
          onCommit(cur);
          setV(null);
        }}
      />
      <b>{cur}%</b>
    </div>
  );
}

// ------------------------------------------------------------------ VI. População

function People({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const h = store.history;
  const n = h?.n ?? 0;
  const total = s.strataPop[0] + s.strataPop[1] + s.strataPop[2] || 1;
  const solSeries: Series[] = h
    ? [0, 1, 2].map((st) => {
        const v = new Float32Array(n);
        for (let i = 0; i < n; i++) v[i] = h.sol[i * 3 + st];
        return { label: STRATUM_LABEL[st], color: STRATA_COLOR[st], values: v };
      })
    : [];
  const popSeries: Series[] = h
    ? [0, 1, 2].map((st) => {
        const v = new Float32Array(n);
        for (let i = 0; i < n; i++) v[i] = h.strataPop[i * 3 + st];
        return { label: STRATUM_LABEL[st], color: STRATA_COLOR[st], values: v };
      })
    : [];
  return (
    <div className={styles.grid2}>
      <Card title="Pirâmide das camadas">
        <div className={styles.pyramid}>
          {[2, 1, 0].map((st) => (
            <div key={st} className={styles.pyrRow}>
              <div className={styles.pyrBar} style={{ width: `${Math.max(8, Math.sqrt(s.strataPop[st] / total) * 100)}%`, background: STRATA_COLOR[st] }}>
                <b>{STRATUM_LABEL[st]}</b>
                <span>{fmtNum(s.strataPop[st])} · {Math.round((s.strataPop[st] / total) * 100)}%</span>
              </div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Padrão de vida (0–10)">
        {[0, 1, 2].map((st) => (
          <div key={st} className={styles.solRow}>
            <span>{STRATUM_LABEL[st]}</span>
            <div className={styles.solTrack}>
              <i className={styles.tier} style={{ left: 0, width: "40%" }}>sobrevivência</i>
              <i className={styles.tier} style={{ left: "40%", width: "40%" }}>conforto</i>
              <i className={styles.tier} style={{ left: "80%", width: "20%" }}>luxo</i>
              <i className={styles.solFill} style={{ width: `${s.sol[st] * 10}%`, background: STRATA_COLOR[st] }} />
            </div>
            <b>{s.sol[st].toFixed(1).replace(".", ",")}</b>
          </div>
        ))}
        <p className={styles.muted}>Cestas: sobrevivência dá até 4 pontos, conforto até 4, luxo até 2. Bens substitutos contam pela metade ou mais.</p>
      </Card>
      <Card title="Padrão de vida em dez anos" wide>
        <LineChart series={solSeries} height={160} xLabel={monthLabel(store)} tail={store.range} />
      </Card>
      <Card title="População por camada" wide>
        <StackedArea series={popSeries} height={150} fmt={(v) => fmtNum(v)} xLabel={monthLabel(store)} tail={store.range} />
      </Card>
      <Card title="Cidades: emprego, salário, instrução e migração" wide>
        <table className={styles.table}>
          <thead>
            <tr><th>Cidade</th><th>Camponeses</th><th>Artesãos</th><th>Letrados</th><th>Emprego</th><th>Salário (c/a/l)</th><th>Instrução</th><th>Atração</th></tr>
          </thead>
          <tbody>
            {store.cities.map((c) => {
              const p = c.strataPop[0] + c.strataPop[1] + c.strataPop[2] || 1;
              const emp = (c.employed[0] * c.strataPop[0] + c.employed[1] * c.strataPop[1] + c.employed[2] * c.strataPop[2]) / p;
              const sl = (c.sol[0] * c.strataPop[0] + c.sol[1] * c.strataPop[1] + c.sol[2] * c.strataPop[2]) / p;
              const realm = (s.sol[0] * s.strataPop[0] + s.sol[1] * s.strataPop[1] + s.sol[2] * s.strataPop[2]) / total;
              const pull = sl - realm;
              return (
                <tr key={c.settlementId} className={styles.rowLink} onClick={() => store.setCity(c.settlementId)}>
                  <td>{c.name}</td>
                  <td>{fmtNum(c.strataPop[0])}</td>
                  <td>{fmtNum(c.strataPop[1])}</td>
                  <td>{fmtNum(c.strataPop[2])}</td>
                  <td><Meter value={emp} /></td>
                  <td>{c.wage.map((w) => fmtNum(w, 1)).join(" / ")}</td>
                  <td><Meter value={c.instrucao} color="#5d7fa3" /></td>
                  <td className={pull >= 0 ? styles.good : styles.bad}>{pull >= 0.2 ? "atrai ▲" : pull <= -0.2 ? "perde ▼" : "estável"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ VII. Orçamento

const SECTORS: BudgetSector[] = ["army", "navy", "construction", "education", "court"];
const tierOf = (v: number) => (v < 0.3 ? "red" : v < 0.5 ? "yellow" : "green");

/** M5 sector budget (Paradox-style): one slider per state sector, 0–100% (default 60%), with its effect. */
function SectorSliders({ store }: { store: EconStore }) {
  const m5 = useMemo(() => attachM5(store.bus), [store.bus]);
  useM5(m5);
  const [local, setLocal] = useState<Partial<Record<BudgetSector, number>>>({});
  const pid = store.player;
  const commit = (sector: BudgetSector, level: number) => {
    haptic(6);
    void store.order({ kind: "setBudget", polityId: pid, sector, level }, "coins").then(() =>
      setLocal((l) => {
        const n = { ...l };
        delete n[sector];
        return n;
      }),
    );
  };
  return (
    <div className={styles.sectors}>
      {SECTORS.map((k, i) => {
        const row = store.snap?.sectors?.find((x) => x.sector === k);
        const v = local[k] ?? row?.level ?? m5.sectors?.[k] ?? 0.6;
        const tier = tierOf(v);
        return (
          <div key={k} className={styles.sector} style={{ animationDelay: `${0.05 * i}s` }}>
            <Tip term="orcamento" text={SECTOR_EFFECT[k]}>
              <b>{SECTOR_LABEL[k]}</b>
            </Tip>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(v * 100)}
              aria-label={`Orçamento de ${SECTOR_LABEL[k]}`}
              className={styles.sectorRange}
              onChange={(e) => setLocal((l) => ({ ...l, [k]: Number(e.target.value) / 100 }))}
              onPointerUp={(e) => commit(k, Number((e.target as HTMLInputElement).value) / 100)}
              onKeyUp={(e) => commit(k, Number((e.target as HTMLInputElement).value) / 100)}
            />
            <span className={styles.sectorVal} data-tier={tier}>
              {Math.round(v * 100)}%
            </span>
            <small>
              {row ? `${fmtMoney(row.spend)}/mês · efeito ×${row.effect.toFixed(2)} · ` : ""}
              {SECTOR_EFFECT[k]}
            </small>
          </div>
        );
      })}
      {!m5.sectors && !store.snap?.sectors && <p className={styles.muted}>Os setores valem 60% até o reino ajustar.</p>}
    </div>
  );
}

/** Phone landscape (short screen): charts shrink so the cards below them are reachable. */
function useShortScreen(): boolean {
  const [short, setShort] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-height: 520px)");
    const on = () => setShort(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return short;
}

function rangeTitle(m: number): string {
  return m >= 120 ? "dez anos" : `${m} meses`;
}

function Budget({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const short = useShortScreen();
  const h = store.history;
  const n = h?.n ?? 0;
  const b = (s.forecast ?? s.budget);
  const net = new Float32Array(n);
  if (h) for (let i = 0; i < n; i++) net[i] = h.income[i] - h.expense[i];
  return (
    <div className={styles.grid2}>
      <Card title="Orçamento por setor" wide first>
        <SectorSliders store={store} />
      </Card>
      <Card title={`Receitas e despesas (${rangeTitle(store.range)})`} wide>
        <StackedArea
          series={h ? [{ label: "Despesas", color: "#a8321e", values: h.expense.subarray(0, n) }, { label: "Saldo", color: "#3f7a3a", values: net.map((v) => Math.max(0, v)) }] : []}
          height={short ? 96 : 180}
          fmt={fmtMoney}
          xLabel={monthLabel(store)} tail={store.range}
        />
        <p className={styles.muted}>A pilha toda é a receita do mês, com as oficinas da Coroa e os saques; o verde é o que sobra para o Tesouro.</p>
      </Card>
      {b && (
        <>
          <Card title="Receitas do mês">
            <Donut items={incomeItems(b)} fmt={fmtMoney} center={<><b>{fmtMoney(itemsTotal(incomeItems(b)))}</b><span>receita</span></>} />
          </Card>
          <Card title="Despesas do mês">
            <Donut items={expenseItems(b)} fmt={fmtMoney} center={<><b>{fmtMoney(itemsTotal(expenseItems(b)))}</b><span>despesa</span></>} />
          </Card>
        </>
      )}
      {s.taxes?.soldValue && <SalesTaxBase s={s} />}
      <Card title="Tesouro Real" wide>
        <LineChart series={h ? [{ label: "Tesouro", color: "#c99a2e", values: h.treasury.subarray(0, n) }] : []} height={short ? 90 : 140} fmt={fmtMoney} xLabel={monthLabel(store)} tail={store.range} />
      </Card>
    </div>
  );
}

/** Where the "Impostos sobre bens" line comes from: the goods sold in the realm and their rate. */
function SalesTaxBase({ s }: { s: EconSnapshot }) {
  const t = s.taxes!;
  const rows = GOODS_UI.map((g) => ({ g, sold: t.soldValue[g.id], rate: t.goodRate[g.id] }))
    .filter((x) => x.sold >= 0.05)
    .sort((a, b) => b.sold * Math.max(0, b.rate) - a.sold * Math.max(0, a.rate) || b.sold - a.sold)
    .slice(0, 6);
  return (
    <Card title="De onde vem o imposto sobre bens" wide first>
      <table className={styles.table}>
        <thead>
          <tr><th>Bem</th><th>Vendido no reino/mês</th><th>Alíquota</th><th>Imposto/mês</th></tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={4} className={styles.muted}>Nada vendido no reino no último mês.</td></tr>}
          {rows.map(({ g, sold, rate }) => (
            <tr key={g.id}>
              <td className={styles.goodCell}><GoodIcon good={g.id} size={18} />{g.name}</td>
              <td>{fmtMoney(sold)}</td>
              <td className={rate > 0 ? undefined : styles.muted}>{rate > 0 ? `+${rate}%` : rate < 0 ? `${rate}% (incentivo)` : "0%"}</td>
              <td className={rate > 0 ? styles.good : styles.muted}>{rate > 0 ? `+${fmtMoney((sold * rate) / 100)}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={styles.muted}>O imposto cobra a alíquota sobre tudo o que as cidades do reino compram: cestas do povo, insumos das oficinas, obras e exército. Bens crus saem a 0% por padrão; suba a alíquota na aba Impostos para cobrar deles.</p>
    </Card>
  );
}

// ------------------------------------------------------------------ VIII. Tratados

const STATE_LABEL: Record<TreatyView["state"], string> = { proposed: "Proposto", active: "Em vigor", refused: "Recusado", broken: "Rompido", expired: "Expirado", cancelled: "Cancelado" };

function Treaties({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const [proposing, setProposing] = useState(false);
  return (
    <div className={styles.grid2}>
      <Card title="Tratados comerciais" wide>
        <div className={styles.toolbar}>
          <span className={styles.muted}>Bem, quantidade por mês, preço, duração e de qual feira para qual. Quem recebe paga o <Tip term="frete"><u>frete</u></Tip>. Guerra rompe a rota.</span>
          <button type="button" className={styles.goldBtn} onClick={() => setProposing((p) => !p)}>{proposing ? "Fechar" : "Propor tratado"}</button>
        </div>
        {proposing && <ProposeForm store={store} s={s} onDone={() => setProposing(false)} />}
        <div className={styles.scrollX}>
        <table className={styles.table}>
          <thead>
            <tr><th>Com</th><th>Bem</th><th>Sentido</th><th className={styles.nowrap}>De → Para</th><th>Qtd/mês</th><th>Preço</th><th>Frete</th><th>Progresso</th><th>Estado</th><th /></tr>
          </thead>
          <tbody>
            {s.treaties.length === 0 && <tr><td colSpan={10} className={styles.muted}>Nenhum tratado ainda.</td></tr>}
            {s.treaties.map((t) => {
              const mine = t.fromId === s.polityId;
              const other = mine ? t.toName : t.fromName;
              const weSend = mine ? t.terms.direction === "send" : t.terms.direction === "receive";
              return (
                <tr key={t.id} data-state={t.state}>
                  <td>{other}</td>
                  <td className={styles.goodCell}><GoodIcon good={t.terms.good} size={18} />{GOODS_UI[t.terms.good].name}</td>
                  <td>{weSend ? "exportamos →" : "← importamos"}</td>
                  <td className={styles.routeCell}>
                    <Tip text={`Sai da ${t.exportFeiraName ?? "feira da capital de quem vende"} e chega à ${t.importFeiraName ?? "feira da capital de quem compra"}${t.freightKm !== undefined ? (t.freightKm >= 0 ? `, ${fmtNum(t.freightKm)} km pela [[teia-de-comercio|teia]]` : ", sem caminho pela teia (frete pela linha reta × 1,5)") : ""}. Bandos trocam do acampamento.`}>
                      <span>{t.exportFeiraName ?? "capital"} <i className={styles.routeArrow}>→</i> {t.importFeiraName ?? "capital"}</span>
                    </Tip>
                  </td>
                  <td>{fmtNum(t.terms.qty, 1)}</td>
                  <td>{fmtNum(t.terms.price, 2)}</td>
                  <td className={styles.num}>
                    {t.freightPerMonth !== undefined ? (
                      <Tip text={`[[frete|Frete]] estimado na quantidade cheia: ${fmtMoney(t.freightPerMonth)} moedas/mês${t.freightLast ? ` (no último mês: ${fmtMoney(t.freightLast)})` : ""}. Paga ${weSend ? "quem compra (eles)" : "quem recebe: nós"}; se quem recebe é um bando, paga quem vende.`}>
                        <span>{fmtMoney(t.freightPerMonth)}</span>
                      </Tip>
                    ) : (
                      <span className={styles.muted}>—</span>
                    )}
                  </td>
                  <td><Meter value={t.monthsDone} max={t.terms.months} color="#c99a2e" /> <small className={styles.muted}>{t.monthsDone}/{t.terms.months}</small></td>
                  <td><span className={styles.stateChip} data-state={t.state}>{STATE_LABEL[t.state]}</span></td>
                  <td>
                    {t.awaitingPlayer ? (
                      <span className={styles.answerBtns}>
                        <button type="button" className={styles.goldBtn} onClick={() => void store.order({ kind: "answerTreaty", polityId: s.polityId, treatyId: t.id, accept: true }, "treatySeal")}>Aceitar</button>
                        <button type="button" className={styles.inkBtn} onClick={() => void store.order({ kind: "answerTreaty", polityId: s.polityId, treatyId: t.id, accept: false }, "close")}>Recusar</button>
                      </span>
                    ) : t.state === "active" ? (
                      <button type="button" className={styles.inkBtn} onClick={() => void store.order({ kind: "cancelTreaty", polityId: s.polityId, treatyId: t.id }, "crack")}>Cancelar</button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </Card>
    </div>
  );
}

export function ProposeForm({ store, s, onDone, initialTarget }: { store: EconStore; s: EconSnapshot; onDone: () => void; initialTarget?: number }) {
  const hud = attachSimHud(store.bus);
  const partners = useMemo(() => {
    const ids = new Map<number, string>();
    for (const t of s.treaties) {
      if (t.fromId !== s.polityId) ids.set(t.fromId, t.fromName);
      if (t.toId !== s.polityId) ids.set(t.toId, t.toName);
    }
    for (const f of s.feiras) if (f.polityId !== s.polityId && !ids.has(f.polityId)) ids.set(f.polityId, hud.polity(f.polityId)?.name ?? `Reino ${f.polityId}`);
    // M5: undiscovered peoples never appear in lists (GDD §6c "Exploração e névoa"). Every known people
    // trades, bands and tribes too (GDD §6c 2026-12-02): the nearest 40 to our capital.
    const m5 = attachM5(store.bus);
    const me = hud.polity(s.polityId);
    const near = hud.polities
      .filter((p) => p.id !== s.polityId && !ids.has(p.id) && m5.knows(p.id))
      .map((p) => ({ p, d: me ? Math.hypot(p.capitalLon - me.capitalLon, p.capitalLat - me.capitalLat) : 0 }))
      .sort((a, b) => a.d - b.d || a.p.id - b.p.id)
      .slice(0, 40);
    for (const { p } of near) ids.set(p.id, p.name);
    if (initialTarget && !ids.has(initialTarget)) ids.set(initialTarget, hud.polity(initialTarget)?.name ?? `Povo ${initialTarget}`);
    const tag = (id: number) => {
      const st = hud.polity(id)?.stage;
      return st === "band" ? " (bando)" : st === "tribe" ? " (tribo)" : "";
    };
    return [...ids.entries()].filter(([id]) => id === initialTarget || m5.knows(id)).map(([id, n]) => [id, n + tag(id)] as [number, string]);
  }, [s, hud, initialTarget, store.bus]);
  const [target, setTarget] = useState(initialTarget || (partners[0]?.[0] ?? 0));
  const [good, setGood] = useState(store.proposeGood >= 0 ? store.proposeGood : store.good);
  const [qty, setQty] = useState(10);
  const [months, setMonths] = useState(24);
  const [dir, setDir] = useState<"send" | "receive">("send");
  const marketPrice = s.feiras[0]?.price[good] ?? GOODS_UI[good].basePrice;
  // M5 Teia: "Sua feira" / "Feira deles" (seat settlement ids), pre-filled by teiaPick, editable.
  const teia = store.teia;
  const mine = useMemo(() => ownFeiras(s, teia), [s, teia]);
  const theirs = useMemo(() => (target ? feirasOfPolity(s, teia, target) : []), [s, teia, target]);
  const auto = pickTreatyFeiras(mine, theirs, good, dir === "receive");
  const [ownPick, setOwnPick] = useState<number | null>(null);
  const [theirPick, setTheirPick] = useState<number | null>(null);
  const ownSeat = ownPick !== null && mine.some((o) => o.seat === ownPick) ? ownPick : auto.own;
  const theirSeat = theirPick !== null && theirs.some((o) => o.seat === theirPick) ? theirPick : auto.their;
  const [price, setPrice] = useState<number | null>(null);
  const p = price ?? Math.round(marketPrice * 100) / 100;
  /** What a realm's Feiras do with a good last month: supply, demand, surplus (+) or shortage (−). */
  const balanceOf = (pid: number, g: number) => {
    let sup = 0;
    let dem = 0;
    const names: string[] = [];
    for (const f of s.feiras) {
      if (f.polityId !== pid) continue;
      sup += f.supply[g];
      dem += f.demand[g];
      names.push(f.name);
    }
    return { sup, dem, net: sup - dem, names };
  };
  const goodName = GOODS_UI[good].name.toLowerCase();
  const tName = partners.find(([id]) => id === target)?.[1] ?? "";
  const tPol = target ? hud.polity(target) : null;
  const tBand = tPol?.stage === "band";
  const ownOpt = mine.find((o) => o.seat === ownSeat) ?? mine[0];
  const theirOpt = theirs.find((o) => o.seat === theirSeat) ?? theirs[0];
  const fKm = ownOpt && theirOpt ? teiaKm(teia, ownOpt.id, theirOpt.id) : -1;
  const fStraight = ownOpt && tPol ? straightKm(ownOpt.lon, ownOpt.lat, theirOpt?.lon ?? tPol.capitalLon, theirOpt?.lat ?? tPol.capitalLat) : 0;
  const fMonth = previewFreight(qty, tBand ? -1 : fKm, fStraight);
  const tb = target ? balanceOf(target, good) : null;
  // A band has no Feira: it sells its herds and hunt (1 per 200 people a month) and buys at a fair price.
  const bandSup = tBand && tPol ? (BAND_GOODS.includes(good) ? tPol.pop / 200 : 0) : 0;
  // A band buyer's purse is not visible: never promise its yes (fit unknown).
  const fit = !tb ? null : tBand ? (dir === "receive" ? bandSup >= qty && p >= GOODS_UI[good].basePrice : p <= GOODS_UI[good].basePrice * 1.1 ? null : false) : dir === "receive" ? tb.net > 0.05 : tb.net < -0.05;
  const fitText = !tb
    ? ""
    : tBand
      ? dir === "receive"
        ? bandSup > 0
          ? `Bando nômade: troca o que caça e cria. Oferece até ~${fmtNum(bandSup, 1)}/mês de ${goodName}, a preço justo (≥ ${fmtMoney(GOODS_UI[good].basePrice)}).`
          : `Bando nômade: só oferece peixe, gado, frutas, madeira, lã e cavalos. ${GOODS_UI[good].name} eles não têm.`
        : `Bando nômade: compra ${goodName} se o preço for justo (até ${fmtMoney(GOODS_UI[good].basePrice * 1.1)}) e se tiver Riqueza para pagar.`
      : dir === "receive"
      ? tb.net > 0.05
        ? `${tName} tem ${goodName} de sobra: ~${fmtNum(tb.net, 1)}/mês (${tb.names.join(", ")}). Peça até isso.`
        : tb.sup > 0.05
          ? `${tName} produz ${fmtNum(tb.sup, 1)}/mês de ${goodName}, mas consome ${fmtNum(tb.dem, 1)}: quase nada sobra, devem recusar.`
          : `${tName} não produz ${goodName}: não há o que importar deles.`
      : tb.net < -0.05
        ? `${tName} precisa de ${goodName}: falta ~${fmtNum(-tb.net, 1)}/mês nas feiras deles.`
        : `${tName} não tem falta de ${goodName}: devem recusar a compra.`;
  const flyToTarget = () => {
    const pi = hud.polity(target);
    if (!pi) return;
    store.bus.emit("flyTo", { lon: pi.capitalLon, lat: pi.capitalLat, widthKm: 420 });
    onDone();
  };
  if (partners.length === 0)
    return (
      <p className={styles.blockNote}>
        <b>Nenhum povo para negociar.</b> Tratados comerciais valem com qualquer povo que vocês já conhecem (reinos, tribos e bandos). Explore com unidades (Explorador) para encontrar vizinhos.
      </p>
    );
  return (
    <form
      className={styles.propose}
      onSubmit={(e) => {
        e.preventDefault();
        // Feiras by role: the exporter's Feira the goods leave from, the importer's they arrive at.
        const exportFeira = dir === "send" ? ownOpt?.seat : tBand ? undefined : theirOpt?.seat;
        const importFeira = dir === "send" ? (tBand ? undefined : theirOpt?.seat) : ownOpt?.seat;
        void store.order({ kind: "proposeTreaty", polityId: s.polityId, targetId: target, terms: { good, qty, price: p, months, direction: dir, exportFeira, importFeira } }, "letter").then((ok) => ok && onDone());
      }}
    >
      <label>Reino<select value={target} onChange={(e) => setTarget(Number(e.target.value))}>{partners.map(([id, name]) => {
        const b = balanceOf(id, good);
        const tag = dir === "receive" ? (b.net > 0.05 ? ` · sobra ${fmtNum(b.net, 1)}` : " · sem sobra") : b.net < -0.05 ? ` · falta ${fmtNum(-b.net, 1)}` : " · sem falta";
        return <option key={id} value={id}>{name}{tag}</option>;
      })}</select></label>
      <label>Sentido
        <div className={styles.segmented}>
          <button type="button" aria-pressed={dir === "send"} onClick={() => setDir("send")}>Exportar</button>
          <button type="button" aria-pressed={dir === "receive"} onClick={() => setDir("receive")}>Importar</button>
        </div>
      </label>
      <label>Bem<select value={good} onChange={(e) => { setGood(Number(e.target.value)); setPrice(null); }}>{GOODS_UI.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      <label>Qtd/mês<input type="number" min={1} max={500} value={qty} onChange={(e) => setQty(Math.max(1, Number(e.target.value)))} /></label>
      <label>Preço<input type="number" min={0.1} step={0.1} value={p} onChange={(e) => setPrice(Number(e.target.value))} /><small className={styles.muted}>Feira: {fmtNum(marketPrice, 2)}</small></label>
      <label>Meses<input type="number" min={6} max={120} value={months} onChange={(e) => setMonths(Number(e.target.value))} /></label>
      {mine.length > 0 && (
        <label>
          <Tip text={dir === "receive" ? "A feira nossa onde o bem chega. Já vem marcada a que mais precisa dele; dá para trocar." : "A feira nossa de onde o bem sai. Já vem marcada a que tem mais sobra; dá para trocar."}>
            <span>Sua feira</span>
          </Tip>
          <select value={ownOpt?.seat ?? 0} onChange={(e) => setOwnPick(Number(e.target.value))}>
            {mine.map((o) => <option key={o.seat} value={o.seat}>{o.name}</option>)}
          </select>
        </label>
      )}
      <label>
        <Tip text={tBand ? "Um bando não tem feira: troca do próprio acampamento." : dir === "receive" ? "A feira deles de onde o bem sai. Já vem marcada a que tem mais sobra." : "A feira deles onde o bem chega. Já vem marcada a que mais precisa dele."}>
          <span>Feira deles</span>
        </Tip>
        {tBand || theirs.length === 0 ? (
          <span className={styles.feiraFixed}>{tBand ? "o acampamento" : "feira da capital deles"}</span>
        ) : (
          <select value={theirOpt?.seat ?? 0} onChange={(e) => setTheirPick(Number(e.target.value))}>
            {theirs.map((o) => <option key={o.seat} value={o.seat}>{o.name}</option>)}
          </select>
        )}
      </label>
      <p className={styles.freightNote}>
        <i className={styles.freightIcon} aria-hidden />
        <Tip term="frete">
          <span>
            Frete ≈ <b>{fmtMoney(fMonth)}</b> moedas/mês, pago por quem recebe{tBand ? (dir === "receive" ? " (nós)" : " — como quem recebe é o acampamento, pagamos nós") : dir === "receive" ? " (nós)" : " (eles)"}
            {" · "}
            {fKm >= 0 ? `${fmtNum(fKm)} km pela teia` : `${fmtNum(fStraight * 1.5)} km (linha reta × 1,5)`}
          </span>
        </Tip>
      </p>
      {tb && (
        <p className={styles.fitNote} data-ok={fit ? "true" : "false"}>
          <GoodIcon good={good} size={18} />
          <span>{fitText}</span>
          <button type="button" className={styles.reachBtn} onClick={flyToTarget}>◎ Ver {tName} no mapa</button>
        </p>
      )}
      <div className={styles.proposeSum}>
        Valor: <b>{fmtMoney(qty * p)}</b>/mês · total {fmtMoney(qty * p * months)}
        <button type="submit" className={styles.goldBtn}>Enviar carta</button>
      </div>
    </form>
  );
}

export { KIND_LABEL };
