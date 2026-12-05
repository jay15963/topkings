"use client";

/**
 * M5 painel de diplomacia (GDD §6c), right column under the unit panel: every ongoing diplomatic
 * matter of the player at a glance — wars (score from our side, offers waiting), pacts (aliança,
 * fronteiras abertas, mapas, portos), trade treaties (good, direction, qty/month, months done, state,
 * letters waiting) and relations on the move (envoy, AI letters, opinions rising / falling).
 *
 * Data: crown store (wars, peace offers), M5 store (diplo snapshot: relations, treaties, envoy),
 * econ store (trade treaties), M3 store (marriage / federation letters). The sim sends no relation
 * trend: the panel remembers the last opinion seen per realm and shows ▲/▼ for a while after it moves.
 * Clicking a row opens that realm's diplomacy card and flies to its capital. Not a dialog: it never
 * pauses time. Fold state persists in localStorage (folded by default on short screens).
 */
import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import { PEACE_TERMS_LABEL, type PolityId } from "@/game/sim/types";
import { attachSimHud, useSimWorld } from "../simHud";
import { haptic } from "../hudStore";
import { attachCrown, useCrownData, useCrownView } from "../crown/crownStore";
import { attachM5, TREATY_BLURB, TREATY_LABEL, useM5, type TreatyKind } from "../diplo/m5View";
import { attachEcon, useEcon } from "../economy/econStore";
import { attachM3, useM3 } from "../crown/m3/m3View";
import GoodIcon from "../economy/GoodIcon";
import { GOODS_UI, fmtNum } from "../economy/meta";
import { Term, Tip } from "../codex/Tip";
import UnitPanel from "./UnitPanel";
import BuildsPanel from "./BuildsPanel";
import styles from "./Shell.module.css";

const FOLD_KEY = "topkings.diploPanelFolded";
/** Days an opinion change keeps its ▲/▼ after the last move. */
const TREND_DAYS = 90;
/** Relations rows shown at most (the busiest movers first). */
const MAX_MOVERS = 6;

const TREATY_SHORT: Record<TreatyKind, string> = { alliance: "Aliança", openBorders: "Fronteiras", mapShare: "Mapas", portShare: "Portos" };
const TREATY_ORDER: TreatyKind[] = ["alliance", "openBorders", "portShare", "mapShare"];
const TRADE_STATE: Record<string, string> = { proposed: "proposto", active: "em vigor" };
const LETTER_KIND: Record<string, string> = {
  marriage: "proposta de casamento",
  personalUnion: "proposta de união pessoal",
  federation: "proposta de federação",
  civilWarUltimatum: "ultimato",
  independence: "pedido de independência",
};

const L = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
type GlyphId = TreatyKind | "war" | "envoy" | "letter" | "trend";
const GLYPH: Record<GlyphId, string> = {
  war: "M-7 7 L6 -6 M3 -8 L8 -3 M-7 -7 L6 6 M3 8 L8 3",
  alliance: "M-8 2 L-4 -3 L0 0 L4 -3 L8 2 M-4 -3 L-1 -6 L3 -6 M-6 5 L-2 8 M0 3 L3 6",
  openBorders: "M-8 7 L-8 -4 L-4 -7 M8 7 L8 -4 L4 -7 M-5 2 L5 2 M2 -1 L5 2 L2 5",
  mapShare: "M-8 -5 L-3 -7 L3 -5 L8 -7 L8 5 L3 7 L-3 5 L-8 7 Z M-3 -7 L-3 5 M3 -5 L3 7",
  portShare: "M0 -8 L0 6 M-4 -5 L4 -5 M-7 2 C-6 7 6 7 7 2",
  envoy: "M-7 7 C-2 2 3 -3 7 -8 C4 -2 1 2 -3 4 M-7 7 L-4 3",
  letter: "M-8 -5 L8 -5 L8 6 L-8 6 Z M-8 -5 L0 2 L8 -5",
  trend: "M-8 5 L-3 0 L1 3 L8 -5 M4 -5 L8 -5 L8 -1",
};

function Glyph({ id }: { id: GlyphId }): ReactElement {
  return (
    <svg viewBox="-10 -10 20 20" width="18" height="18" aria-hidden>
      <path d={GLYPH[id]} {...L} />
    </svg>
  );
}

