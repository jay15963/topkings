"use client";
/**
 * Livro de Contas, aba "Rotas" (M5 Teia de Comércio, docs/M5-TEIA-SPEC.md §5, §13): the realm's
 * Rotas da Coroa between its own Feiras — table (good, qty/month, De → Para, web km, freight/month,
 * moved last run, state with the pt-BR reason, pause / resume / edit qty / cancel; rows slide in and
 * fold out), and the "Nova rota" form (good, origin with the good's surplus, destination, suggested
 * quantity, live freight preview "barato perto, caro longe"). A realm with a single Feira sees why the
 * button is off and how to gain another Feira.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { freightCost, freightPerUnit } from "@/game/sim/economy/freight";
import type { CrownRouteView, EconSnapshot } from "@/game/sim/economy/types";
import { Tip } from "../codex/Tip";
import GoodIcon from "./GoodIcon";
import CountUp from "./CountUp";
import { GOODS_UI, fmtMoney, fmtNum } from "./meta";
import type { EconStore } from "./econStore";
import { ROUTE_REASON_TEXT, ROUTE_REASON_TIP, ownFeiras, teiaKm, type FeiraOption } from "./teiaPick";
import styles from "./Economy.module.css";

/** Same cap as the sim (crownRoutes.ts MAX_CROWN_ROUTES). */
const MAX_ROUTES = 12;
const LEAVE_MS = 420;

