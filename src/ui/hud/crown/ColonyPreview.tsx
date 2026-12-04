"use client";

/**
 * Colonizar preview (GDD §6c): before founding, the land the new Aldeia would get where the colono
 * stands — the same "Terra ao redor" chips as the city card (from ArmyInfo.areaHere, computed in the
 * worker for the player's colonist hosts only), sea access and the known deposits within DEPOSIT_REACH_KM (100 km, GDD §6f).
 */
import type { Bus } from "@/game/core/bus";
import type { ArmyInfo } from "@/game/sim/types";
import { DEPOSIT_REACH_KM } from "@/game/sim/economy/types";
import AreaChips from "../economy/AreaChips";
import GoodIcon from "../economy/GoodIcon";
import { attachEcon } from "../economy/econStore";
import { GOODS_UI } from "../economy/meta";
import { getFoundOverlay } from "@/game/render/territory/store";
import styles from "../economy/Economy.module.css";

function kmBetween(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Known, not exhausted deposits within reach of (lon, lat), nearest first. */
function depositsAround(bus: Bus, lon: number, lat: number): { id: number; good: number; km: number }[] {
  const out: { id: number; good: number; km: number }[] = [];
  for (const d of attachEcon(bus).deposits) {
    if (d.exhausted || Math.abs(d.lat - lat) > 1.2) continue;
    const km = kmBetween(lon, lat, d.lon, d.lat);
    if (km <= DEPOSIT_REACH_KM) out.push({ id: d.id, good: d.good, km });
  }
  return out.sort((a, b) => a.km - b.km);
}

/** " X perde N células (e a jazida de Y)." from the territory preview of this colonist, if any. */
function lossText(armyId: number): string {
  const f = getFoundOverlay();
  if (!f || f.armyId !== armyId || !f.losers.length) return "";
  const n = f.losers.length;
  const lost = f.nodes.filter((x) => x.tone === "lost").length;
  return ` ${n === 1 ? "Uma cidade sua perde" : `${n} cidades suas perdem`} terra${lost ? ` e ${lost === 1 ? "uma jazida" : `${lost} jazidas`}` : ""} (veja a prévia no mapa).`;
}

export default function ColonyPreview({ bus, army: a, coastal }: { bus: Bus; army: ArmyInfo; coastal?: boolean }) {
  const deps = depositsAround(bus, a.lon, a.lat);
  return (
    <div className={styles.colonyPreview}>
      {a.foundHere && !a.foundHere.ok ? (
        <span className={styles.colonyRefuse}>✕ Não se pode fundar aqui: {a.foundHere.text}</span>
      ) : a.foundHere ? (
        <span className={styles.colonyOk}>◈ Pode fundar aqui.{lossText(a.id)}</span>
      ) : null}
      <span className={styles.colonyHead}>Terra ao redor da nova Aldeia</span>
      {a.areaHere ? <AreaChips values={a.areaHere} compact /> : <small className={styles.muted}>Calculando a terra daqui…</small>}
      <small className={styles.muted}>
        {coastal === undefined ? "" : coastal ? "Com mar: poderá ter Porto. " : "Sem mar. "}
        {deps.length
          ? `Jazidas conhecidas até ${DEPOSIT_REACH_KM} km (só valem em terra do seu reino):`
          : `Nenhuma jazida conhecida até ${DEPOSIT_REACH_KM} km.`}
      </small>
      {deps.length > 0 && (
        <ul className={styles.colonyDeps}>
          {deps.slice(0, 6).map((d) => (
            <li key={d.id}>
              <GoodIcon good={d.good} size={16} />
              {GOODS_UI[d.good].name} <i>{Math.round(d.km)} km</i>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
