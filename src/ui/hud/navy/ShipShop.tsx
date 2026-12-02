"use client";

/**
 * City window "Construir navios" (ui-navy): the five approved ships with what each needs (porto,
 * Estaleiro, Ideia), their cost (Riqueza, mão de obra, madeira and other goods from the celeiro,
 * days) and their wood upkeep. First click opens the ship, second confirms (`buildUnit` with the sea
 * kind; navy-core validates port / shipyard / Idea).
 */
import { useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import { SETTLEMENT_FLAG } from "@/game/sim/types";
import { BUILDINGS } from "@/game/sim/economy/catalog";
import type { CityEconView } from "@/game/sim/economy/types";
import { attachCrown, useCrownData } from "../crown/crownStore";
import { attachSimHud } from "../simHud";
import { Term, Tip } from "../codex/Tip";
import GoodIcon from "../economy/GoodIcon";
import { GOODS_UI, fmtNum } from "../economy/meta";
import { NavyStore, attachNavy, ideaName, shipCatalog, useNavy, type ShipCost } from "./navyView";
import { ShipGlyph } from "./NavyHud";
import styles from "./Navy.module.css";

function settlementFlags(bus: Bus, sid: number): number {
  const b = attachSimHud(bus).settlements;
  if (!b) return 0;
  for (let i = 0; i < b.count; i++) if (b.id[i] === sid) return b.flags[i];
  return 0;
}

/** Estaleiro: econ-navy's building, or (before it lands) the "estaleiro" method of a port institution. */
function hasShipyard(c: CityEconView): boolean {
  return c.lots.some((l) => {
    const b = l.building >= 0 ? BUILDINGS[l.building] : null;
    if (!b || l.progress < 1) return false;
    return b.key === "estaleiro" || b.methods[l.method]?.key === "estaleiro";
  });
}

export default function ShipShop({ bus, c }: { bus: Bus; c: CityEconView }) {
  const navy = useMemo(() => attachNavy(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useNavy(navy);
  useCrownData(crown);
  const [open, setOpen] = useState("");
  const pid = crown.player;
  const sid = c.settlementId;
  const flags = settlementFlags(bus, sid);
  const sim = navy.portOf(sid);
  const coastal = sim ? sim.port && !sim.river : (flags & SETTLEMENT_FLAG.coastal) !== 0;
  const river = sim ? sim.river : (flags & SETTLEMENT_FLAG.river) !== 0;
  const yard = (sim?.shipyard ?? false) || hasShipyard(c);
  const r = crown.data.realm;
  if (!pid || (!coastal && !river)) return null;

  const why = (s: ShipCost): string => {
    if (!coastal && !(river && s.riverOk)) return river ? "só barcos a remo em porto de rio" : "precisa de porto";
    if (s.needsShipyard && !yard) return "precisa de Estaleiro";
    const missing = s.ideas.filter((k) => navy.ideaKnown(k) === false);
    if (missing.length) return `requer a Ideia ${missing.map(ideaName).join(" e ")}`;
    if (r && (s.riqueza > r.riqueza || s.mao > r.maoDeObra)) return "falta Riqueza ou mão de obra";
    const short = s.goods.find((g) => (c.stock[g.good] ?? 0) < g.qty);
    if (short) return `falta ${GOODS_UI[short.good].name.toLowerCase()} no celeiro`;
    return "";
  };
  const build = (s: ShipCost) =>
    void crown.submit(NavyStore.order({ kind: "buildShip", polityId: pid, settlementId: sid, shipKind: s.kind }), "armyRaised").then((res) => {
      if (res.ok) crown.say(`${c.name}: ${s.label} no estaleiro`, "gold", 2400);
    });

  return (
    <div className={styles.shop}>
      <div className={styles.shopHead}>
        <Term id="navio">Construir navios</Term>
        <Tip text="Cidade [[porto-naval|portuária]] (no litoral). Cidades de rio com saída para o mar só fazem Barcos a Remo.">
          <span className={styles.req} data-ok={String(coastal || river)}>{coastal ? "⚓ porto" : "⚓ porto de rio"}</span>
        </Tip>
        <Tip text="O [[estaleiro|Estaleiro]] é um lote de Instituição em cidade costeira. Galé, Galé Grande e Nau exigem um.">
          <span className={styles.req} data-ok={String(yard)}>{yard ? "✓ Estaleiro" : "✗ sem Estaleiro"}</span>
        </Tip>
      </div>
      {(navy.builds.get(sid)?.length ?? 0) > 0 && (
        <div className={styles.queue}>
          {navy.builds.get(sid)!.map((b, i) => (
            <span key={i} className={styles.queueItem} title={`${b.days} dias`}>
              <ShipGlyph kind={b.kind} size={16} />
              {shipCatalog().find((x) => x.kind === b.kind)?.label ?? b.kind}
              <i style={{ width: `${Math.round(b.progress * 100)}%` }} />
            </span>
          ))}
        </div>
      )}
      <div className={styles.ships5}>
        {shipCatalog().map((s, i) => {
          const w = why(s);
          const upkeep = s.upkeepGoods.map((g) => `${fmtNum(g.qty, 1)} ${GOODS_UI[g.good].name.toLowerCase()}`).join(" + ");
          const tip = `${s.blurb} Casco ${s.hull}, combate ${s.combat.toFixed(1).replace(".", ",")}, leva ${fmtNum(s.transport)} homens e ${fmtNum(s.stock)} de [[estoque-frota|estoque]]. Custa ${fmtNum(s.riqueza)} de Riqueza, ${fmtNum(s.mao)} de mão de obra, ${s.goods.map((g) => `${fmtNum(g.qty)} ${GOODS_UI[g.good].name.toLowerCase()}`).join(", ")} e ${s.days} dias. Manutenção por mês: ${upkeep} e ${fmtNum(s.upkeepRiqueza, 1)} de Riqueza, paga sempre pelo dono × [[orcamento|orçamento]] da marinha. Requer ${s.ideas.map(ideaName).join(" + ")}${s.needsShipyard ? " e Estaleiro" : ""}.`;
          return (
            <Tip key={s.kind} text={tip}>
              <button
                type="button"
                className={styles.shipBuy}
                disabled={!!w}
                data-open={open === s.kind || undefined}
                style={{ animationDelay: `${i * 45}ms` }}
                onClick={() => {
                  if (open !== s.kind) {
                    setOpen(s.kind);
                    bus.emit("sfx", { name: "tick" });
                    return;
                  }
                  setOpen("");
                  build(s);
                }}
              >
                <ShipGlyph kind={s.kind} size={26} />
                <span>
                  <b>{open === s.kind ? `Construir ${s.label}` : s.label}</b>
                  <small>
                    {fmtNum(s.riqueza)} R · {fmtNum(s.mao)} homens · {s.days} d
                  </small>
                  <small>
                    {s.goods.map((g) => (
                      <span key={g.good} style={{ marginRight: 6 }}>
                        <GoodIcon good={g.good} size={12} /> {fmtNum(g.qty)}
                      </span>
                    ))}
                    · manut. {fmtNum(s.upkeepGoods[0]?.qty ?? 0, 1)}/mês
                  </small>
                  {w && <small className={styles.bad}>{w}</small>}
                </span>
              </button>
            </Tip>
          );
        })}
      </div>
    </div>
  );
}
