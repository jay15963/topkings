"use client";

/**
 * GDD §6f "Revolta" band of the city window: the town's revolt % on a green → red gauge (with where it
 * is heading and the 55 / 75 thresholds), its tier, the months left before a rising, every cause with
 * its signed weight (query {kind:"revolt"}, view only), the "Alívio de imposto" toggle (order
 * setTaxRelief), the administration state (guarnição, Casa do Governador, Orçamento da Corte, ligação)
 * and what helps. Refreshes when the revolt layer changes and every few seconds while open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { RevoltFactor, RevoltView } from "@/game/sim/society/revolt";
import { RISE_MONTHS } from "@/game/sim/society/tuning";
import { attachCrown, useCrownView } from "../crown/crownStore";
import { attachRevolt, riseIn, useRevolt } from "../revoltStore";
import { attachSimHud } from "../simHud";
import { Term, Tip } from "../codex/Tip";
import { fmtNum } from "./meta";
import styles from "./Economy.module.css";

const REFRESH_MS = 3000;

const TIER_LABEL: Record<RevoltView["tier"], string> = {
  calm: "Tranquila",
  risk: "Risco de levante",
  imminent: "Levante iminente",
  risen: "Levantada",
};

/** Same stops as the Revolta map (render/territory/shaders.ts revoltRamp). */
const RAMP = "linear-gradient(90deg, #1f6b30 0%, #5e9a3e 28%, #b9c25a 45%, #e3b52e 55%, #e07b26 66%, #cf3f1c 78%, #7d0f0a 100%)";

function signed(v: number): string {
  const r = Math.round(v * 10) / 10;
  if (Math.abs(r) < 0.05) return "0";
  const t = Math.abs(r) >= 10 ? String(Math.round(Math.abs(r))) : String(Math.abs(r)).replace(".", ",");
  return `${r > 0 ? "+" : "−"}${t}`;
}

/** Tooltip of one cause: what it is and how to act on it. */
const FACTOR_HELP: Partial<Record<RevoltFactor["key"], string>> = {
  base: "O ponto de partida de toda cidade que não é a capital.",
  distance: "Dias de viagem até a capital além do alcance da coroa. O **Orçamento da Corte** aumenta o alcance; uma **Casa do Governador** perto faz a distância contar dela.",
  court: "O Orçamento da Corte muda o alcance da coroa: × 0,7 com orçamento zero, × 1 no padrão (60%), × 1,3 no máximo.",
  governor: "Uma Casa do Governador a até ~200 km: a distância passa a contar dela, não só da capital.",
  culture: "Gente de outra cultura obedece menos. Cultura irmã pesa menos que uma estrangeira.",
  legitimacy: "A legitimidade do governante acalma todas as cidades.",
  overext: "Reino grande demais para o seu estágio: cada cidade a mais pesa.",
  frag: "Geografia, não território: uma cidade em costa recortada, ilha, península ou serra, numa região densa do Velho Mundo e longe da capital, puxa para ser cidade-estado. Costa reta não conta. Ligada à capital por rio, Veio ou Rota da Coroa, a força cai pela metade. Território que ainda não encosta no da capital não pesa.",
  link: "Rio, Veio ou uma [[rotas-da-coroa|Rota da Coroa]] ligando a cidade à capital.",
  war: "O cansaço de guerra do reino.",
  garrison: "Uma [[exercito|hoste]] própria parada na cidade (a até ~22 km, sem rota e fora de batalha). Mais homens, mais calma.",
  relief: "O alívio de imposto desta cidade.",
  sol: "Padrão de vida e instituições da cidade (fome e miséria inflamam; templos e conforto acalmam).",
  tax: "Impostos pesados sobre a cidade. O alívio de imposto tira esse peso.",
  other: "Fé, eventos e cercos recentes.",
};