interface Row {
  key: string;
  polity: PolityId;
  /** Fallback name when the realm is not in the world list. */
  name: string;
  glyph: GlyphId | { good: number };
  text: string;
  tip: string;
  tipTitle: string;
  /** Waiting for the player's answer (pulses). */
  pending?: boolean;
  tone?: "good" | "bad";
  /** Optional open-the-ledger click instead of the diplomacy card. */
  ledger?: boolean;
}

interface Trend {
  value: number;
  dir: 1 | -1 | 0;
  day: number;
}

/**
 * UI-side opinion trend (the sim sends none): the last opinion seen per realm, the direction of its
 * last move and the day it moved. One tracker per M5 store; updated once per new relations map.
 */
class TrendTracker {
  readonly map = new Map<PolityId, Trend>();
  private seen: unknown = null;
  update(relations: ReadonlyMap<PolityId, { value: number }>, day: number): void {
    if (this.seen === relations) return;
    this.seen = relations;
    for (const [id, r] of relations) {
      const v = Math.round(r.value);
      const t = this.map.get(id);
      if (!t) this.map.set(id, { value: v, dir: 0, day });
      else if (v !== t.value) this.map.set(id, { value: v, dir: v > t.value ? 1 : -1, day });
    }
  }
  dirOf(id: PolityId, day: number): 1 | -1 | 0 {
    const t = this.map.get(id);
    return t && t.dir && day - t.day <= TREND_DAYS ? t.dir : 0;
  }
}
const trackers = new WeakMap<object, TrendTracker>();
function trackerFor(key: object): TrendTracker {
  let t = trackers.get(key);
  if (!t) trackers.set(key, (t = new TrendTracker()));
  return t;
}

function fmtSpan(days: number): string {
  const m = Math.max(0, Math.floor(days / 30));
  if (m < 1) return "há dias";
  if (m < 12) return `há ${m} ${m === 1 ? "mês" : "meses"}`;
  const y = Math.floor(m / 12);
  return `há ${y} ${y === 1 ? "ano" : "anos"}`;
}

/** The unit, works (GDD §6h) and diplomacy panels stacked in the top-right column (they share its height). */
export function ShellRightColumn({ bus }: { bus: Bus }) {
  return (
    <div className={styles.rightCol}>
      <UnitPanel bus={bus} />
      <BuildsPanel bus={bus} />
      <DiploPanel bus={bus} />
    </div>
  );
}

