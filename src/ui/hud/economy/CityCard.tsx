"use client";

/**
 * City card (ui-econ): the settlement's lots as a grid of plots — each with its building, level,
 * method (with the Idea seal that unlocked it), staffing, efficiency and profit; an empty plot opens
 * the build menu (filtered by kind, with costs and what it needs); the method switcher shows locked
 * methods with the Idea that unlocks them. Side column: strata (pop, wage, employment, SoL),
 * instruction and the celeiro (stock with monthly balance).
 */
import { useState } from "react";
import { GOOD_COUNT, STRATUM_LABEL, type CityEconView, type LotView } from "@/game/sim/economy/types";
import { Meter } from "./charts";
import GoodIcon from "./GoodIcon";
import { BUILDINGS_UI, GOODS_UI, KIND_COLOR, KIND_LABEL, fmtMoney, fmtNum, ideaLabel, type BuildingMeta, type MethodMeta } from "./meta";
import type { EconStore } from "./econStore";
import styles from "./Economy.module.css";

const AREA_LABEL = ["Campos", "Pasto", "Pomar", "Pesca", "Mata", "Rocha", "Barro"];
const STRATA_COLOR = ["#7fa35a", "#c9804a", "#5d7fa3"];

export default function CityCard({ store }: { store: EconStore }) {
  const c = store.cities.find((x) => x.settlementId === store.cityId);
  const [lotSel, setLotSel] = useState(-1);
  if (!c) return null;
  const close = () => {
    setLotSel(-1);
    store.setCity(0);
  };
  const sel = lotSel >= 0 ? c.lots[lotSel] : null;
  const pop = c.strataPop[0] + c.strataPop[1] + c.strataPop[2];
  return (
    <section className={styles.cityCard} role="dialog" aria-label={`Economia de ${c.name}`}>
      <header className={styles.cityHead}>
        <div>
          <span className={styles.ledgerKicker}>Lotes e celeiro</span>
          <h2>{c.name}</h2>
          <span className={styles.muted}>{fmtNum(pop)} habitantes · obra {fmtNum(c.obraCap)}/mês · {c.lots.filter((l) => l.building >= 0).length}/{c.lotsMax} lotes</span>
        </div>
        <button type="button" className={styles.closeBtn} aria-label="Fechar" onClick={close}>✕</button>
      </header>
      <div className={styles.cityBody}>
        <div>
          <div className={styles.lots}>
            {c.lots.map((l) => (
              <Lot key={l.lot} l={l} selected={lotSel === l.lot} onClick={() => setLotSel(lotSel === l.lot ? -1 : l.lot)} />
            ))}
          </div>
          {sel && (sel.building < 0 ? <BuildMenu store={store} c={c} lot={sel.lot} onDone={() => setLotSel(-1)} /> : <LotDetail store={store} c={c} l={sel} onDone={() => setLotSel(-1)} />)}
        </div>
        <aside className={styles.cityAside}>
          <h3>Camadas</h3>
          {[0, 1, 2].map((st) => (
            <div key={st} className={styles.strataLine}>
              <span><i style={{ background: STRATA_COLOR[st] }} />{STRATUM_LABEL[st]}</span>
              <b>{fmtNum(c.strataPop[st])}</b>
              <small>salário {fmtNum(c.wage[st], 1)} · emprego {Math.round(c.employed[st] * 100)}%</small>
              <Meter value={c.sol[st]} max={10} label={`Padrão de vida ${c.sol[st].toFixed(1)}`} />
            </div>
          ))}
          <h3>Instrução</h3>
          <div className={styles.instr}><Meter value={c.instrucao} color="#5d7fa3" /><b>{Math.round(c.instrucao * 100)}%</b></div>
          <h3>Terra ao redor</h3>
          <div className={styles.areaChips}>
            {c.area.map((v, i) => (
              <span key={AREA_LABEL[i]} style={{ ["--a" as string]: v }}>{AREA_LABEL[i]}</span>
            ))}
          </div>
          <h3>Celeiro</h3>
          <div className={styles.celeiro}>
            {Array.from({ length: GOOD_COUNT }, (_, g) => g)
              .filter((g) => c.stock[g] >= 0.5 || c.produced[g] > 0.1)
              .sort((a, b) => c.stock[b] * GOODS_UI[b].basePrice - c.stock[a] * GOODS_UI[a].basePrice)
              .slice(0, 18)
              .map((g) => {
                const bal = c.produced[g] - c.consumed[g];
                return (
                  <span key={g} className={styles.celeiroItem} title={`${GOODS_UI[g].name}: ${fmtNum(c.stock[g], 1)} (${bal >= 0 ? "+" : ""}${fmtNum(bal, 1)}/mês)`}>
                    <GoodIcon good={g} size={20} />
                    <b>{fmtNum(c.stock[g])}</b>
                    <i className={bal >= 0 ? styles.good : styles.bad}>{bal >= 0 ? "▲" : "▼"}</i>
                  </span>
                );
              })}
          </div>
        </aside>
      </div>
    </section>
  );
}