export default function RevoltPanel({ bus, sid, name }: { bus: Bus; sid: number; name: string }) {
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const rs = useMemo(() => attachRevolt(bus), [bus]);
  useCrownView(crown);
  const rver = useRevolt(rs);
  const [view, setView] = useState<RevoltView | null>(null);
  const [open, setOpen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const pid = crown.player;

  const refresh = useCallback(() => {
    const my = ++seq.current;
    void crown.query({ kind: "revolt", settlementId: sid }).then((r) => {
      if (my !== seq.current) return;
      setView(r && r.kind === "revolt" ? r.view : null);
    });
  }, [crown, sid]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh, rver]);

  // quick values from the snapshot layer while the query is on its way
  const quick = rs.get(sid);
  if (!view && !quick) return null;
  const pct = view ? view.revolt : quick!.revolt;
  const tier: RevoltView["tier"] = view ? view.tier : quick!.tier;
  const isCap = view ? view.isCapital : false;
  const months = view ? view.months : quick!.months;

  if (isCap)
    return (
      <section className={styles.revoltBox} data-tier="capital" aria-label={`Revolta em ${name}`}>
        <div className={styles.revoltHead}>
          <Term id="lealdade">Revolta</Term>
          <span className={styles.revoltCap}>♛ Capital: a sede da coroa não se levanta. As outras cidades contam a distância a partir daqui.</span>
        </div>
      </section>
    );

  const expanded = open ?? tier !== "calm";
  const target = view ? view.target : pct;
  const day = attachSimHud(bus).day;
  const calmYears = view && view.calmUntil > day ? Math.max(1, Math.round((view.calmUntil - day) / 365)) : 0;
  const status =
    tier === "risen"
      ? "A cidade se levantou: Guerra de Independência. Destrua as hostes rebeldes e retome as cidades para esmagar o levante."
      : tier === "imminent"
        ? `No vermelho há ${months} de ${RISE_MONTHS} meses: se nada mudar, ${name} se levanta em ${riseIn(months)}.`
        : calmYears
          ? `Calma depois de um levante esmagado: por mais ${calmYears} ${calmYears > 1 ? "anos" : "ano"} ninguém ousa se levantar.`
          : tier === "risk"
            ? "Risco de levante: acima de 75% a cidade começa a contar os meses até se levantar."
            : "Tranquila.";
  const relief = view?.relief ?? false;
  const toggleRelief = () => {
    if (!pid || busy) return;
    setBusy(true);
    void crown.submit({ kind: "setTaxRelief", polityId: pid, settlementId: sid, on: !relief }, "orderGiven").then((r) => {
      setBusy(false);
      if (r.ok) {
        crown.say(!relief ? `${name}: alívio de imposto ligado` : `${name}: alívio de imposto desligado`, "gold", 2200);
        refresh();
      }
    });
  };
  const factors = view?.factors ?? [];
  const maxPts = Math.max(1, ...factors.map((f) => Math.abs(f.pts)));
  const linked = factors.some((f) => f.key === "link");
  const risen = tier === "risen";

  return (
    <section className={styles.revoltBox} data-tier={tier} aria-label={`Revolta em ${name}`}>
      <div className={styles.revoltHead}>
        <Term id="lealdade">Revolta</Term>
        <b className={styles.revoltPct}>{pct}%</b>
        <span className={styles.revoltTier} data-tier={tier}>
          {tier !== "calm" && <i aria-hidden />}
          {TIER_LABEL[tier]}
        </span>
        {view && !risen && Math.abs(target - pct) >= 2 && (
          <Tip text="Para onde a revolta caminha mês a mês com os motivos de hoje (o equilíbrio da cidade).">
            <span className={styles.revoltTrend} data-up={target > pct || undefined}>
              {target > pct ? "▲" : "▼"} tende a {target}%
            </span>
          </Tip>
        )}
        <button type="button" className={styles.revoltMore} aria-expanded={expanded} onClick={() => {
          bus.emit("sfx", { name: expanded ? "close" : "open" });
          setOpen(!expanded);
        }}>
          {expanded ? "Ocultar motivos" : "Ver motivos"}
          <svg viewBox="-6 -6 12 12" width="9" height="9" aria-hidden>
            <path d="M-4 -2 L0 2 L4 -2" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className={styles.revoltGauge} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`Revolta ${pct}%`}>
        <div className={styles.revoltTrack} style={{ background: RAMP }} />
        <div className={styles.revoltVeil} style={{ left: `${pct}%` }} />
        <i className={styles.revoltTick} style={{ left: "55%" }} />
        <i className={styles.revoltTick} style={{ left: "75%" }} />
        {view && !risen && Math.abs(target - pct) >= 2 && <i className={styles.revoltTarget} style={{ left: `${target}%` }} />}
        <i className={styles.revoltNeedle} style={{ left: `${pct}%` }} data-tier={tier} />
      </div>
      <p className={styles.revoltStatus} data-tier={tier}>{status}</p>
      {tier === "imminent" && (
        <div className={styles.revoltMonths} aria-hidden>
          <i style={{ width: `${Math.min(100, (months / RISE_MONTHS) * 100)}%` }} />
        </div>
      )}
      {expanded && (
        <div className={styles.revoltBody}>
          {view ? (
            <ul className={styles.revoltFactors}>
              {factors.map((f) => (
                <li key={f.key} data-up={f.pts > 0 || undefined} data-base={f.key === "base" || undefined}>
                  <Tip text={FACTOR_HELP[f.key] ?? f.label}>
                    <span className={styles.revoltLabel}>
                      {f.label}
                      {f.note && <small>{f.note}</small>}
                    </span>
                  </Tip>
                  <span className={styles.revoltBar} aria-hidden>
                    {f.key !== "base" && <i style={{ width: `${Math.round((Math.abs(f.pts) / maxPts) * 100)}%` }} />}
                  </span>
                  <b>{signed(f.pts)}</b>
                </li>
              ))}
              <li className={styles.revoltSum}>
                <span className={styles.revoltLabel}>Equilíbrio de hoje</span>
                <span />
                <b>{target}%</b>
              </li>
            </ul>
          ) : (
            <p className={styles.muted}>Lendo os motivos…</p>
          )}
          {!risen && (
            <div className={styles.revoltAdmin}>
              <Tip text="A cidade paga só 40% da capitação e do imposto de produção: menos Riqueza, menos revolta (e some o peso dos impostos pesados).">
                <button type="button" className={styles.revoltSwitch} aria-pressed={relief} disabled={busy || !pid} onClick={toggleRelief}>
                  <span className={styles.revoltKnob} aria-hidden />
                  Alívio de imposto
                </button>
              </Tip>
              {view && (
                <>
                  <Tip text="Uma hoste própria parada na cidade (a até ~22 km, sem rota e fora de batalha) reduz a revolta e o tamanho de um levante, e impede que a cidade adira a um levante vizinho. Só tropa conta, com 100 homens ou mais: colonos e exploradores não são guarnição. Vale na hora em que a hoste para.">
                    <span className={styles.revoltChip} data-on={view.garrisonMen >= 100 || undefined}>
                      ⚔ {view.garrisonMen >= 100 ? `Guarnição: ${fmtNum(view.garrisonMen)} homens` : "Sem guarnição"}
                    </span>
                  </Tip>
                  <Tip text="A Casa do Governador (Instituição, Vila ou maior) faz esta cidade e as vizinhas a até ~200 km contarem a distância dela, não só da capital.">
                    <span className={styles.revoltChip} data-on={view.govDays >= 0 || undefined}>
                      ⌂ {view.govDays >= 0 ? `Governador: ${view.govName} (${fmtNum(view.govDays, 1)} dias)` : "Sem Casa do Governador por perto"}
                    </span>
                  </Tip>
                  <Tip text="O Orçamento da Corte muda o alcance da coroa em dias de viagem: × 0,7 com orçamento zero, × 1 no padrão, × 1,3 no máximo.">
                    <span className={styles.revoltChip} data-on={view.courtMul > 1.001 || undefined} data-off={view.courtMul < 0.999 || undefined}>
                      ♛ Corte: alcance {fmtNum(view.reachDays, 1)} dias (× {view.courtMul.toFixed(2).replace(".", ",")}) · cidade a {fmtNum(view.days, 1)} dias
                    </span>
                  </Tip>
                  <Tip text="Rio, Veio ou uma [[rotas-da-coroa|Rota da Coroa]] ligando a feira da cidade à da capital acalmam a cidade.">
                    <span className={styles.revoltChip} data-on={linked || undefined}>⇌ {linked ? "Ligada à capital" : "Sem ligação com a capital"}</span>
                  </Tip>
                </>
              )}
            </div>
          )}
          {!risen && (
            <p className={styles.revoltHelp}>
              <b>O que ajuda:</b> parar uma hoste na cidade (guarnição), subir o Orçamento da Corte, construir uma Casa do Governador (nos lotes: Instituição), ligar a cidade à capital por uma Rota da Coroa e o alívio de imposto.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
