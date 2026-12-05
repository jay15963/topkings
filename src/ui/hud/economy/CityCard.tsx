"use client";

/**
 * City window (ui-windows M5: one window per city, replacing CityCard + the realm card's city rows).
 * GDD §6f: a "Revolta" band (RevoltPanel) under the actions: revolt %, causes, Alívio de imposto.
 * Top band: stage and people, focus (Crescer / Construir / Recrutar), relicário, and "Construir
 * unidades" with every unit's cost (Riqueza, mão de obra, bens, tempo; colono: people taken and food
 * per month) and the city's build queue. Below, as in M4:
 *
 * City card (ui-econ): the settlement's lots as a grid of plots — each with its building, level,
 * method (with the Idea seal that unlocked it), staffing, efficiency and profit; an empty plot opens
 * the build menu (filtered by kind, with costs and what it needs); the method switcher shows locked
 * methods with the Idea that unlocks them. Side column: strata (pop, wage, employment, SoL),
 * instruction and the celeiro (stock with monthly balance).
 */
import { setCityArea, type AreaNode } from "@/game/render/territory/store";
import { useMemo, useState } from "react";
import { FOCUS_LABEL, SETTLEMENT_STAGE_LABEL, type SettlementFocus } from "@/game/sim/types";
import { attachCrown, useCrownData, type CrownStore } from "../crown/crownStore";
import { ReliquaryChip } from "../crown/LumeSheets";
import { attachSimHud } from "../simHud";
import { Term, Tip } from "../codex/Tip";
import { IDEAS } from "@/game/sim/ideas/catalog";
import { M5Store, UNIT_DEFAULT_GLYPH, UNIT_GLYPH, attachM5, useM5, type UnitCost } from "../diplo/m5View";
import { BUILDINGS, DEPOSIT_GOOD, costAt } from "@/game/sim/economy/catalog";
import { previewSourcing } from "./teiaPick";
import { AREA_POTENTIAL, DEPOSIT_REACH_KM, GOOD_COUNT, STRATUM_LABEL, type BuildingDef, type BuildingKind, type CityEconView, type LotView, type MethodDef } from "@/game/sim/economy/types";
import { Meter } from "./charts";
import GoodIcon from "./GoodIcon";
import { GOODS_UI, KIND_COLOR, KIND_LABEL, buildCostLabel, fmtMoney, fmtNum, ideaLabel } from "./meta";
import type { EconStore } from "./econStore";
import { methodMarginUi, realmShort } from "./Windows";
import styles from "./Economy.module.css";
import ShipShop from "../navy/ShipShop";
import RevoltPanel from "./RevoltPanel";
import AreaChips, { AREA_LABEL } from "./AreaChips";
import { CITY_FLY_WIDTH_KM } from "../fly";
import { unitDef } from "@/game/sim/war/units";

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
          {c.feiraName && (
            <Tip text={`Esta cidade compra e vende na ${c.feiraName}. As obras da Coroa usam o celeiro daqui e, sem frete, o das outras cidades da mesma feira. Veja [[feiras]] e [[teia-de-comercio|Teia de Comércio]].`}>
              <button
                type="button"
                className={styles.feiraTag}
                onClick={() => {
                  const id = c.feiraNode ?? 0;
                  if (id && (store.snap?.feiras.some((f) => f.id === id) || store.teia?.nodes.some((n) => n.id === id))) store.openWindow({ kind: "feira", id });
                }}
              >
                <i aria-hidden />
                {c.feiraName}
              </button>
            </Tip>
          )}
        </div>
        <button type="button" className={styles.closeBtn} aria-label="Fechar" onClick={close}>✕</button>
      </header>
      <CityActions store={store} sid={c.settlementId} name={c.name} />
      <RevoltPanel bus={store.bus} sid={c.settlementId} name={c.name} />
      <ShipShop bus={store.bus} c={c} />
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
          <h3>
            <Tip text="Quanto da terra num raio em volta da cidade serve a cada Extração. 0% (riscado) recusa a obra; o nível máximo é o % ÷ 20 arredondado para cima e a produção sai × % × 1,5. Veja [[terra-ao-redor]].">
              <span>Terra ao redor</span>
            </Tip>
          </h3>
          <AreaChips values={c.area} />
          <Deposits store={store} c={c} />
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
  const [national, setNational] = useState(false);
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
      {l.level < b.maxLevel && l.progress >= 1 && (
        <div className={styles.upgradeSource}>
          <NationalBox on={national} set={setNational} />
          <SourcingInfo store={store} c={c} goods={costAt(b, l.level + 1).goods} national={national} />
        </div>
      )}
      <div className={styles.lotActions}>
        {l.level < b.maxLevel && (
          <button
            type="button"
            className={styles.goldBtn}
            onClick={() => void store.order({ kind: "buildInLot", polityId: pid, settlementId: c.settlementId, lot: l.lot, buildingKey: b.key, national: national || undefined }, "cityGrow")}
          >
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
  // M5 Teia: "Usar estoque nacional" starts unchecked every time the menu opens (GDD §6d).
  const [national, setNational] = useState(false);
  const pid = store.player;
  const nearDeps = depositsNear(store, c);
  // Usable = cached for this town, not exhausted, within reach and inside our land (GDD §6c 2026-12-02).
  const near = store.deposits.filter((d) => nearDeps.some((x) => x.id === d.id && x.usable));
  const depositFor = (b: BuildingDef) => (b.source?.type === "deposit" ? near.find((d) => (b.source as { goods: number[] }).goods.includes(d.good)) : undefined);
  const stage = settlementOf(store.bus, c.settlementId).stage;
  const small = (b: BuildingDef) => stage < b.minStage;
  const avail = (b: BuildingDef) => {
    if (small(b)) return false;
    const src = b.source;
    if (!src) return true;
    if (src.type === "area") return (c.area[AREA_POTENTIAL[src.potential]] ?? 0) > 0;
    return !!depositFor(b);
  };
  const need = (b: BuildingDef) => {
    if (small(b)) return `porte de ${(SETTLEMENT_STAGE_LABEL[b.minStage] ?? "cidade maior").toLowerCase()}`;
    const src = b.source;
    if (!src) return b.coastal ? "só no litoral" : "";
    if (src.type === "area") return `terra: ${AREA_LABEL[AREA_POTENTIAL[src.potential]].toLowerCase()}`;
    const goods = src.goods.map((g) => GOODS_UI[g].name.toLowerCase()).join(" ou ");
    const dep = depositFor(b);
    if (dep) {
      const n = nearDeps.find((x) => x.id === dep.id);
      return `jazida de ${goods}${n ? ` a ${Math.round(n.km)} km` : ""}`;
    }
    const best = nearDeps.find((x) => (src.goods as number[]).includes(x.good));
    if (!best) return `jazida de ${goods} a até ${DEPOSIT_REACH_KM} km (nenhuma conhecida por perto)`;
    return `jazida de ${goods}: a mais próxima está ${best.why}`;
  };
  return (
    <div className={styles.buildMenu}>
      <div className={styles.segmented}>
        {(["extracao", "oficina", "instituicao"] as const).map((k) => (
          <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      <NationalBox on={national} set={setNational} />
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
              onClick={() =>
                void store
                  .order({ kind: "buildInLot", polityId: pid, settlementId: c.settlementId, lot, buildingKey: b.key, depositId: dep?.id, national: national || undefined }, "cityGrow")
                  .then((r) => r && onDone())
              }
              onContextMenu={(e) => {
                e.preventDefault();
                store.openWindow({ kind: "building", id: b.id });
              }}
            >
              <b>{b.name}</b>
              <small>{io(m0, dep?.good ?? -1)}</small>
              {need(b) && (
                <span className={styles.needChip} data-ok={ok} title={ok ? "Esta cidade tem o que a obra precisa" : "Esta cidade não tem o que a obra precisa"}>
                  {ok ? "✓" : "✗"} {need(b)}
                </span>
              )}
              <small className={styles.muted}>custo {buildCostLabel(b)}</small>
              {ok && <SourcingInfo store={store} c={c} goods={costAt(b, 1).goods} national={national} compact />}
              {idea && <span className={styles.ideaSeal} style={{ borderColor: idea.color }}>{idea.name}</span>}
            </button>
          );
        })}
      </div>
      <p className={styles.muted}>Os bens saem do celeiro desta cidade, depois das outras cidades da mesma feira (sem frete); com <b>Usar estoque nacional</b>, também de cidades de outras feiras, com frete enorme. A Riqueza sai do Tesouro. O 1º nível de extração é só obra e Riqueza. Botão direito num prédio: tabela de métodos.</p>
    </div>
  );
}

