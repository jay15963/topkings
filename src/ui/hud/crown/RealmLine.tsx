"use client";

/**
 * The realm's numbers on the TopBar plate (redone 2026-12-02, user request): Tesouro with this month's
 * balance, the real food in the realm's stores with its monthly balance, people, mão de obra (now/max),
 * hosts, Autoridade and Lume. Every number has a tooltip saying what it is and where it comes from, and
 * flickers gold when it changes (re-keyed on its shown text).
 */
import type { Bus } from "@/game/core/bus";
import type { RealmEconomy } from "@/game/sim/types";
import { GOOD } from "@/game/sim/economy/types";
import { attachEcon, useEcon } from "../economy/econStore";
import { Tip } from "../codex/Tip";
import { fmtK } from "./format";
import styles from "./RealmLine.module.css";

/** Goods people eat (the "cesta" of sustento + bread). */
const FOOD = [GOOD.grao, GOOD.peixe, GOOD.gado, GOOD.frutas, GOOD.pao];

function signed(v: number): string {
  const r = Math.round(v);
  return `${r > 0 ? "+" : r < 0 ? "−" : "±"}${fmtK(Math.abs(r))}`;
}

function N({ label, value, delta, tip, wide, warn }: { label: string; value: string; delta?: number | null; tip: string; wide?: boolean; warn?: boolean }) {
  return (
    <Tip text={tip} className={styles.item} side="below">
      <span className={styles.inner} data-wide={wide || undefined} data-warn={warn || undefined}>
        <span className={styles.label}>{label}</span>
        <span className={styles.value} key={value}>
          {value}
        </span>
        {delta !== undefined && delta !== null && (
          <span className={styles.delta} data-sign={delta > 0.5 ? "up" : delta < -0.5 ? "down" : "flat"} key={`d${Math.round(delta)}`}>
            {delta > 0.5 ? "▲" : delta < -0.5 ? "▼" : "•"}
            {signed(delta)}
          </span>
        )}
      </span>
    </Tip>
  );
}

export default function RealmLine({ realm, bus }: { realm: RealmEconomy; bus: Bus }) {
  const econ = attachEcon(bus);
  useEcon(econ);
  const s = econ.snap && econ.snap.polityId === realm.polityId ? econ.snap : null;
  const bud = s ? (s.forecast ?? s.budget) : null;
  const net = bud ? bud.net : realm.riquezaNet;
  let food = 0;
  let foodNet = 0;
  if (s) for (const g of FOOD) {
    food += s.stock[g] ?? 0;
    foodNet += (s.produced[g] ?? 0) - (s.consumed[g] ?? 0);
  }
  const people = s ? s.strataPop[0] + s.strataPop[1] + s.strataPop[2] : 0;
  return (
    <span className={styles.root}>
      <N
        label="Tesouro"
        value={fmtK(realm.riqueza)}
        delta={net}
        warn={realm.riqueza < 0 || net < 0}
        tip={`**Riqueza no Tesouro.** O número pequeno é o saldo do mês (receita − despesa): ${signed(net)} por mês. Detalhes e impostos no [[livro-de-contas|Livro de Contas]].`}
      />
      <N
        label="Comida"
        value={s ? fmtK(food) : "—"}
        delta={s ? foodNet : null}
        warn={!!s && (foodNet < 0 || food < 1)}
        tip={`**Comida guardada nos celeiros do reino** (grão, peixe, gado, frutas e pão). O número pequeno é o balanço do último mês: produção menos consumo (${s ? signed(foodNet) : "—"}). Abaixo de zero, os estoques minguam e vem a fome.`}
      />
      <N label="Povo" value={s ? fmtK(people) : "—"} wide tip="**Gente do reino**: camponeses, artesãos e letrados de todas as cidades." />
      <N
        label="Mão de obra"
        value={`${fmtK(realm.maoDeObra)}/${fmtK(realm.maoDeObraMax)}`}
        warn={realm.maoDeObra < 80}
        wide
        tip="**Mão de obra** disponível / máxima: os braços que você pode pôr em armas. Unidades e frotas gastam; ela volta com o tempo (8% do povo)."
      />
      <N label="Hostes" value={`${realm.armies}/${realm.armyLimit}`} wide tip="**Hostes em campo** / limite do seu estágio. Unidades se constroem na janela da cidade." />
      <N
        label="Autoridade"
        value={`${Math.round(realm.autoridade)}%`}
        warn={realm.autoridade < 25}
        tip="**Autoridade**: capital político. Declarar guerra, erguer hostes e mandar colonos gastam; abaixo de 25% você não declara guerra."
      />
      <N label="Lume" value={fmtK(realm.lume)} tip={`**Lume**: a força dos Numes no seu povo (+${fmtK(realm.lumeIncome)} por ano). Paga Prodígios e Relicários.`} />
    </span>
  );
}
