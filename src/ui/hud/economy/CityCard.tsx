"use client";

/**
 * City card (ui-econ): the settlement's lots as a grid of plots — each with its building, level,
 * method (with the Idea seal that unlocked it), staffing, efficiency and profit; an empty plot opens
 * the build menu (filtered by kind, with costs and what it needs); the method switcher shows locked
 * methods with the Idea that unlocks them. Side column: strata (pop, wage, employment, SoL),
 * instruction and the celeiro (stock with monthly balance).
 */
import { useState } from "react";
import { BUILDINGS, DEPOSIT_GOOD } from "@/game/sim/economy/catalog";
import { AREA_POTENTIAL, GOOD_COUNT, STRATUM_LABEL, type BuildingDef, type BuildingKind, type CityEconView, type LotView, type MethodDef } from "@/game/sim/economy/types";
import { Meter } from "./charts";
import GoodIcon from "./GoodIcon";
import { GOODS_UI, KIND_COLOR, KIND_LABEL, fmtMoney, fmtNum, ideaLabel } from "./meta";
import type { EconStore } from "./econStore";
import { methodMarginUi } from "./Windows";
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
                  <span key={g} className={styles.celeiroItem} role="button" tabIndex={0} onClick={() => store.openWindow({ kind: "good", id: g })} title={`${GOODS_UI[g].name}: ${fmtNum(c.stock[g], 1)} (${bal >= 0 ? "+" : ""}${fmtNum(bal, 1)}/mês)`}>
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
  const b = l.building >= 0 ? BUILDINGS[l.building] : null;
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

function io(m: MethodDef, depGood = -1): string {
  const ins = m.inputs.map(({ good: g, qty: q }) => `${fmtNum(q, q < 1 ? 1 : 0)} ${GOODS_UI[g]?.name.toLowerCase() ?? "?"}`).join(" + ");
  const outs = m.institution
    ? m.blurb
    : m.outputs.map(({ good, qty: q }) => {
        const g = good === DEPOSIT_GOOD ? depGood : good;
        return `${fmtNum(q, q < 1 ? 1 : 0)} ${g < 0 ? "minério" : GOODS_UI[g].name.toLowerCase()}`;
      }).join(" + ");
  return `${ins || "—"} ⇒ ${outs}`;
}