// ------------------------------------------------------------------ M5 Teia: national stock for crown builds

/** "Usar estoque nacional" (GDD §6d): off by default; on = missing goods may come from other Feiras with freight. */
function NationalBox({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <Tip term="estoque-nacional">
      <label className={styles.nationalBox} data-on={on || undefined}>
        <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
        <span className={styles.nationalTick} aria-hidden />
        <span>Usar estoque nacional</span>
        <small>{on ? "busca o que falta em outras feiras, com frete enorme" : "só este celeiro e a mesma feira"}</small>
      </label>
    </Tip>
  );
}

/**
 * Where a build's goods would come from (approximate preview of the sim's planSourcing): "celeiro ·
 * feira · outras feiras (frete F)", or the refusal reason with what the national stock has and costs.
 */
function SourcingInfo({ store, c, goods, national, compact }: { store: EconStore; c: CityEconView; goods: readonly { good: number; qty: number }[]; national: boolean; compact?: boolean }) {
  if (!goods.length) return compact ? null : <span className={styles.sourceChip} data-ok="true">sem bens: só obra e Riqueza</span>;
  const capital = store.teia?.ownIds[0] ?? store.snap?.feiras[0]?.id ?? 0;
  const plan = previewSourcing(c, store.cities, goods, store.teia, capital, national);
  let own = 0, same = 0, nat = 0;
  for (const ln of plan.lines) {
    own += ln.own;
    same += ln.sameFeira;
    nat += ln.national;
  }
  if (!plan.ok) {
    const miss = plan.lines.filter((ln) => ln.missing > 0);
    const text = miss
      .map((ln) => {
        const name = GOODS_UI[ln.good]?.name.toLowerCase() ?? "?";
        const there = ln.nationalAvail > 0.05 ? ` No reino há ${fmtNum(ln.nationalAvail, 0)} em outras feiras` : " O reino não tem em outras feiras";
        return `Faltam ${fmtNum(ln.missing, ln.missing < 10 ? 1 : 0)} de ${name}.${there}`;
      })
      .join(" ");
    const canNat = !national && miss.some((ln) => ln.nationalAvail > 0.05);
    const tail = canNat ? `; o frete custaria ≈ ${fmtMoney(plan.freightIfNational)} moedas. Marque Usar estoque nacional.` : ".";
    return (
      <span className={styles.sourceChip} data-ok="false">
        ✗ {text}
        {tail}
      </span>
    );
  }
  const parts: string[] = [];
  if (own > 0.01) parts.push("celeiro");
  if (same > 0.01) parts.push("feira");
  if (nat > 0.01) parts.push(`outras feiras (frete ≈ ${fmtMoney(plan.freightTotal)})`);
  return (
    <Tip text={`De onde vêm os bens (prévia ≈, os celeiros chegam a cada ~10 dias): ${plan.lines.map((ln) => `${GOODS_UI[ln.good]?.name.toLowerCase()} ${fmtNum(ln.need, 0)} = celeiro ${fmtNum(ln.own, 0)} + mesma feira ${fmtNum(ln.sameFeira, 0)}${ln.national > 0 ? ` + outras feiras ${fmtNum(ln.national, 0)}` : ""}`).join("; ")}. Veja [[estoque-nacional]].`}>
      <span className={styles.sourceChip} data-ok="true" data-freight={nat > 0.01 || undefined}>
        ≈ {parts.join(" · ") || "celeiro"}
      </span>
    </Tip>
  );
}