function Lot({ l, selected, onClick }: { l: LotView; selected: boolean; onClick: () => void }) {
  const b = l.building >= 0 ? BUILDINGS_UI[l.building] : null;
  if (!b)
    return (
      <button type="button" className={styles.lot} data-empty aria-pressed={selected} onClick={onClick}>
        <span className={styles.lotPlus}>+</span>
        <small>Lote livre</small>
      </button>
    );
  const m = b.methods[l.method];
  const building = l.progress < 1;
  return (
    <button type="button" className={styles.lot} aria-pressed={selected} onClick={onClick} style={{ ["--k" as string]: KIND_COLOR[b.kind] }}>
      <span className={styles.lotKind}>{KIND_LABEL[b.kind]}</span>
      <b className={styles.lotName}>{b.name}</b>
      <span className={styles.lotLevel}>{"◆".repeat(l.level)}<i>{"◇".repeat(Math.max(0, 5 - l.level))}</i></span>
      <small className={styles.lotMethod}>{m?.name}</small>
      {building ? (
        <span className={styles.lotBuild}><i style={{ width: `${l.progress * 100}%` }} />em obra {Math.round(l.progress * 100)}%</span>
      ) : (
        <span className={styles.lotStats}>
          <span>{Math.round(l.eff * 100)}%</span>
          <span className={l.profit >= 0 ? styles.good : styles.bad}>{l.profit >= 0 ? "+" : ""}{fmtMoney(l.profit)}</span>
        </span>
      )}
      {l.owner > 0 && <span className={styles.lotOwner} title={l.owner === 1 ? "Dos artesãos" : "Dos letrados"}>{l.owner === 1 ? "A" : "L"}</span>}
    </button>
  );
}

function io(m: MethodMeta): string {
  const ins = m.inputs.map(([g, q]) => `${fmtNum(q, q < 1 ? 1 : 0)} ${GOODS_UI[g]?.name.toLowerCase() ?? "?"}`).join(" + ");
  const outs = m.effect ?? m.outputs.map(([g, q]) => `${fmtNum(q, q < 1 ? 1 : 0)} ${g < 0 ? "minério" : GOODS_UI[g].name.toLowerCase()}`).join(" + ");
  return `${ins || "—"} ⇒ ${outs}`;
}