export default function DiploPanel({ bus }: { bus: Bus }) {
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const m5 = useMemo(() => attachM5(bus), [bus]);
  const econ = useMemo(() => attachEcon(bus), [bus]);
  const m3 = useMemo(() => attachM3(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  const dataV = useCrownData(crown);
  useCrownView(crown);
  const m5V = useM5(m5);
  const econV = useEcon(econ);
  const m3V = useM3(m3);
  const worldV = useSimWorld(hud);
  const [folded, setFolded] = useState(() => {
    try {
      const v = window.localStorage.getItem(FOLD_KEY);
      if (v === "1" || v === "0") return v === "1";
      return window.innerHeight < 500;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(FOLD_KEY, folded ? "1" : "0");
    } catch {
      /* storage blocked */
    }
  }, [folded]);

  /** UI-side trend: last opinion seen per realm, its direction and the day it last moved. */
  const trends = trackerFor(m5);

  const player = crown.player;
  const day = crown.data.day;

  const sections = useMemo(() => {
    void dataV;
    void m5V;
    void econV;
    void m3V;
    void worldV;
    const empty = { wars: [] as Row[], pacts: [] as Row[], trade: [] as Row[], rel: [] as Row[] };
    if (!player) return empty;

    // Opinion trend (sim sends no trend): compare with the last value seen, once per new relations map.
    trends.update(m5.relations, day);
    const trendOf = (id: PolityId): 1 | -1 | 0 => trends.dirOf(id, day);
    const relLine = (id: PolityId): string => {
      const r = m5.relations.get(id);
      if (!r) return "";
      const v = Math.round(r.value);
      const tr = trendOf(id);
      return `Relação ${v > 0 ? "+" : ""}${v}${tr > 0 ? ", subindo" : tr < 0 ? ", caindo" : ""}.${r.reasons?.length ? ` ${r.reasons.slice(0, 4).join("; ")}.` : ""}`;
    };
    const nameOf = (id: PolityId, fb = "") => hud.polity(id)?.shortName ?? (fb || "?");
    const listed = new Set<PolityId>();

    // ---- Guerras
    const wars: Row[] = [];
    for (const w of crown.data.wars) {
      const att = w.attackers.includes(player);
      if (!att && !w.defenders.includes(player)) continue;
      const foes = att ? w.defenders : w.attackers;
      const foe = foes[0];
      if (!foe) continue;
      const ours = Math.round(att ? w.score : -w.score);
      const theirOffer = crown.data.peaceOffers.find((o) => o.warId === w.id && o.to === player);
      const ourOffer = crown.data.peaceOffers.find((o) => o.warId === w.id && o.from === player);
      const more = foes.length > 1 ? ` +${foes.length - 1}` : "";
      const text = theirOffer
        ? `Propõem ${PEACE_TERMS_LABEL[theirOffer.terms].toLowerCase()}: responda`
        : ourOffer
          ? `Paz proposta: aguardando`
          : `Placar ${ours > 0 ? "+" : ""}${ours}${more} · ${fmtSpan(day - w.startDay)}`;
      for (const f of foes) listed.add(f);
      wars.push({
        key: `w${w.id}`,
        polity: foe,
        name: nameOf(foe),
        glyph: "war",
        text,
        pending: !!theirOffer,
        tone: ours >= 10 ? "good" : ours <= -10 ? "bad" : undefined,
        tipTitle: w.name,
        tip: `${att ? "Nós atacamos" : "Nos defendemos"}${foes.length > 1 ? ` (contra ${foes.map((f) => nameOf(f)).join(", ")})` : ""}. [[guerra|Placar]] de −100 a +100 do nosso lado: ${ours > 0 ? "+" : ""}${ours} (terras ocupadas e batalhas). ${w.battles} ${w.battles === 1 ? "batalha" : "batalhas"}.${theirOffer ? ` Eles propõem ${PEACE_TERMS_LABEL[theirOffer.terms]}: responda no aviso.` : ourOffer ? ` Nossa proposta (${PEACE_TERMS_LABEL[ourOffer.terms]}) espera resposta.` : ""} Clique para abrir o cartão diplomático.`,
      });
    }

    // ---- Pactos (diplo treaties; no expiry: they last until broken)
    const pacts: Row[] = [];
    for (const [id, r] of m5.relations) {
      if (!r.treaties.length) continue;
      const ts = TREATY_ORDER.filter((t) => r.treaties.includes(t));
      listed.add(id);
      pacts.push({
        key: `p${id}`,
        polity: id,
        name: nameOf(id),
        glyph: ts[0],
        text: ts.map((t) => TREATY_SHORT[t]).join(" · "),
        tone: ts.includes("alliance") ? "good" : undefined,
        tipTitle: `Pactos com ${nameOf(id)}`,
        tip: `${ts.map((t) => `**${TREATY_LABEL[t]}**: ${TREATY_BLURB[t]}`).join(" ")} Sem prazo: valem até um lado [[tratados|romper]]. ${relLine(id)}`,
      });
    }
    pacts.sort((a, b) => (b.tone === "good" ? 1 : 0) - (a.tone === "good" ? 1 : 0) || a.name.localeCompare(b.name, "pt-BR"));

    // ---- Tratados comerciais (economy)
    const trade: Row[] = [];
    const es = econ.snap;
    if (es && es.polityId === player) {
      for (const t of es.treaties) {
        if (t.state !== "active" && t.state !== "proposed") continue;
        const mine = t.fromId === player;
        const other = mine ? t.toId : t.fromId;
        const otherName = mine ? t.toName : t.fromName;
        const weSend = mine ? t.terms.direction === "send" : t.terms.direction === "receive";
        const g = GOODS_UI[t.terms.good];
        const qty = fmtNum(t.terms.qty, 1);
        const text = t.awaitingPlayer
          ? `Pedem ${weSend ? "que exportemos" : "nos vender"} ${g?.name.toLowerCase() ?? "?"}: responda`
          : t.state === "proposed"
            ? `${weSend ? "Exportar" : "Importar"} ${qty}/mês · aguardando`
            : `${weSend ? "Exportamos" : "Importamos"} ${qty}/mês · ${t.monthsDone}/${t.terms.months}`;
        trade.push({
          key: `t${t.id}`,
          polity: other,
          name: nameOf(other, otherName),
          glyph: { good: t.terms.good },
          text,
          pending: t.awaitingPlayer,
          ledger: t.awaitingPlayer,
          tipTitle: `Tratado comercial: ${g?.name ?? "bem"}`,
          tip: `${weSend ? "Exportamos" : "Importamos"} ${qty} por mês de ${g?.name.toLowerCase() ?? "?"} a ${fmtNum(t.terms.price, 2)} moedas cada, por ${t.terms.months} meses (${t.monthsDone} cumpridos${t.lastShipped ? `, ${fmtNum(t.lastShipped, 1)} enviados no último mês` : ""}). ${t.exportFeiraName || t.importFeiraName ? `De ${t.exportFeiraName ?? "capital"} para ${t.importFeiraName ?? "capital"}${t.freightPerMonth !== undefined ? `, [[frete]] ≈ ${fmtNum(t.freightPerMonth, 1)}/mês pago por quem recebe` : ""}. ` : ""}Estado: ${TRADE_STATE[t.state] ?? t.state}. ${t.awaitingPlayer ? "Aguardam a nossa resposta: clique para abrir os [[tratados-comerciais|Tratados]] do Livro de Contas." : "Guerra rompe a rota. Clique para abrir o cartão diplomático."}`,
        });
      }
    }

    // ---- Relações: envoy, AI letters, opinions on the move
    const rel: Row[] = [];
    const env = m5.envoy;
    if (env && env.targetId) {
      const months = Math.max(0, Math.ceil((env.untilDay - day) / 30));
      rel.push({
        key: `e${env.targetId}`,
        polity: env.targetId,
        name: nameOf(env.targetId),
        glyph: "envoy",
        text: `Enviado: +3/mês · ${months} ${months === 1 ? "mês" : "meses"}`,
        tone: "good",
        tipTitle: "Melhorar relações",
        tip: `Nosso enviado está na corte deles: +3 de [[relacoes|relação]] por mês até partir (${months} ${months === 1 ? "mês" : "meses"}). Só um enviado por vez. ${relLine(env.targetId)}`,
      });
      listed.add(env.targetId);
    }
    for (const p of m3.data.proposals ?? []) {
      if (m3.answered.has(`p${p.id}`)) continue;
      const pid = p.fromPolity ?? hud.polities.find((x) => x.name === p.fromName || x.shortName === p.fromName)?.id ?? 0;
      const kind = LETTER_KIND[p.kind] ?? "carta";
      rel.push({
        key: `l${p.id}`,
        polity: pid,
        name: pid ? nameOf(pid, p.fromName) : p.fromName || "Carta",
        glyph: "letter",
        text: `Carta: ${kind}`,
        pending: true,
        tipTitle: "Carta à espera de resposta",
        tip: `${p.fromName || nameOf(pid)} envia uma ${kind}${p.terms ? `: ${p.terms}` : ""}. Responda no cartão da carta antes que expire.`,
      });
    }
    const movers: { id: PolityId; d: number; dir: 1 | -1 }[] = [];
    for (const [id, t] of trends.map) {
      if (listed.has(id) || !m5.relations.has(id)) continue;
      const dir = trendOf(id);
      if (dir) movers.push({ id, d: day - t.day, dir });
    }
    movers.sort((a, b) => a.d - b.d || a.id - b.id);
    for (const m of movers.slice(0, MAX_MOVERS)) {
      rel.push({
        key: `r${m.id}`,
        polity: m.id,
        name: nameOf(m.id),
        glyph: "trend",
        text: m.dir > 0 ? "Relação melhorando" : "Relação piorando",
        tone: m.dir > 0 ? "good" : "bad",
        tipTitle: `Relação com ${nameOf(m.id)}`,
        tip: `${relLine(m.id)} A seta é deste painel: mostra para onde a relação andou nos últimos meses.`,
      });
    }
    return { wars, pacts, trade, rel };
    // `day` moves every snapshot: the versions above already wake this memo at ≤ 5 Hz.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, dataV, m5V, econV, m3V, worldV]);

  if (!player || hud.onboarding) return null;

  const open = (r: Row) => {
    haptic(8);
    if (r.ledger) {
      econ.setOpen(true);
      econ.setTab("tratados");
      return;
    }
    if (!r.polity) return;
    m5.openDiplomacy(r.polity);
    const p = hud.polity(r.polity);
    if (p && (p.capitalLon || p.capitalLat)) bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: 1800 });
  };

  const relBadge = (id: PolityId) => {
    const r = m5.relations.get(id);
    if (!r) return null;
    const v = Math.round(r.value);
    const dir = trends.dirOf(id, day);
    return (
      <span className={styles.dpRel} data-tone={v >= 10 ? "good" : v <= -10 ? "bad" : undefined}>
        {v > 0 ? "+" : ""}
        {v}
        {dir !== 0 && (
          <b className={styles.dpTrend} data-dir={dir > 0 ? "up" : "down"} aria-label={dir > 0 ? "subindo" : "caindo"}>
            {dir > 0 ? "▲" : "▼"}
          </b>
        )}
      </span>
    );
  };

  let n = 0;
  const row = (r: Row) => {
    const p = r.polity ? hud.polity(r.polity) : undefined;
    const c = p ? `rgb(${p.color[0]},${p.color[1]},${p.color[2]})` : "#8a8f9e";
    return (
      <Tip key={r.key} block title={r.tipTitle} text={r.tip}>
        <button
          type="button"
          className={styles.dpRow}
          data-pending={r.pending || undefined}
          data-tone={r.tone}
          style={{ animationDelay: `${Math.min(n++, 12) * 25}ms` }}
          onClick={() => open(r)}
        >
          <span className={styles.dpGlyph}>{typeof r.glyph === "string" ? <Glyph id={r.glyph} /> : <GoodIcon good={r.glyph.good} size={18} />}</span>
          <span className={styles.dpName}>
            <i className={styles.dpChip} style={{ background: c }} aria-hidden />
            {r.name}
          </span>
          {r.polity ? relBadge(r.polity) : <span />}
          <span className={styles.dpText}>{r.text}</span>
        </button>
      </Tip>
    );
  };

  const groups: [string, string, Row[]][] = [
    ["Guerras", "guerra", sections.wars],
    ["Pactos", "tratados", sections.pacts],
    ["Tratados", "tratados-comerciais", sections.trade],
    ["Relações", "relacoes", sections.rel],
  ];
  const total = sections.wars.length + sections.pacts.length + sections.trade.length + sections.rel.length;
  const waiting = [...sections.wars, ...sections.trade, ...sections.rel].filter((r) => r.pending).length;

  return (
    <aside className={`${styles.units} ${styles.diplo}`} data-folded={folded || undefined} aria-label="Painel de diplomacia">
      <div className={styles.unitsHead}>
        <svg viewBox="-10 -10 20 20" width="18" height="18" aria-hidden>
          <path d="M-8 -5 L8 -5 L8 6 L-8 6 Z" fill="rgba(246,217,138,0.25)" stroke="#f6d98a" strokeWidth={1.4} strokeLinejoin="round" />
          <path d="M-8 -5 L0 2 L8 -5" fill="none" stroke="#f6d98a" strokeWidth={1.4} strokeLinejoin="round" />
          <circle cx="0" cy="3.2" r="2.2" fill="#c2381f" stroke="#f6d98a" strokeWidth={0.8} />
        </svg>
        <span>
          <Term id="painel-diplomacia">Diplomacia</Term> · {total}
          {waiting > 0 && (
            <b className={styles.dpWaiting} title="Aguardando a sua resposta">
              {" "}
              · {waiting} ✉
            </b>
          )}
        </span>
        <button
          type="button"
          className={styles.headBtn}
          aria-label={folded ? "Abrir o painel de diplomacia" : "Recolher o painel de diplomacia"}
          onClick={() => {
            bus.emit("sfx", { name: folded ? "open" : "close" });
            setFolded(!folded);
          }}
        >
          {folded ? "▾" : "▴"}
        </button>
      </div>
      <div className={styles.unitScroll}>
        {total === 0 && <div className={styles.unitsEmpty}>Nenhum pacto, guerra ou tratado. Abra um reino no mapa para propor.</div>}
        {groups.map(([title, term, rows]) =>
          rows.length ? (
            <section key={title} className={styles.dpSec}>
              <h4 className={styles.dpSecHead}>
                <Term id={term}>{title}</Term>
                <small>{rows.length}</small>
              </h4>
              {rows.map(row)}
            </section>
          ) : null,
        )}
      </div>
    </aside>
  );
}