// ------------------------------------------------------------------ M5: focus + unit building

const FOCI: SettlementFocus[] = ["crescer", "construir", "recrutar"];

function settlementOf(bus: EconStore["bus"], sid: number): { stage: number; pop: number } {
  const b = attachSimHud(bus).settlements;
  if (!b) return { stage: 0, pop: 0 };
  for (let i = 0; i < b.count; i++) if (b.id[i] === sid) return { stage: b.stage[i], pop: b.pop[i] };
  return { stage: 0, pop: 0 };
}

function CityActions({ store, sid, name }: { store: EconStore; sid: number; name: string }) {
  const bus = store.bus;
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const m5 = useMemo(() => attachM5(bus), [bus]);
  useCrownData(crown);
  useM5(m5);
  const [open, setOpen] = useState<string>("");
  const pid = crown.player;
  if (!pid) return null;
  const st = settlementOf(bus, sid);
  const f = crown.focus.get(sid);
  const r = crown.data.realm;
  const queue = m5.queues.get(sid) ?? [];
  const setFocus = (k: SettlementFocus) =>
    void crown.submit({ kind: "setFocus", polityId: pid, settlementId: sid, focus: k }, "cityGrow").then((res) => {
      if (res.ok) {
        crown.focus.set(sid, k);
        crown.bumpView();
      }
    });
  const build = (u: UnitCost) =>
    void crown.submit(M5Store.order({ kind: "buildUnit", polityId: pid, settlementId: sid, unitKind: u.kind }), u.kind === "colono" ? "colonists" : "armyRaised").then((res) => {
      if (res.ok) crown.say(`${name}: ${u.label} na fila`, "gold", 2400);
    });
  return (
    <div className={styles.cityActs}>
      <span className={styles.cityStage}>
        {SETTLEMENT_STAGE_LABEL[st.stage] ?? ""} · {fmtNum(st.pop)} almas
      </span>
      <div className={styles.cityFoci} role="radiogroup" aria-label={`Foco de ${name}`}>
        <Term id="foco">Foco</Term>
        {FOCI.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={f === k} className={styles.focusChip} data-on={f === k || undefined} onClick={() => setFocus(k)}>
            {FOCUS_LABEL[k]}
          </button>
        ))}
        <ReliquaryChip bus={bus} store={crown as CrownStore} settlementId={sid} stage={st.stage} className={styles.focusChip} />
      </div>
      <div className={styles.unitShop}>
        <span className={styles.unitShopHead}>
          <Term id="unidades">Construir unidades</Term>
          {m5.supply && (
            <Tip term="suprimento" text="Cada cidade sustenta unidades militares conforme a população; acima do limite, todas entram em desgaste.">
              <small className={m5.supply.used > m5.supply.limit ? styles.bad : styles.muted}>
                {" "}
                · reino sustenta {m5.supply.used}/{m5.supply.limit} unidades
              </small>
            </Tip>
          )}
          {queue.length > 0 && (
            <span className={styles.queue}>
              Fila:{" "}
              {queue.map((q, i) => (
                <span key={i} className={styles.queueItem}>
                  {m5.unitCatalog().find((u) => u.kind === q.kind)?.label ?? q.kind}
                  {q.daysLeft !== undefined && <small> · {q.daysLeft > 0 ? `${q.daysLeft} d` : "pronta"}</small>}
                  <i style={{ width: `${Math.round(q.progress * 100)}%` }} />
                </span>
              ))}
            </span>
          )}
        </span>
        <div className={styles.unitList}>
          {m5.unitCatalog().filter((u) => unitDef(u.kind)?.domain !== "sea").map((u, i) => {
            const poor = !!r && (u.riqueza > r.riqueza || u.maoDeObra > r.maoDeObra);
            const small = u.pop !== undefined && st.pop < u.pop * 2;
            const why = !u.unlocked
              ? `requer a Ideia ${u.idea !== undefined ? (IDEAS[u.idea]?.name ?? "") : ""}`
              : u.minStage !== undefined && st.stage < u.minStage
                ? `requer ${(SETTLEMENT_STAGE_LABEL[u.minStage] ?? "cidade maior").toLowerCase()}`
                : poor ? "falta Riqueza ou mão de obra" : small ? `a cidade precisa de ${fmtNum(u.pop! * 2)} almas` : "";
            const tip = `${u.blurb} Custa ${fmtNum(u.riqueza)} de Riqueza, ${fmtNum(u.maoDeObra)} de mão de obra${u.goods.length ? `, ${u.goods.map((g) => `${fmtNum(g.qty)} ${GOODS_UI[g.good]?.name.toLowerCase() ?? "bens"}`).join(", ")}` : ""} e ${u.days} dias.${u.pop ? ` Tira ${fmtNum(u.pop)} pessoas da cidade e come ${fmtNum(u.foodPerMonth ?? 0)} de comida por mês até colonizar.` : ""} Mantém-se com ${u.upkeep ? `${fmtNum(u.upkeep)} de [[soldo]]` : "[[soldo]]"} e bens por mês.`;
            return (
              <Tip key={u.kind} text={tip}>
                <button
                  type="button"
                  className={styles.unitBuy}
                  data-open={open === u.kind || undefined}
                  disabled={!!why}
                  title={why || undefined}
                  style={{ animationDelay: `${0.04 * i}s` }}
                  onClick={() => {
                    if (open !== u.kind) {
                      setOpen(u.kind);
                      bus.emit("sfx", { name: "tick" });
                      return;
                    }
                    setOpen("");
                    build(u);
                  }}
                >
                  <svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden>
                    <path d={UNIT_GLYPH[u.kind] ?? UNIT_DEFAULT_GLYPH} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>
                    <b>{open === u.kind ? `Construir ${u.label}` : u.label}</b>
                    <small>
                      {fmtNum(u.riqueza)} R · {fmtNum(u.maoDeObra)} homens · {u.days} d
                      {u.pop ? ` · −${fmtNum(u.pop)} pop · ${fmtNum(u.foodPerMonth ?? 0)} comida/mês` : ""}
                    </small>
                    {why && <small className={styles.bad}>{why}</small>}
                  </span>
                </button>
              </Tip>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ deposits near a city

function cityLonLat(bus: EconStore["bus"], sid: number): { lon: number; lat: number } | null {
  const b = attachSimHud(bus).settlements;
  if (!b) return null;
  for (let i = 0; i < b.count; i++) if (b.id[i] === sid) return { lon: b.lon[i], lat: b.lat[i] };
  return null;
}

function kmBetween(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface NearDeposit {
  id: number;
  good: number;
  km: number;
  /** This city can build on it (in its list: within reach, revealed, not used elsewhere). */
  usable: boolean;
  why: string;
}

/** Deposits around a city (≤ 2× the reach), nearest first, with why each one can or cannot be used. */
export function depositsNear(store: EconStore, c: CityEconView): NearDeposit[] {
  const at = cityLonLat(store.bus, c.settlementId);
  if (!at) return [];
  const out: NearDeposit[] = [];
  // A deposit only works inside the realm's own land (GDD §6c 2026-12-02); the map's field says whose it is.
  const ownerAt = (window as unknown as { __topkingsOwnerAt?: (lon: number, lat: number) => number }).__topkingsOwnerAt;
  const me = store.player;
  for (const d of store.deposits) {
    if (Math.abs(d.lat - at.lat) > 2.5) continue;
    const km = kmBetween(at.lon, at.lat, d.lon, d.lat);
    if (km > DEPOSIT_REACH_KM * 2) continue;
    const k = c.deposits.indexOf(d.id);
    const mine = k >= 0;
    const owner = ownerAt ? ownerAt(d.lon, d.lat) : me;
    // The sim's own build verdict (same rule as the order) wins over anything read from the map.
    const v = mine ? c.depositWhy?.[k] : undefined;
    let why: string;
    let usable: boolean;
    if (km > DEPOSIT_REACH_KM) {
      why = `fora da área de segurança (${Math.round(km)} km; a área tem ${DEPOSIT_REACH_KM} km)`;
      usable = false;
    } else if (v) {
      usable = v === "ok";
      why =
        v === "ok"
          ? d.exploited
            ? "em uso por esta cidade"
            : "ao alcance"
          : v === "freeLand"
            ? "em terra livre: o território das suas cidades cresce com a população até ela"
            : v === "otherRealm"
              ? `em terra de ${realmShort(store, owner, me)}: jazida de outro reino nunca é usada`
              : v === "noReserve"
                ? "esgotada"
                : v === "hidden"
                  ? "precisa de uma Ideia para ser explorada"
                  : v === "inactive"
                    ? "só existe enquanto durar o Saara Verde"
                    : v.startsWith("otherTown:")
                      ? `já é explorada por ${v.slice(10)}: cada jazida serve a uma obra só`
                      : "já é explorada por outra cidade sua: cada jazida serve a uma obra só";
    } else {
      usable = false;
      const outside = owner !== me;
      why = d.exhausted
        ? "esgotada"
        : outside
          ? owner
            ? `em terra de ${realmShort(store, owner, me)}: jazida de outro reino nunca é usada`
            : "em terra livre: o território das suas cidades cresce com a população até ela"
          : d.exploited
            ? "já é explorada por outra cidade sua: cada jazida serve a uma obra só"
            : c.deposits.length >= 6
              ? "fora da lista desta cidade: cada cidade usa até 6 jazidas (a mais próxima de cada bem primeiro)"
              : "fora do alcance desta cidade";
    }
    out.push({ id: d.id, good: d.good, km, usable, why });
  }
  out.sort((a, b) => a.km - b.km);
  return out;
}

function Deposits({ store, c }: { store: EconStore; c: CityEconView }) {
  const near = depositsNear(store, c);
  // GDD §6f "Ver área": the town's territory (outline + gold wash) and its 100 km safety circle, with
  // the nodes that serve it ringed in gold. The territory layer draws it; the pill closes it.
  const show = async () => {
    const at = cityLonLat(store.bus, c.settlementId);
    if (!at) return;
    const crown = attachCrown(store.bus);
    store.bus.emit("sfx", { name: "open" });
    const r = await crown.query({ kind: "cityArea", settlementId: c.settlementId });
    const view = r && r.kind === "cityArea" ? r.area : null;
    const nodes: AreaNode[] = [];
    if (view) {
      for (const n of view.nodes) {
        const d = store.deposits.find((x) => x.id === n.index);
        if (d && nodes.length < 16) nodes.push({ lon: d.lon, lat: d.lat, good: n.good, tone: "mine" });
      }
    } else {
      for (const d of near) {
        const dv = store.deposits.find((x) => x.id === d.id);
        if (d.usable && dv && nodes.length < 16) nodes.push({ lon: dv.lon, lat: dv.lat, good: d.good, tone: "mine" });
      }
    }
    const km = view?.safeKm ?? DEPOSIT_REACH_KM;
    setCityArea({ id: c.settlementId, polityId: view?.polityId ?? store.player, lon: at.lon, lat: at.lat, name: c.name, km, cells: view?.cells ?? [], nodes });
    store.bus.emit("flyTo", { lon: at.lon, lat: at.lat, widthKm: Math.max(CITY_FLY_WIDTH_KM, km * 5, (view?.radiusKm ?? 0) * 5) });
    crown.say(
      `Área de ${c.name}: o território em dourado e o círculo de ${km} km de segurança.${nodes.length ? ` ${nodes.length === 1 ? "A jazida marcada é" : `As ${nodes.length} jazidas marcadas são`} da cidade.` : ""}`,
      "gold",
      5600,
    );
    store.setCity(0);
  };
  return (
    <>
      <h3>
        <Tip text={`Minas, salinas, pedreiras especiais e outras obras de jazida usam as jazidas da cidade: as do seu território e as da sua área de segurança de ${DEPOSIT_REACH_KM} km, sempre em terra do seu reino. Jazida em terra de outro reino nunca é usada. "Ver área" mostra o território e o círculo no mapa. Veja [[recursos|jazidas]].`}>
          <span>Jazidas (território + {DEPOSIT_REACH_KM} km)</span>
        </Tip>
      </h3>
      <Tip text={`Mostra no mapa o território de ${c.name} (contorno dourado), o círculo de ${DEPOSIT_REACH_KM} km da área de segurança e as jazidas que são dela. Feche com ✕ ou Esc.`}>
        <button type="button" className={styles.reachBtn} onClick={() => void show()}>
          ◎ Ver área
        </button>
      </Tip>
      {near.length === 0 ? (
        <p className={styles.muted}>Nenhuma jazida conhecida até {DEPOSIT_REACH_KM * 2} km.</p>
      ) : (
        <ul className={styles.depList}>
          {near.slice(0, 8).map((d) => (
            <li key={d.id} data-ok={d.usable}>
              <GoodIcon good={d.good} size={18} />
              <b>{GOODS_UI[d.good].name}</b>
              <span>{Math.round(d.km)} km</span>
              <small>{d.why}</small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
