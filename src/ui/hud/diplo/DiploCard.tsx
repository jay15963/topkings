"use client";

/**
 * Diplomacy card of a realm (ui-windows, GDD §6c "Diplomacia"): flag (or "?" when undiscovered),
 * name, power ranking, the relation (−100..100) as a balance, the treaties (compartilhar mapas,
 * fronteiras abertas, aliança, portos) with propose / break, "Melhorar relações", and war: declare
 * (two-tap seal; our allies are called and must accept, as in a defensive war), call allies, peace.
 * Opened by clicking a foreign realm on the map, a ranking row, or `openDiplomacy(id)`. While the
 * player rules a realm this is the ONLY card of a foreign realm, so it also carries the essentials
 * of the old civ card: capital, people and tongue, lands, "Ir à capital" and "Crônica".
 */
import { useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import { ORDER_COST, ORDER_REJECT_TEXT, PEACE_TERMS_LABEL, POLITY_STAGE_LABEL, type PeaceTerms, type PolityDetail, type PolityId } from "@/game/sim/types";
import { areaKm2, fmtArea } from "../CivCard";
import { CITY_FLY_WIDTH_KM } from "../fly";
import Flag from "../flags/Flag";
import { haptic } from "../hudStore";
import { attachSimHud, fmtPeople, useSimWorld } from "../simHud";
import type { CrownStore } from "../crown/crownStore";
import { useCrownData } from "../crown/crownStore";
import { Term, Tip } from "../codex/Tip";
import { M5Store, TREATY_BLURB, TREATY_LABEL, useM5, type TreatyKind } from "./m5View";
import styles from "./Diplo.module.css";

const TREATY_ORDER: TreatyKind[] = ["mapShare", "openBorders", "alliance", "portShare"];
const TIER_LABEL = { gold: "Grande potência", silver: "Potência", bronze: "Reino menor" } as const;

function relationWord(v: number): string {
  if (v >= 75) return "Fraterna";
  if (v >= 40) return "Amistosa";
  if (v >= 10) return "Cordial";
  if (v > -10) return "Neutra";
  if (v > -40) return "Fria";
  if (v > -75) return "Hostil";
  return "Inimiga";
}

export default function DiploCard({ bus, crown, m5, sim }: { bus: Bus; crown: CrownStore; m5: M5Store; sim?: SimClient }) {
  useM5(m5);
  useCrownData(crown);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const [armed, setArmed] = useState<string>("");
  /** Last refusal of an order sent from this card, shown inside the card (not only at the cursor). */
  const [fail, setFail] = useState<{ text: string; at: number } | null>(null);
  useEffect(() => {
    if (!fail) return;
    const t = window.setTimeout(() => setFail(null), 6000);
    return () => window.clearTimeout(t);
  }, [fail]);
  const [detail, setDetail] = useState<PolityDetail | null>(null);
  const id = m5.diploId;

  // Capital, culture and chronicle of the realm (sim.query "polity"), refreshed while open.
  useEffect(() => {
    if (!id || !sim) return;
    let alive = true;
    const load = () =>
      void sim.query({ kind: "polity", id }).then((r) => {
        if (alive && r.kind === "polity") setDetail(r.detail && r.detail.polity.id === id ? r.detail : null);
      });
    load();
    const iv = window.setInterval(load, 4000);
    return () => {
      alive = false;
      window.clearInterval(iv);
    };
  }, [id, sim]);

  const p = id ? hud.polity(id) : undefined;
  const pid = crown.player;
  if (!id || !p || !pid) return null;

  const known = m5.knows(id);
  const rel = m5.relation(id);
  const rank = m5.rankOf(id);
  const war = crown.warWith(id);
  const myAllies = m5.allies().filter((a) => a !== id);
  const isBand = p.stage === "band";
  const meBand = hud.polity(pid)?.stage === "band";
  /** Why diplomacy with this realm is closed right now ("" = open): shown before any click. */
  const block = meBand
    ? "Seu povo ainda é um bando nômade: assente uma aldeia para enviar embaixadas e fazer tratados."
    : isBand
      ? "Bandos nômades não fazem diplomacia: só reinos assentados (com aldeia ou cidade)."
      : !known
        ? "Vocês ainda não se conhecem: explore até as terras deles."
        : "";
  const pending = war ? crown.data.peaceOffers.find((o) => o.warId === war.id && o.from === pid) : undefined;

  const send = (o: Record<string, unknown>, sfx: Parameters<CrownStore["submit"]>[1], note?: string) => {
    haptic(10);
    void crown.submit(M5Store.order({ polityId: pid, ...o }), sfx).then((r) => {
      if (r.ok && note) crown.say(note, "gold", 2800);
      if (r.ok) setFail(null);
      else setFail({ text: ORDER_REJECT_TEXT[r.reason as keyof typeof ORDER_REJECT_TEXT] ?? "A ordem foi recusada.", at: Date.now() });
    });
  };
  const arm = (key: string, run: () => void) => {
    if (armed !== key) {
      setArmed(key);
      bus.emit("sfx", { name: "tick" });
      return;
    }
    setArmed("");
    run();
  };

  const pct = (rel.value + 100) / 2;
  const d = detail?.polity.id === id ? detail : null;
  const capital = d?.cities.find((c) => c.id === p.capitalId)?.name ?? d?.cities[0]?.name ?? "";
  const people = [d?.culture?.name, d?.language ? `fala ${d.language.name}` : ""].filter(Boolean).join(" · ");
  return (
    <section className={styles.card} role="dialog" aria-label={`Diplomacia com ${known ? p.name : "reino desconhecido"}`}>
      <header className={styles.head}>
        <span className={styles.flag} data-unknown={!known || undefined}>
          {known ? <Flag spec={p.flag} size={56} /> : <b>?</b>}
        </span>
        <div className={styles.title}>
          <span className={styles.kicker}>Carta diplomática</span>
          <h2>{known ? p.name : "Desconhecida"}</h2>
          <span className={styles.muted}>
            {known ? `${POLITY_STAGE_LABEL[p.stage]} · ${fmtPeople(p.pop)} · ${p.settlements} ${p.settlements === 1 ? "cidade" : "cidades"}` : "Ainda não descoberta pelos nossos exploradores."}
          </span>
        </div>
        {rank && (
          <Tip term="ranking">
            <span className={styles.rank} data-tier={rank.tier}>
              <b>{rank.rank}º</b>
              <small>{TIER_LABEL[rank.tier]}</small>
            </span>
          </Tip>
        )}
        <button type="button" className={styles.close} aria-label="Fechar (Esc)" onClick={() => m5.closeDiplomacy()}>
          ✕
        </button>
      </header>

      <div className={styles.body}>
        {known && (
          <div className={styles.facts}>
            <dl className={styles.factList}>
              <div>
                <dt>Capital</dt>
                <dd>{capital || (isBand ? "acampamento" : "—")}</dd>
              </div>
              <div>
                <dt>Povo</dt>
                <dd>{people || "—"}</dd>
              </div>
              <div>
                <dt>Terras</dt>
                <dd>{p.area > 0 ? fmtArea(areaKm2(p.area, p.capitalLat)) : "errantes"}</dd>
              </div>
            </dl>
            <div className={styles.factActions}>
              <button type="button" className={styles.ink} onClick={() => bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: CITY_FLY_WIDTH_KM })}>
                <span className={styles.btnLine}>
                  <svg viewBox="-12 -12 24 24" width="14" height="14" aria-hidden>
                    <path d="M-8 7 C-4 6 2 1 7 -7" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
                    <path d="M2 -7 L7 -7 L7 -2" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {p.capitalId ? "Ir à capital" : "Ir até lá"}
                </span>
              </button>
              <button type="button" className={styles.ink} onClick={() => bus.emit("chronicleToggle", { open: true, eventId: d?.eventIds[0] })}>
                <span className={styles.btnLine}>
                  <svg viewBox="-12 -12 24 24" width="14" height="14" aria-hidden>
                    <path d="M0 -6 C-3 -8 -6.6 -8 -9 -7 L-9 7 C-6.6 6 -3 6 0 8 C3 6 6.6 6 9 7 L9 -7 C6.6 -8 3 -8 0 -6 Z M0 -6 L0 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
                  </svg>
                  Crônica
                </span>
              </button>
            </div>
          </div>
        )}
        <div className={styles.relation}>
          <span className={styles.relLabel}>
            <Term id="relacoes">Relação</Term>
            <b data-tone={rel.value >= 10 ? "good" : rel.value <= -10 ? "bad" : undefined}>
              {rel.value > 0 ? "+" : ""}
              {Math.round(rel.value)} · {war ? "Em guerra" : relationWord(rel.value)}
            </b>
          </span>
          <Tip text="−100 inimigos jurados, +100 irmãos de sangue. Sobe com tratados, presentes e “Melhorar relações”; cai com guerras, recusas e rivalidade.">
            <span className={styles.balance} aria-hidden>
              <i className={styles.balanceFill} style={{ left: rel.value >= 0 ? "50%" : `${pct}%`, width: `${Math.abs(rel.value) / 2}%` }} data-neg={rel.value < 0 || undefined} />
              <i className={styles.balanceMark} style={{ left: `${pct}%` }} />
            </span>
          </Tip>
          {rel.reasons && rel.reasons.length > 0 && (
            <ul className={styles.reasons}>
              {rel.reasons.slice(0, 5).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          {rel.canEnter === false && !war && <p className={styles.allies} data-bad>Fronteira fechada: nossas tropas não entram nessas terras.</p>}
          {block && (
            <p className={styles.blockNote} role="note">
              <b>Diplomacia fechada.</b> {block}
            </p>
          )}
          {fail && (
            <p key={fail.at} className={styles.failNote} role="alert">
              <b>Recusado:</b> {fail.text}
            </p>
          )}
          <button
            type="button"
            className={styles.gold}
            disabled={!!war || !!block || m5.envoy?.targetId === id}
            onClick={() => send({ kind: "improveRelations", targetId: id }, "seal", `Um enviado parte para ${p.shortName}.`)}
          >
            {m5.envoy?.targetId === id ? "Enviado na corte deles" : "Melhorar relações"}
            <small>
              {m5.envoy?.targetId === id
                ? `+3 de relação por mês · ${Math.max(0, Math.ceil((m5.envoy.untilDay - crown.data.day) / 30))} meses`
                : block
                  ? isBand ? "bandos não recebem enviados" : meBand ? "um bando não envia embaixadas" : "reino ainda desconhecido"
                  : war
                    ? "em guerra: faça a paz primeiro"
                    : m5.envoy
                  ? `troca o enviado que está em ${hud.polity(m5.envoy.targetId)?.shortName ?? "outra corte"}`
                  : "um enviado: +3 de relação por mês, por 24 meses"}
            </small>
          </button>
        </div>

        <h3 className={styles.h}>
          <Term id="tratados">Tratados</Term>
        </h3>
        <ul className={styles.treaties}>
          {TREATY_ORDER.map((t, i) => {
            const on = rel.treaties.includes(t);
            const will = rel.willing?.[t];
            return (
              <li key={t} className={styles.treaty} data-on={on || undefined} style={{ animationDelay: `${0.05 * i}s` }}>
                <TreatyGlyph t={t} />
                <span className={styles.treatyText}>
                  <Tip text={TREATY_BLURB[t]}>
                    <b>{TREATY_LABEL[t]}</b>
                  </Tip>
                  <small>
                    {on ? "Em vigor" : block ? (isBand ? "Bandos não assinam tratados" : meBand ? "Assente uma aldeia primeiro" : "Reino desconhecido") : war ? "Em guerra: faça a paz primeiro" : will === undefined ? "Aceita se relação + interesse passarem da relutância" : will >= 0 ? "Devem aceitar" : `Relutantes (faltam ${Math.ceil(-will)})`}
                  </small>
                </span>
                {on ? (
                  <button type="button" className={styles.ink} data-armed={armed === `b${t}` || undefined} onClick={() => arm(`b${t}`, () => send({ kind: "breakPact", targetId: id, treaty: t }, "crack", `${TREATY_LABEL[t]} rompida.`))}>
                    {armed === `b${t}` ? "Confirmar" : "Romper"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.ink}
                    disabled={!!war || !!block}
                    data-hint={will !== undefined && will < 0 ? true : undefined}
                    onClick={() => send({ kind: "proposePact", targetId: id, treaty: t }, "seal")}
                  >
                    Propor
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        <h3 className={styles.h}>
          <Term id="guerra">Guerra</Term>
        </h3>
        {war ? (
          <div className={styles.war}>
            <p className={styles.warLine}>
              <strong>Em guerra</strong> · {war.name}
            </p>
            <div className={styles.row}>
              <Tip text="Cada aliado recebe a convocação e decide; quem recusar perde 30 de relação conosco.">
                <button type="button" className={styles.ink} disabled={myAllies.length === 0} onClick={() => send({ kind: "callAllies", warId: war.id }, "warDeclared", "Mensageiros partem para os aliados.")}>
                  Chamar aliados ({myAllies.length})
                </button>
              </Tip>
              {pending ? (
                <span className={styles.muted}>Paz proposta ({PEACE_TERMS_LABEL[pending.terms]}): aguardando resposta</span>
              ) : (
                (["white", "cede"] as PeaceTerms[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={styles.ink}
                    onClick={() =>
                      void crown.submit({ kind: "offerPeace", polityId: pid, warId: war.id, terms: t }, "seal").then((r) => {
                        if (r.ok) crown.notePeaceSent(war.id, id, t);
                      })
                    }
                  >
                    {PEACE_TERMS_LABEL[t]}
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className={styles.war}>
            {myAllies.length > 0 && (
              <p className={styles.allies}>
                <Term id="alianca">Aliados</Term> chamados se declararmos: {myAllies.map((a) => hud.polity(a)?.shortName ?? "?").join(", ")}. Cada um precisa aceitar, como numa guerra defensiva; quem recusar perde relação.
              </p>
            )}
            {rel.treaties.includes("alliance") && <p className={styles.allies} data-bad>Somos aliados: romper a aliança antes de declarar.</p>}
            <button
              type="button"
              className={styles.warBtn}
              data-armed={armed === "war" || undefined}
              disabled={isBand || meBand || !known || rel.treaties.includes("alliance")}
              onClick={() => arm("war", () => {
                haptic([20, 50, 30]);
                void crown.submit({ kind: "declareWar", polityId: pid, targetId: id }, "warDeclared");
              })}
            >
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                <path d="M-8 8 L6 -6 M3 -8 L8 -3 M-8 -8 L6 6 M3 8 L8 3" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
              </svg>
              {armed === "war" ? "Confirmar a guerra" : "Declarar guerra"}
              <small>{isBand ? "bandos não podem ser atacados" : meBand ? "um bando não declara guerras" : `${ORDER_COST.declareWarAutoridade} de Autoridade · −relação com todos`}</small>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function TreatyGlyph({ t }: { t: TreatyKind }) {
  const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg className={styles.treatyGlyph} viewBox="-12 -12 24 24" width="26" height="26" aria-hidden>
      {t === "mapShare" && <path {...s} d="M-9 -6 L-3 -8 L3 -6 L9 -8 L9 6 L3 8 L-3 6 L-9 8 Z M-3 -8 L-3 6 M3 -6 L3 8" />}
      {t === "openBorders" && <path {...s} d="M-9 8 L-9 -4 L-4 -8 M9 8 L9 -4 L4 -8 M-5 2 L5 2 M2 -1 L5 2 L2 5" />}
      {t === "alliance" && <path {...s} d="M-9 2 L-4 -3 L0 0 L4 -3 L9 2 M-4 -3 L-1 -6 L3 -6 M-6 5 L-2 8 M0 3 L3 6" />}
      {t === "portShare" && <path {...s} d="M0 -9 L0 7 M-4 -6 L4 -6 M-8 2 C-7 7 7 7 8 2 M-8 2 L-6 4 M8 2 L6 4" />}
    </svg>
  );
}

/** Small chip used by lists (ranking, treaties) to show a realm or "?" when undiscovered. */
export function RealmChip({ bus, m5, id }: { bus: Bus; m5: M5Store; id: PolityId }) {
  const hud = attachSimHud(bus);
  const p = hud.polity(id);
  const known = m5.knows(id);
  return (
    <button type="button" className={styles.chip} onClick={() => m5.openDiplomacy(id)}>
      {known && p ? <Flag spec={p.flag} size={18} /> : <b className={styles.chipQ}>?</b>}
      {known && p ? p.shortName : "Desconhecida"}
    </button>
  );
}
