"use client";

/**
 * The stock table (ui-econ): one good per row, grouped — stock, production, consumption, balance, months
 * of stock and a trend sparkline. The national stock (Livro de Contas, tab Estoque) and the Feira card
 * (Windows.tsx, page Estoque) both draw it; only the numbers fed in change (realm totals, one town, or
 * the towns of one Feira summed).
 */
import { GOOD_COUNT, GOOD_GROUP_LABEL } from "@/game/sim/economy/types";
import type { CityEconView } from "@/game/sim/economy/types";
import { Sparkline } from "./charts";
import GoodIcon from "./GoodIcon";
import { GOODS_UI, GROUP_ORDER, fmtNum } from "./meta";
import type { EconStore } from "./econStore";
import { Tip } from "../codex/Tip";
import styles from "./Economy.module.css";

/** Per-good series out of a row-major n × GOOD_COUNT history array. */
export function goodSeries(arr: Float32Array | undefined, n: number, good: number): Float32Array {
  const out = new Float32Array(n);
  if (!arr) return out;
  for (let i = 0; i < n; i++) out[i] = arr[i * GOOD_COUNT + good];
  return out;
}

/** Stock, production and consumption of a set of towns, summed (GOOD_COUNT each). */
export function sumTowns(towns: readonly CityEconView[]): { stock: Float32Array; prod: Float32Array; cons: Float32Array } {
  const stock = new Float32Array(GOOD_COUNT);
  const prod = new Float32Array(GOOD_COUNT);
  const cons = new Float32Array(GOOD_COUNT);
  for (const c of towns)
    for (let g = 0; g < GOOD_COUNT; g++) {
      stock[g] += c.stock[g] ?? 0;
      prod[g] += c.produced[g] ?? 0;
      cons[g] += c.consumed[g] ?? 0;
    }
  return { stock, prod, cons };
}

/** Trend of one good out of the HUD's monthly Feira samples (oldest first). */
export function feiraTrend(samples: readonly Float32Array[] | undefined, good: number): Float32Array {
  const out = new Float32Array(samples?.length ?? 0);
  if (samples) for (let i = 0; i < samples.length; i++) out[i] = samples[i][good];
  return out;
}

const HEAD_TIP = {
  stock: "Unidades guardadas agora nos [[celeiro|celeiros]].",
  prod: "Unidades produzidas no último mês (oficinas, campos, minas).",
  cons: "Unidades usadas no último mês: cestas do povo, insumos das oficinas, obras e exército.",
  bal: "Produção menos consumo, por mês. Negativo: o estoque está diminuindo.",
  months: "Quantos meses o estoque dura no consumo atual, sem produzir nada. Abaixo de 2 fica em vermelho.",
} as const;

export function StockTable({
  store,
  stock,
  prod,
  cons,
  trend,
  prodLabel = "Produção",
  consLabel = "Consumo",
}: {
  store: EconStore;
  stock: ArrayLike<number>;
  prod: ArrayLike<number>;
  cons: ArrayLike<number>;
  /** Trend series of a good (oldest first); null hides the sparkline. */
  trend: (good: number) => ArrayLike<number> | null;
  prodLabel?: string;
  consLabel?: string;
}) {
  return (
    <table className={`${styles.table} ${styles.stockTable}`}>
      <thead>
        <tr>
          <th>Bem</th>
          <th><Tip text={HEAD_TIP.stock}>Estoque</Tip></th>
          <th><Tip text={prodLabel === "Produção" ? HEAD_TIP.prod : "Unidades oferecidas na feira no último mês."}>{prodLabel}</Tip></th>
          <th><Tip text={consLabel === "Consumo" ? HEAD_TIP.cons : "Unidades procuradas na feira no último mês."}>{consLabel}</Tip></th>
          <th><Tip text={HEAD_TIP.bal}>Saldo</Tip></th>
          <th><Tip text={HEAD_TIP.months}>Meses</Tip></th>
          <th>Tendência</th>
        </tr>
      </thead>
      {GROUP_ORDER.map((grp) => (
        <tbody key={grp}>
          <tr className={styles.groupRow}><td colSpan={7}>{GOOD_GROUP_LABEL[grp]}</td></tr>
          {GOODS_UI.filter((g) => g.group === grp).map((g) => {
            const bal = prod[g.id] - cons[g.id];
            const months = cons[g.id] > 0.01 ? stock[g.id] / cons[g.id] : Infinity;
            const t = trend(g.id);
            return (
              <tr key={g.id} className={styles.rowLink} onClick={() => { store.setGood(g.id); store.openWindow({ kind: "good", id: g.id }); }}>
                <td className={styles.goodCell}><GoodIcon good={g.id} />{g.name}</td>
                <td>{fmtNum(stock[g.id], stock[g.id] < 10 ? 1 : 0)}</td>
                <td>{fmtNum(prod[g.id], 1)}</td>
                <td>{fmtNum(cons[g.id], 1)}</td>
                <td className={bal >= 0 ? styles.good : styles.bad}>{bal >= 0 ? "+" : "−"}{fmtNum(Math.abs(bal), 1)}</td>
                <td className={months < 2 ? styles.bad : undefined}>{Number.isFinite(months) ? fmtNum(months, 1) : "∞"}</td>
                <td>{t && <Sparkline values={t} color={g.color === "#f0ead6" || g.color === "#e8e4da" ? "#8a7a5a" : g.color} />}</td>
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}
