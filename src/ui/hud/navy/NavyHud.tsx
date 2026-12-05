"use client";

/**
 * M5 Passada B "Interface naval" (ui-navy). Mounted once (via EconWindows): the fleet card of the
 * selected fleet (ships with hull bars, attrition bar, supply icon, transport and the hold with
 * carregar / descarregar at a port), the map-pick flow for Mover / Desembarcar (closed-sea warning),
 * and the city-window opener (a tap on one of our cities at any regional zoom; dev handle
 * `window.__topkingsCity(sid)`).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import { attachCrown, useCrownData, useCrownView } from "../crown/crownStore";
import { attachSimHud } from "../simHud";
import { attachEcon, useEcon } from "../economy/econStore";
import { Term, Tip } from "../codex/Tip";
import GoodIcon from "../economy/GoodIcon";
import { GOODS_UI, fmtNum } from "../economy/meta";
import { CLOSED_SEA_TEXT, MERGE_KM, km, OPEN_SEA_TEXT, FLEET_REASON_TEXT, FLEET_TIER_TEXT, NavyStore, attachNavy, useNavy, type FleetView, type Tier } from "./navyView";
import styles from "./Navy.module.css";
import { NavalUnit } from "../unit";
import { etaText } from "../crown/format";

export const SHIP_GLYPH: Record<string, string> = {
  barcoRemo: "M-9 2 Q0 6 9 2 L7 5 Q0 8 -7 5 Z M-6 1 L-9 -4 M-2 1 L-4 -5 M2 1 L1 -5 M6 1 L6 -4",
  barcaCarga: "M-10 1 L10 1 L8 6 L-8 6 Z M-6 1 L-6 -3 L6 -3 L6 1 M0 -3 L0 -8",
  gale: "M-10 2 L9 2 L11 0 M-8 2 Q0 7 8 2 M0 2 L0 -9 L6 -2 L0 -2 M-6 3 L-8 7 M-2 4 L-3 8 M2 4 L2 8 M6 3 L7 7",
  galeGrande: "M-11 1 L10 1 L12 -1 M-9 1 Q0 8 9 1 M-2 1 L-2 -9 L4 -3 L-2 -3 M3 1 L3 -7 L8 -2 L3 -2 M-7 3 L-9 7 M-3 4 L-4 8 M1 4 L1 8 M5 4 L6 8",
  nauVela: "M-9 3 Q0 8 9 3 L10 0 L-10 0 Z M-1 0 L-1 -10 M-1 -9 Q6 -6 -1 -2 M-1 -9 Q-7 -5 -1 -1",
};
const SHIP_DEFAULT = "M-8 3 L8 3 L5 7 L-5 7 Z M0 3 L0 -8 L6 1 L0 1";

export function ShipGlyph({ kind, size = 20 }: { kind: string; size?: number }) {
  return (
    <svg viewBox="-12 -12 24 24" width={size} height={size} aria-hidden className={styles.glyph}>
      <path d={SHIP_GLYPH[kind] ?? SHIP_DEFAULT} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Small supply icon (barrel) coloured by tier; red pulses (critical). */
export function SupplyIcon({ tier }: { tier: Tier }) {
  return (
    <svg viewBox="-8 -8 16 16" width={14} height={14} className={styles.supply} data-tier={tier} aria-hidden>
      <path d="M-4 -6 Q-6 0 -4 6 L4 6 Q6 0 4 -6 Z M-5 -2 L5 -2 M-5 2 L5 2" fill="currentColor" fillOpacity={0.3} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
    </svg>
  );
}

export function AttrBar({ tier, fill, label }: { tier: Tier; fill: number; label?: string }) {
  return (
    <span className={styles.attr} data-tier={tier} aria-label={label}>
      <span className={styles.attrFill} style={{ width: `${Math.max(4, Math.min(100, fill * 100))}%` }} />
    </span>
  );
}