function LotDetail({ store, c, l, onDone }: { store: EconStore; c: CityEconView; l: LotView; onDone: () => void }) {
  const b = BUILDINGS_UI[l.building];
  const pid = store.player;
  const [confirmDemolish, setConfirm] = useState(false);
  return (
    <div className={styles.lotDetail}>
      <div className={styles.lotDetailHead}>
        <b>{b.name}</b> <span className={styles.muted}>nível {l.level} · {l.owner === 0 ? "da Coroa" : l.owner === 1 ? "dos artesãos" : "dos letrados"}</span>
        <span className={styles.grow} />
        <span>Empregados <Meter value={l.staff} /></span>
        <span>Eficiência <b>{Math.round(l.eff * 100)}%</b></span>
      </div>
      <h4>Métodos de produção</h4>
      <div className={styles.methods}>
        {b.methods.map((m, i) => {
          const unlocked = !!(l.methodsMask & (1 << i));
          const active = l.method === i;
          const idea = ideaLabel(m.idea);
          return (
            <button
              type="button"
              key={m.name}
              className={styles.method}
              aria-pressed={active}
              disabled={!unlocked || active}
              data-locked={!unlocked}
              onClick={() => void store.order({ kind: "setMethod", polityId: pid, settlementId: c.settlementId, lot: l.lot, method: i }, "stamp")}
            >
              <b>{m.name}</b>
              <small>{io(m)}</small>
              <small className={styles.muted}>{m.workers[0]} camp. · {m.workers[1]} art. · {m.workers[2]} letr.</small>
              {idea ? <span className={styles.ideaSeal} style={{ borderColor: idea.color }}>{unlocked ? "✓ " : "requer "}{idea.name}</span> : <span className={styles.ideaSeal}>sempre</span>}
            </button>
          );
        })}
      </div>
      <div className={styles.lotActions}>
        {l.level < 5 && (
          <button type="button" className={styles.goldBtn} onClick={() => void store.order({ kind: "buildInLot", polityId: pid, settlementId: c.settlementId, lot: l.lot, buildingKey: b.key }, "cityGrow")}>
            Ampliar para nível {l.level + 1}
          </button>
        )}
        {confirmDemolish ? (
          <button type="button" className={styles.inkBtn} data-danger onClick={() => void store.order({ kind: "demolish", polityId: pid, settlementId: c.settlementId, lot: l.lot }, "crack").then(onDone)}>
            Confirmar demolição
          </button>
        ) : (
          <button type="button" className={styles.inkBtn} onClick={() => setConfirm(true)}>Demolir</button>
        )}
      </div>
    </div>
  );
}

function BuildMenu({ store, c, lot, onDone }: { store: EconStore; c: CityEconView; lot: number; onDone: () => void }) {
  const [kind, setKind] = useState<BuildingMeta["kind"]>("extracao");
  const pid = store.player;
  const avail = (b: BuildingMeta) => {
    if (b.kind !== "extracao") return true;
    const area = ["campos", "pasto", "pomar", "pesca", "mata", "rocha", "barro"].findIndex((k) => b.source.includes(k));
    if (area >= 0) return c.area[area] > 0.05;
    return c.deposits.length > 0 && store.deposits.some((d) => c.deposits.includes(d.id) && b.source.includes(GOODS_UI[d.good].key.slice(0, 4)));
  };
  return (
    <div className={styles.buildMenu}>
      <div className={styles.segmented}>
        {(["extracao", "oficina", "instituicao"] as const).map((k) => (
          <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      <div className={styles.buildList}>
        {BUILDINGS_UI.filter((b) => b.kind === kind).map((b) => {
          const ok = avail(b);
          const m0 = b.methods[0];
          const idea = ideaLabel(m0.idea);
          return (
            <button
              type="button"
              key={b.key}
              className={styles.buildItem}
              disabled={!ok}
              style={{ ["--k" as string]: KIND_COLOR[b.kind] }}
              onClick={() => void store.order({ kind: "buildInLot", polityId: pid, settlementId: c.settlementId, lot, buildingKey: b.key, depositId: b.source.startsWith("jazida") ? c.deposits[0] : undefined }, "cityGrow").then((r) => r && onDone())}
            >
              <b>{b.name}</b>
              <small>{io(m0)}</small>
              <small className={styles.muted}>{ok ? b.source : `precisa de ${b.source}`}</small>
              {idea && <span className={styles.ideaSeal} style={{ borderColor: idea.color }}>{idea.name}</span>}
            </button>
          );
        })}
      </div>
      <p className={styles.muted}>Custo por nível: extração 20 madeira + 5 ferramentas; oficina 30 madeira + 20 pedra + 10 ferramentas; instituição 60 pedra + 30 madeira + 15 ferramentas, mais pontos de obra.</p>
    </div>
  );
}