function LotDetail({ store, c, l, onDone }: { store: EconStore; c: CityEconView; l: LotView; onDone: () => void }) {
  const b = BUILDINGS[l.building];
  const pid = store.player;
  const [confirmDemolish, setConfirm] = useState(false);
  const depGood = l.depositId >= 0 ? (store.deposits.find((d) => d.id === l.depositId)?.good ?? -1) : -1;
  const f = store.snap?.feiras.find((x) => x.id === c.feira) ?? store.snap?.feiras[0];
  const price = (g: number) => f?.price[g] ?? GOODS_UI[g].basePrice;
  return (
    <div className={styles.lotDetail}>
      <div className={styles.lotDetailHead}>
        <b>{b.name}</b> <span className={styles.muted}>nível {l.level} · {l.owner === 0 ? "da Coroa" : l.owner === 1 ? "dos artesãos" : "dos letrados"}</span>
        <span className={styles.grow} />
        <span>Empregados <Meter value={l.staff} /></span>
        <span>Eficiência <b>{Math.round(l.eff * 100)}%</b></span>
        <button type="button" className={styles.linkBtn} onClick={() => store.openWindow({ kind: "building", id: l.building, settlementId: c.settlementId, lot: l.lot })}>
          Comparar métodos ›
        </button>
      </div>
      <h4>Métodos de produção</h4>
      <div className={styles.methods}>
        {b.methods.map((m, i) => {
          const unlocked = !!(l.methodsMask & (1 << i));
          const active = l.method === i;
          const idea = ideaLabel(m.idea);
          const mg = methodMarginUi(m, price, c.wage, depGood);
          return (
            <button
              type="button"
              key={m.key}
              className={styles.method}
              aria-pressed={active}
              disabled={!unlocked || active}
              data-locked={!unlocked}
              onClick={() => void store.order({ kind: "setMethod", polityId: pid, settlementId: c.settlementId, lot: l.lot, method: i }, "stamp")}
            >
              <b>{m.name}</b>
              <small>{io(m, depGood)}</small>
              <small className={styles.muted}>{m.workers[0]} camp. · {m.workers[1]} art. · {m.workers[2]} letr.{m.tools ? ` · ${fmtNum(m.tools, 1)} ferr.` : ""}</small>
              {!m.institution && <small className={mg.profit >= 0 ? styles.good : styles.bad}>≈ {mg.profit >= 0 ? "+" : ""}{fmtMoney(mg.profit)}/nível</small>}
              {idea ? <span className={styles.ideaSeal} style={{ borderColor: idea.color }}>{unlocked ? "✓ " : "requer "}{idea.name}</span> : <span className={styles.ideaSeal}>sempre</span>}
            </button>
          );
        })}
      </div>
      <div className={styles.lotActions}>
        {l.level < b.maxLevel && (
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
  const [kind, setKind] = useState<BuildingKind>("extracao");
  const pid = store.player;
  const near = store.deposits.filter((d) => c.deposits.includes(d.id) && !d.exhausted);
  const depositFor = (b: BuildingDef) => (b.source?.type === "deposit" ? near.find((d) => (b.source as { goods: number[] }).goods.includes(d.good)) : undefined);
  const avail = (b: BuildingDef) => {
    const src = b.source;
    if (!src) return true;
    if (src.type === "area") return (c.area[AREA_POTENTIAL[src.potential]] ?? 0) > 0.05;
    return !!depositFor(b);
  };
  const need = (b: BuildingDef) => {
    const src = b.source;
    if (!src) return b.coastal ? "só no litoral" : "";
    if (src.type === "area") return `terra: ${AREA_LABEL[AREA_POTENTIAL[src.potential]].toLowerCase()}`;
    return `jazida de ${src.goods.map((g) => GOODS_UI[g].name.toLowerCase()).join(" ou ")}`;
  };
  return (
    <div className={styles.buildMenu}>
      <div className={styles.segmented}>
        {(["extracao", "oficina", "instituicao"] as const).map((k) => (
          <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      <div className={styles.buildList}>
        {BUILDINGS.filter((b) => b.kind === kind).map((b) => {
          const ok = avail(b);
          const m0 = b.methods[0];
          const idea = ideaLabel(b.idea ?? m0.idea);
          const dep = depositFor(b);
          return (
            <button
              type="button"
              key={b.key}
              className={styles.buildItem}
              disabled={!ok}
              style={{ ["--k" as string]: KIND_COLOR[b.kind] }}
              onClick={() => void store.order({ kind: "buildInLot", polityId: pid, settlementId: c.settlementId, lot, buildingKey: b.key, depositId: dep?.id }, "cityGrow").then((r) => r && onDone())}
              onContextMenu={(e) => {
                e.preventDefault();
                store.openWindow({ kind: "building", id: b.id });
              }}
            >
              <b>{b.name}</b>
              <small>{io(m0, dep?.good ?? -1)}</small>
              <small className={styles.muted}>{ok ? need(b) : `precisa de ${need(b)}`} · {b.cost.goods.map((x) => `${x.qty} ${GOODS_UI[x.good].name.toLowerCase()}`).join(" + ")}</small>
              {idea && <span className={styles.ideaSeal} style={{ borderColor: idea.color }}>{idea.name}</span>}
            </button>
          );
        })}
      </div>
      <p className={styles.muted}>Custo por nível em bens do celeiro e pontos de obra. Botão direito num prédio: tabela de métodos.</p>
    </div>
  );
}