export function fleetAttrText(f: FleetView): string {
  const reasons = f.attrition.reasons.map((r) => FLEET_REASON_TEXT[r] ?? r).filter(Boolean);
  return `[[desgaste-mar|Desgaste no mar]]: ${FLEET_TIER_TEXT[f.attrition.tier]}${reasons.length ? ` (${reasons.join("; ")})` : ""} Na costa gasta devagar, em alto mar depressa. O [[reparo]] só acontece no verde, perto de cidade própria, aliada ou com [[portos-compartilhados|portos compartilhados]].`;
}

/** A second tap within this many screen px of the staked destination confirms it (same as a host). */
const CONFIRM_PX = 44;

export default function NavyHud({ bus }: { bus: Bus }) {
  const navy = useMemo(() => attachNavy(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const econ = useMemo(() => attachEcon(bus), [bus]);
  useNavy(navy);
  useCrownData(crown);
  useCrownView(crown);
  useEcon(econ);
  const widthKm = useRef(4000);
  useEffect(() => bus.on("camera", (c) => void (widthKm.current = c.widthKm)), [bus]);

  // Map taps: the fleet's route (shared Unit flow) / Desembarcar pick, and taps on our fleets.
  useEffect(() => {
    const fleetReject = (reason: string) => {
      if (reason === "openSea") {
        crown.say(OPEN_SEA_TEXT, "vermilion", 5200);
        navy.openSeaBlock = true;
        navy.bump();
        window.setTimeout(() => {
          navy.openSeaBlock = false;
          navy.bump();
        }, 5300);
      } else if (reason === "closedSea") {
        crown.say(CLOSED_SEA_TEXT, "vermilion", 4200);
        navy.closedSea = true;
        navy.bump();
        window.setTimeout(() => {
          navy.closedSea = false;
          navy.bump();
        }, 4300);
      }
    };
    const offs = [
      bus.on("mapTap", ({ lon, lat, unitId }) => {
        const pid = crown.player;
        if (!pid) return;
        const f = navy.selected ? navy.fleet(navy.selected) : undefined;
        const kmPerPx = widthKm.current / Math.max(1, window.innerWidth);
        // A tap on another unit is a selection, not a destination.
        if (f && !unitId && navy.pick !== "disembark") {
          // Exactly like a host (shared Unit flow, ../unit.ts): the first tap draws the sim's route
          // preview (same stroke, colours and ETA pennant); a tap on its end (or OK / Enter) sends it.
          const pv = crown.preview;
          if (pv && pv.unit.domain === "sea" && pv.unit.id === f.id && km(lon, lat, pv.toLon, pv.toLat) / kmPerPx <= CONFIRM_PX) {
            navy.pick = "";
            navy.bump();
            void crown.confirmPreview().then((r) => r && !r.ok && fleetReject(r.reason as string));
            return;
          }
          const u = new NavalUnit(f);
          void crown.requestUnitPreview(u, lon, lat).then((p) => {
            if (p || crown.previewPending || navy.selected !== f.id) return;
            crown.say(crown.previewFail || "Sem caminho por mar até lá.", "vermilion", 3600);
            bus.emit("sfx", { name: "orderRejected" });
          });
          return;
        }
        if (f && !unitId) {
          // Desembarcar: the first tap stakes the beach, a tap on the stake confirms.
          const kind = "disembark" as const;
          const t = navy.target;
          if (!t || t.kind !== kind || km(lon, lat, t.lon, t.lat) / kmPerPx > CONFIRM_PX) {
            navy.target = { lon, lat, kind };
            navy.bump();
            bus.emit("sfx", { name: "routeDraw" });
            crown.say("Toque de novo na praia para desembarcar", "gold", 2200);
            return;
          }
          navy.pick = "";
          navy.target = null;
          navy.bump();
          const o = NavyStore.order({ kind: "disembark", polityId: pid, fleetId: f.id, toLon: t.lon, toLat: t.lat });
          void crown.submit(o, "armyArrived").then((r) => {
            if (!r.ok) fleetReject(r.reason as string);
            else crown.say("As tropas descem à praia.", "gold", 2400);
          });
          return;
        }
        // A tap on a fleet marker: render-navy registers fleets as −fleetId (army ids share numbers).
        const tapped = unitId && unitId < 0 ? navy.fleet(-unitId) : undefined;
        if (tapped && tapped.polityId === pid) {
          // Tapping the selected fleet again cancels its destination, like a host.
          if (tapped.id === navy.selected) void crown.cancelDestination(new NavalUnit(tapped));
          else {
            crown.clearPreview();
            navy.select(tapped.id);
          }
          return;
        }
        // Cities and realms: the map-click router (ui/hud/mapClick.ts, run by CivCard).
      }),
    ];
    (window as unknown as { __topkingsCity?: (sid?: number) => number }).__topkingsCity = (sid?: number) => {
      const id = sid ?? econ.cities[0]?.settlementId ?? 0;
      if (id) econ.setCity(id);
      return id;
    };
    (window as unknown as { __topkingsNavy?: NavyStore }).__topkingsNavy = navy;
    return () => offs.forEach((o) => o());
  }, [bus, navy, crown, econ]);

  // Esc drops the pick, then the fleet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (crown.preview?.unit.domain === "sea") {
        crown.clearPreview();
        if (navy.pick) navy.setPick("");
      } else if (navy.target) {
        navy.target = null;
        navy.bump();
      } else if (navy.pick) navy.setPick("");
      else if (navy.selected) navy.select(0);
      else return;
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [navy, crown]);

  const f = navy.selected ? navy.fleet(navy.selected) : undefined;
  // An army in the thumb zone wins the bottom-left corner; the fleet card comes back when it is released.
  if (!f || !crown.player || crown.selected || attachSimHud(bus).onboarding) return null;
  return <FleetCard key={f.id} bus={bus} navy={navy} f={f} />;
}