/** Rows that just disappeared stay a moment with data-leaving (fold-out animation). */
function useLeaving(routes: CrownRouteView[]): { r: CrownRouteView; leaving: boolean }[] {
  const prev = useRef<CrownRouteView[]>([]);
  const [gone, setGone] = useState<CrownRouteView[]>([]);
  useEffect(() => {
    const ids = new Set(routes.map((r) => r.id));
    const left = prev.current.filter((r) => !ids.has(r.id));
    prev.current = routes;
    if (!left.length) return;
    setGone((g) => [...g.filter((x) => !ids.has(x.id)), ...left]);
    const t = window.setTimeout(() => setGone((g) => g.filter((x) => !left.some((l) => l.id === x.id))), LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [routes]);
  const out = routes.map((r) => ({ r, leaving: false }));
  for (const g of gone) if (!routes.some((r) => r.id === g.id)) out.push({ r: g, leaving: true });
  return out;
}

function surplusOf(o: FeiraOption | undefined, g: number): number {
  const v = o?.view;
  if (!v) return 0;
  if (v.surplus) return Math.max(0, v.surplus[g] ?? 0);
  return Math.max(0, (v.supply[g] ?? 0) - (v.demand[g] ?? 0));
}

export default function CrownRoutesTab({ store, s }: { store: EconStore; s: EconSnapshot }) {
  const routes = useMemo(() => s.crownRoutes ?? [], [s.crownRoutes]);
  const rows = useLeaving(routes);
  const own = useMemo(() => ownFeiras(s, store.teia), [s, store.teia]);
  const [creating, setCreating] = useState(false);
  const full = routes.length >= MAX_ROUTES;
  const canCreate = own.length >= 2 && !full;
  const totalFreight = routes.reduce((a, r) => a + (r.status === "ok" ? r.lastFreight : 0), 0);
  return (
    <div className={styles.grid2}>
      <div className={styles.card} data-wide="true">
        <h3>
          <Tip term="rotas-da-coroa">
            <span>Rotas da Coroa</span>
          </Tip>
        </h3>
        <div className={styles.toolbar}>
          <span className={styles.muted}>
            A Coroa leva um bem de uma feira sua para outra, todo mês, pela <Tip term="teia-de-comercio"><u>teia</u></Tip>. Só a <b>sobra</b> da origem viaja; o{" "}
            <Tip term="frete"><u>frete</u></Tip> sai do Tesouro: barato perto, caro longe. Fretes no último mês: <b><CountUp value={totalFreight} format={fmtMoney} /></b>.
          </span>
          <Tip
            disabled={canCreate}
            text={own.length < 2 ? "O reino tem uma feira só. Veja abaixo como ganhar outra." : `Limite de ${MAX_ROUTES} rotas. Cancele uma para criar outra.`}
          >
            <button type="button" className={styles.goldBtn} disabled={!canCreate} onClick={() => setCreating((c) => !c)}>
              {creating ? "Fechar" : "Nova rota"}
            </button>
          </Tip>
        </div>
        {own.length < 2 && (
          <p className={styles.blockNote}>
            <b>O reino tem uma feira só{own[0] ? ` (${own[0].name})` : ""}.</b> Uma cidade vira <Tip term="feiras"><u>feira</u></Tip> própria quando fica a mais de{" "}
            <b>250 km</b> das outras cidades-sede do reino (e já é Aldeia ou maior), ou quando tem um <b>Mercado</b> pronto e fica a mais de <b>100 km</b>. Até 6 feiras por
            reino. Funde ou conquiste cidades longe da capital, ou erga um Mercado numa cidade afastada.
          </p>
        )}
        {creating && canCreate && <NewRouteForm store={store} s={s} own={own} onDone={() => setCreating(false)} />}
        <div className={styles.scrollX}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Bem</th>
                <th className={styles.nowrap}>Qtd/mês</th>
                <th className={styles.nowrap}>De → Para</th>
                <th>km</th>
                <th className={styles.nowrap}>Frete/mês</th>
                <th>Movido</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className={styles.muted}>
                    Nenhuma rota ainda. {own.length >= 2 ? "Crie uma para levar a sobra de uma feira para outra que precisa." : ""}
                  </td>
                </tr>
              )}
              {rows.map(({ r, leaving }) => (
                <RouteRow key={r.id} store={store} s={s} r={r} leaving={leaving} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function RouteRow({ store, s, r, leaving }: { store: EconStore; s: EconSnapshot; r: CrownRouteView; leaving: boolean }) {
  const [editing, setEditing] = useState(false);
  const [qty, setQty] = useState(r.qty);
  const pid = s.polityId;
  const g = GOODS_UI[r.good];
  const perMonth = r.km >= 0 ? freightCost(r.qty, r.km) : 0;
  const status = r.paused ? "paused" : r.status;
  return (
    <tr className={styles.routeRow} data-leaving={leaving || undefined} data-status={status}>
      <td className={styles.goodCell}>
        <GoodIcon good={r.good} size={18} />
        {g?.name ?? "?"}
      </td>
      <td className={styles.num}>
        {editing ? (
          <span className={styles.qtyEdit}>
            <input type="number" min={0.1} max={10000} step="any" value={qty} onChange={(e) => setQty(Math.max(0.1, Number(e.target.value) || 0.1))} />
            <button
              type="button"
              className={styles.goldBtn}
              onClick={() => void store.order({ kind: "editCrownRoute", polityId: pid, routeId: r.id, qty }, "stamp").then((ok) => ok && setEditing(false))}
            >
              OK
            </button>
          </span>
        ) : (
          fmtNum(r.qty, r.qty < 10 ? 1 : 0)
        )}
      </td>
      <td className={styles.routeCell}>
        <button type="button" className={styles.linkBtn} title="Ver na Teia" onClick={() => store.showOnTeia((r.fromLon + r.toLon) / 2, (r.fromLat + r.toLat) / 2)}>
          {r.fromName} <i className={styles.routeArrow}>→</i> {r.toName}
        </button>
      </td>
      <td className={styles.num}>{r.km >= 0 ? fmtNum(r.km) : "—"}</td>
      <td className={styles.num}>
        <Tip text={`[[frete|Frete]] na quantidade cheia: ${fmtNum(freightPerUnit(Math.max(0, r.km)), 2)} moedas por unidade × ${fmtNum(r.qty, 1)}. No último mês: ${fmtMoney(r.lastFreight)}.`}>
          <span>{fmtMoney(perMonth)}</span>
        </Tip>
      </td>
      <td className={styles.num}>
        <CountUp value={r.lastMoved} format={(v) => fmtNum(v, v < 10 ? 1 : 0)} />
      </td>
      <td>
        <Tip text={ROUTE_REASON_TIP[status]}>
          <span className={styles.reasonChip} data-status={status}>
            {ROUTE_REASON_TEXT[status]}
          </span>
        </Tip>
      </td>
      <td>
        <span className={styles.answerBtns}>
          <button
            type="button"
            className={styles.inkBtn}
            onClick={() => void store.order({ kind: "editCrownRoute", polityId: pid, routeId: r.id, paused: !r.paused }, r.paused ? "coins" : "tick")}
          >
            {r.paused ? "Retomar" : "Pausar"}
          </button>
          <button
            type="button"
            className={styles.inkBtn}
            onClick={() => {
              setQty(r.qty);
              setEditing((e) => !e);
            }}
          >
            {editing ? "Voltar" : "Qtd"}
          </button>
          <button type="button" className={styles.inkBtn} data-danger onClick={() => void store.order({ kind: "cancelCrownRoute", polityId: pid, routeId: r.id }, "crack")}>
            Cancelar
          </button>
        </span>
      </td>
    </tr>
  );
}

function NewRouteForm({ store, s, own, onDone }: { store: EconStore; s: EconSnapshot; own: FeiraOption[]; onDone: () => void }) {
  const [good, setGood] = useState(store.good >= 0 && store.good < GOODS_UI.length ? store.good : 0);
  // Origin: the own Feira with the most surplus of the good; destination: the one that lacks it most.
  const bestFrom = useMemo(() => {
    let b = own[0];
    for (const o of own) if (surplusOf(o, good) > surplusOf(b, good)) b = o;
    return b;
  }, [own, good]);
  const [fromPick, setFromPick] = useState<number | null>(null);
  const from = own.find((o) => o.seat === fromPick) ?? bestFrom;
  const bestTo = useMemo(() => {
    let b: FeiraOption | undefined;
    let lack = -Infinity;
    for (const o of own) {
      if (o.seat === from?.seat) continue;
      const v = o.view ? (o.view.demand[good] ?? 0) - (o.view.supply[good] ?? 0) : 0;
      if (v > lack) {
        lack = v;
        b = o;
      }
    }
    return b;
  }, [own, good, from]);
  const [toPick, setToPick] = useState<number | null>(null);
  const to = own.find((o) => o.seat === toPick && o.seat !== from?.seat) ?? bestTo;
  const sur = surplusOf(from, good);
  const suggested = Math.min(10000, Math.max(1, Math.round(sur * 0.5 * 10) / 10));
  const [qtyPick, setQtyPick] = useState<number | null>(null);
  const qty = qtyPick ?? suggested;
  const km = from && to ? teiaKm(store.teia, from.id, to.id) : -1;
  const fr = km >= 0 ? freightCost(qty, km) : 0;
  const price = from?.view?.price[good] ?? GOODS_UI[good].basePrice;
  const perUnit = km >= 0 ? freightPerUnit(km) : 0;
  const dear = perUnit > price * 0.6;
  // Before the first web arrives the sim still knows the path: do not block the order on our side.
  const unknown = !store.teia;
  return (
    <form
      className={styles.propose}
      onSubmit={(e) => {
        e.preventDefault();
        if (!from || !to) return;
        void store
          .order({ kind: "createCrownRoute", polityId: s.polityId, good, qty, fromFeira: from.seat, toFeira: to.seat }, "treatySeal")
          .then((ok) => ok && onDone());
      }}
    >
      <label>
        Bem
        <select
          value={good}
          onChange={(e) => {
            setGood(Number(e.target.value));
            setQtyPick(null);
            setFromPick(null);
            setToPick(null);
          }}
        >
          {GOODS_UI.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        De
        <select value={from?.seat ?? 0} onChange={(e) => (setFromPick(Number(e.target.value)), setQtyPick(null))}>
          {own.map((o) => {
            const v = surplusOf(o, good);
            return (
              <option key={o.seat} value={o.seat}>
                {o.name} · {v > 0.05 ? `sobra ${fmtNum(v, 1)}` : "sem sobra"}
              </option>
            );
          })}
        </select>
      </label>
      <label>
        Para
        <select value={to?.seat ?? 0} onChange={(e) => setToPick(Number(e.target.value))}>
          {own
            .filter((o) => o.seat !== from?.seat)
            .map((o) => (
              <option key={o.seat} value={o.seat}>
                {o.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        Qtd/mês
        <input type="number" min={0.1} max={10000} step="any" value={qty} onChange={(e) => setQtyPick(Math.max(0.1, Number(e.target.value) || 0.1))} />
        <small className={styles.muted}>sobra {fmtNum(sur, 1)}</small>
      </label>
      <p className={styles.freightNote} data-dear={dear || undefined}>
        <i className={styles.freightIcon} aria-hidden />
        <Tip term="frete">
          <span>
            {km >= 0 ? (
              <>
                Frete ≈ <b>{fmtMoney(fr)}</b> moedas/mês · {fmtNum(km)} km pela teia · {fmtNum(perUnit, 2)} por unidade
                {dear ? ` (caro: mais de 60% do preço do bem, ${fmtNum(price, 2)})` : ""} — barato perto, caro longe.
              </>
            ) : unknown ? (
              <>O frete é calculado pela distância na teia quando a rota começar: barato perto, caro longe.</>
            ) : (
              <>Sem caminho conhecido pela teia entre essas feiras: a rota seria recusada.</>
            )}
          </span>
        </Tip>
      </p>
      {sur <= 0.05 && (
        <p className={styles.fitNote} data-ok="false">
          <GoodIcon good={good} size={18} />
          <span>
            {from?.name ?? "A origem"} não tem sobra de {GOODS_UI[good].name.toLowerCase()} agora: a rota fica parada (“Sem sobra na origem”) até sobrar.
          </span>
        </p>
      )}
      <div className={styles.proposeSum}>
        {from && to ? (
          <span>
            {from.name} <i className={styles.routeArrow}>→</i> {to.name}
          </span>
        ) : null}
        <button type="submit" className={styles.goldBtn} disabled={!from || !to || (km < 0 && !unknown)}>
          Criar rota
        </button>
      </div>
    </form>
  );
}