function nearestOwnCity(bus: Bus, pid: number, lon: number, lat: number, radiusKm: number): number {
  const b = attachSimHud(bus).settlements;
  if (!b) return 0;
  const k = Math.cos((lat * Math.PI) / 180);
  let best = 0;
  let bestD = radiusKm * radiusKm;
  for (let i = 0; i < b.count; i++) {
    if (b.polityId[i] !== pid) continue;
    const dx = (b.lon[i] - lon) * 111.2 * k;
    const dy = (b.lat[i] - lat) * 111.2;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = b.id[i];
    }
  }
  return best;
}

/** The own port town the fleet is moored at (navy-core sends `inPort`; the town is the nearest own one ≤ 40 km). */
function portCity<T extends { settlementId: number }>(bus: Bus, cities: T[], pid: number, f: FleetView): T | undefined {
  if (f.portId) return cities.find((c) => c.settlementId === f.portId);
  if (!f.inPort) return undefined;
  const sid = nearestOwnCity(bus, pid, f.lon, f.lat, 40);
  return sid ? cities.find((c) => c.settlementId === sid) : undefined;
}

function FleetCard({ bus, navy, f }: { bus: Bus; navy: NavyStore; f: FleetView }) {
  const crown = attachCrown(bus);
  const econ = attachEcon(bus);
  const pid = crown.player;
  const [armed, setArmed] = useState(0);
  const [good, setGood] = useState(-1);
  const port = portCity(bus, econ.cities, pid, f);
  const held = f.stock.reduce((a, s) => a + s.qty, 0);
  const send = (o: Record<string, unknown>, sfx: Parameters<typeof crown.submit>[1] = "orderGiven") => crown.submit(NavyStore.order({ polityId: pid, ...o }), sfx);
  const moveStock = (g: number, amount: number) =>
    void send({ kind: "fleetStock", fleetId: f.id, good: g, amount }, "seal").then((r) => {
      if (r.ok) crown.say(`${amount > 0 ? "Carregados" : "Descarregados"} ${fmtNum(Math.abs(amount))} de ${GOODS_UI[g].name.toLowerCase()}`, "gold", 2000);
    });
  const loadable = port
    ? GOODS_UI.map((g) => g.id)
        .filter((g) => port.stock[g] >= 1)
        .sort((a, b) => port.stock[b] - port.stock[a])
        .slice(0, 12)
    : [];
  const room = Math.max(0, f.stockCap - held);
  const step = (g: number) => Math.max(1, Math.min(room, Math.round(Math.max(5, (port?.stock[g] ?? 0) * 0.25))));
  const pv = crown.preview && crown.preview.unit.domain === "sea" && crown.preview.unit.id === f.id ? crown.preview : null;
  const hullPct = f.hull / Math.max(1, f.hullMax);
  const coastal = f.ships.some((s) => s.kind === "barcoRemo");
  const near = navy
    .mine()
    .filter((g) => g.id !== f.id && km(f.lon, f.lat, g.lon, g.lat) <= MERGE_KM)
    .slice(0, 2);
  return (
    <section className={styles.card} role="dialog" aria-label={`Frota: ${f.name}`} data-tier={f.attrition.tier}>
      <span className={styles.waves} aria-hidden />
      <header className={styles.head}>
        <span className={styles.headIcon}>
          <ShipGlyph kind={f.ships[0]?.kind ?? ""} size={26} />
        </span>
        <div className={styles.title}>
          <span className={styles.kicker}>
            <Term id="frota">Frota</Term> · {f.ships.length} {f.ships.length === 1 ? "navio" : "navios"}
            {f.inPort || f.portId ? ` · atracada em ${port?.name ?? "porto aliado"}` : f.openSea ? " · alto mar" : " · costa"}
          </span>
          <h3>{f.name}</h3>
        </div>
        <button type="button" className={styles.close} aria-label="Fechar (Esc)" onClick={() => navy.select(0)}>
          ✕
        </button>
      </header>

      <div className={styles.meters}>
        <Tip block text={`[[casco|Casco]] somado dos navios: ${fmtNum(f.hull)} de ${fmtNum(f.hullMax)}. Casco perdido volta só com [[reparo]].`}>
          <label className={styles.meter}>
            <span>Casco</span>
            <AttrBar tier={hullPct < 0.3 ? "red" : hullPct < 0.6 ? "yellow" : "green"} fill={hullPct} />
            <em>{Math.round(hullPct * 100)}%</em>
          </label>
        </Tip>
        <Tip block text={fleetAttrText(f)}>
          <label className={styles.meter}>
            <span>Desgaste</span>
            <AttrBar tier={f.attrition.tier} fill={1} />
            <em data-tier={f.attrition.tier}>{f.attrition.tier === "green" ? "verde" : f.attrition.tier === "yellow" ? "amarelo" : "vermelho"}</em>
          </label>
        </Tip>
        <Tip block text={`[[estoque-frota|Estoque da frota]]: tropas a até 40 km se abastecem dele como de uma cidade. Nível ${f.supplyTier === "red" ? "crítico" : f.supplyTier === "yellow" ? "baixo" : "bom"}.`}>
          <label className={styles.meter}>
            <span>
              Porão <SupplyIcon tier={f.supplyTier} />
            </span>
            <AttrBar tier={f.supplyTier} fill={f.stockCap ? held / f.stockCap : 0} />
            <em>
              {fmtNum(held)}/{fmtNum(f.stockCap)}
            </em>
          </label>
        </Tip>
      </div>

      <ul className={styles.ships}>
        {f.ships.map((s, i) => {
          const p = s.hull / Math.max(1, s.hullMax);
          return (
            <li key={s.id} className={styles.ship} style={{ animationDelay: `${i * 40}ms` }}>
              <ShipGlyph kind={s.kind} />
              <Tip term={s.kind}>
                <b>{s.label}</b>
              </Tip>
              <AttrBar tier={p < 0.3 ? "red" : p < 0.6 ? "yellow" : "green"} fill={p} label={`Casco ${Math.round(p * 100)}%`} />
              <small>{fmtNum(s.hull)}</small>
              {f.ships.length > 1 && (
                <Tip text="Separar este navio numa frota nova, no mesmo lugar. Útil para deixar um [[barco-remo|Barco a Remo]] na costa e levar o resto ao mar aberto.">
                  <button
                    type="button"
                    className={styles.mini}
                    aria-label={`Separar ${s.label}`}
                    onClick={() =>
                      void send({ kind: "splitFleet", fleetId: f.id, shipIds: [s.id] }, "orderGiven").then((r) => {
                        if (r.ok) crown.say(`${s.label} forma uma frota nova.`, "gold", 2200);
                      })
                    }
                  >
                    ⇱
                  </button>
                </Tip>
              )}
              <button
                type="button"
                className={styles.mini}
                data-armed={armed === s.id || undefined}
                title="Dissolver o navio (a madeira não volta)"
                onClick={() => {
                  if (armed !== s.id) {
                    setArmed(s.id);
                    bus.emit("sfx", { name: "tick" });
                    return;
                  }
                  setArmed(0);
                  void send({ kind: "disbandShip", shipId: s.id }, "crack");
                }}
              >
                {armed === s.id ? "Confirmar" : "✕"}
              </button>
            </li>
          );
        })}
      </ul>

      {coastal && (
        <Tip block text="O [[barco-remo|Barco a Remo]] só navega pela costa e sobe rios. Com ele, a frota inteira fica presa à costa: ordens para o mar aberto são recusadas. Separe o barco (⇱) para cruzar o mar.">
          <p className={styles.coastNote} data-alert={navy.openSeaBlock || undefined} role={navy.openSeaBlock ? "alert" : undefined}>
            〰 {navy.openSeaBlock ? "Só pela costa: o Barco a Remo não entra em mar aberto." : "Só pela costa: há Barco a Remo nesta frota."}
          </p>
        </Tip>
      )}

      {near.length > 0 && (
        <div className={styles.row}>
          {near.map((g) => (
            <Tip key={g.id} text={`Juntar a ${f.name} à ${g.name} (a até ${MERGE_KM} km). Navios, tropas e estoque passam para ela. Um [[barco-remo|Barco a Remo]] prende a frota toda à costa.`}>
              <button
                type="button"
                className={styles.pill}
                onClick={() =>
                  void send({ kind: "mergeFleets", fleetId: f.id, intoFleetId: g.id }, "seal").then((r) => {
                    if (r.ok) {
                      navy.select(g.id);
                      crown.say(`As frotas se juntam na ${g.name}.`, "gold", 2200);
                    } else if ((r.reason as string) === "limit") crown.say("Navios demais para uma frota só.", "vermilion", 2600);
                  })
                }
              >
                ⚓ Juntar à {g.name}
              </button>
            </Tip>
          ))}
        </div>
      )}

      {navy.closedSea && (
        <Tip block text="A [[zona-maritima|zona marítima]] de um reino (mar a até ~60 km da costa dele) fecha-se aos seus navios sem guerra, aliança, fronteiras abertas ou [[portos-compartilhados|portos compartilhados]].">
          <p className={styles.closedSea} role="alert">
            ⚓ Mar fechado: escolha outra rota ou negocie na Diplomacia.
          </p>
        </Tip>
      )}

      {f.cargo.length > 0 && (
        <div className={styles.row}>
          {f.cargo.map((c, i) => (
            <span key={i} className={styles.pill} title={`${c.units} ${c.units === 1 ? "unidade" : "unidades"}`}>
              ⛵ {c.name} · {fmtNum(c.men)}
            </span>
          ))}
        </div>
      )}

      <div className={styles.row}>
        <Tip text={`[[embarque|Transporte]]: ${fmtNum(f.aboard)} homens a bordo de ${fmtNum(f.transportCap)}. Hostes a até 30 km embarcam pelo botão Embarcar da hoste.`}>
          <span className={styles.pill}>
            <svg viewBox="-8 -8 16 16" width={12} height={12} aria-hidden>
              <circle cy={-3} r={2.6} fill="none" stroke="currentColor" strokeWidth={1.4} />
              <path d="M-5 6 C-4 1 4 1 5 6" fill="none" stroke="currentColor" strokeWidth={1.4} />
            </svg>
            {fmtNum(f.aboard)}/{fmtNum(f.transportCap)}
          </span>
        </Tip>
        {f.stock.length === 0 && <span className={styles.muted}>Porão vazio</span>}
        {f.stock.map((s) => (
          <Tip key={s.good} text={`${GOODS_UI[s.good]?.name ?? "Bem"}: ${fmtNum(s.qty, 1)} no porão.${port ? " Clique para descarregar." : ""}`}>
            <button type="button" className={styles.good} disabled={!port} onClick={() => moveStock(s.good, -Math.min(s.qty, Math.max(1, Math.round(s.qty / 2))))}>
              <GoodIcon good={s.good} size={16} />
              <b>{fmtNum(s.qty)}</b>
            </button>
          </Tip>
        ))}
      </div>

      {port ? (
        <div className={styles.load}>
          <span className={styles.loadHead}>
            Carregar do celeiro de <b>{port.name}</b> · espaço {fmtNum(room)}
          </span>
          <div className={styles.loadGoods}>
            {loadable.map((g) => (
              <button
                key={g}
                type="button"
                className={styles.good}
                aria-pressed={good === g}
                disabled={room < 1}
                title={`${GOODS_UI[g].name}: ${fmtNum(port.stock[g])} no celeiro`}
                onClick={() => {
                  setGood(g);
                  moveStock(g, step(g));
                }}
              >
                <GoodIcon good={g} size={16} />
                <small>+{fmtNum(step(g))}</small>
              </button>
            ))}
            {!loadable.length && <span className={styles.muted}>Celeiro vazio</span>}
          </div>
        </div>
      ) : (
        <p className={styles.muted}>Atraque num porto seu para carregar ou descarregar bens.</p>
      )}

      <div className={styles.actions}>
        <button type="button" className={styles.action} data-on={navy.pick === "move" || undefined} onClick={() => {
          navy.setPick(navy.pick === "move" ? "" : "move");
          if (navy.pick === "move") crown.say("Toque no mar: destino da frota", "gold", 2600);
        }}>
          Mover
        </button>
        <button
          type="button"
          className={styles.action}
          disabled={f.aboard <= 0}
          data-on={navy.pick === "disembark" || undefined}
          title={f.aboard > 0 ? "Toque na costa onde as tropas descem" : "Ninguém a bordo"}
          onClick={() => {
            navy.setPick(navy.pick === "disembark" ? "" : "disembark");
            if (navy.pick === "disembark") crown.say("Toque na costa: onde desembarcar", "gold", 2600);
          }}
        >
          Desembarcar
        </button>
        <button type="button" className={styles.action} onClick={() => bus.emit("flyTo", { lon: f.lon, lat: f.lat, widthKm: 900 })}>
          Ir até
        </button>
        <button type="button" className={styles.ok} disabled={!pv} data-ready={pv ? true : undefined} onClick={() => {
          navy.setPick("");
          void crown.confirmPreview();
        }}>
          OK
        </button>
      </div>
      {(pv || (crown.previewPending && crown.previewFleet === f.id)) && (
        <div className={styles.eta} key={pv ? `${pv.toLon.toFixed(3)},${pv.toLat.toFixed(3)}` : "pending"} aria-live="polite">
          {pv ? (
            <>
              <b>{etaText(pv.plan.etaDays, pv.plan.arriveDay, pv.toLat).split(" · ")[0]}</b>
              <span>{etaText(pv.plan.etaDays, pv.plan.arriveDay, pv.toLat).split(" · ")[1]}</span>
              <span>{Math.round(pv.plan.totalKm)} km</span>
              <em>Toque de novo ou OK</em>
            </>
          ) : (
            <span>Traçando a rota…</span>
          )}
        </div>
      )}
      {navy.pick && !pv && <p className={styles.pickHint}>{navy.pick === "move" ? "Escolha o destino no mar (Esc cancela)" : "Escolha a praia (Esc cancela)"}</p>}
    </section>
  );
}

