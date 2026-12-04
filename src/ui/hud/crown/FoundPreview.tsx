"use client";

/**
 * GDD §6f founding preview for the player's selected colonist: asks the worker (view-only query
 * foundPreview) what a town founded exactly where the colonist stands would get, throttled while it
 * moves, and hands the result to the territory layer (gold circle, red no-founding discs, the split
 * of territories). The small parchment panel below the top bar says whether it can be founded here,
 * which own towns would lose land and whether any loses a resource node.
 */
import { useEffect, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { ArmyInfo } from "@/game/sim/types";
import { getCityArea, setCityArea, setFoundOverlay, type AreaNode, type FoundOverlay } from "@/game/render/territory/store";
import { attachCrown, useCrownData } from "./crownStore";
import { attachEcon } from "../economy/econStore";
import { GOODS_UI } from "../economy/meta";
import GoodIcon from "../economy/GoodIcon";
import styles from "./FoundPreview.module.css";

/** Re-ask when the colonist moved this far (km) or after this many ms standing still. */
const REQUERY_KM = 6;
const REQUERY_MS = 4000;
const MIN_GAP_MS = 350;

function kmBetween(lon1: number, lat1: number, lon2: number, lat2: number): number {
  let dl = lon2 - lon1;
  dl -= 360 * Math.round(dl / 360);
  const c = Math.cos(((lat1 + lat2) * Math.PI) / 360);
  return Math.hypot(dl * 111.32 * c, (lat2 - lat1) * 110.57);
}

/** The player's colonist carrier: a colonist column or a host with a colono unit. */
export function colonistPop(a: ArmyInfo | undefined, player: number): number {
  if (!a || !player || a.polityId !== player) return 0;
  const u = a.units?.find((x) => (x.kind as string) === "colono");
  if (u) return Math.max(1, Math.round(u.men));
  return (a.kind as string) === "colonists" ? Math.max(1, Math.round(a.men)) : 0;
}

interface Loser {
  id: number;
  name: string;
  cells: number;
  lost: { good: number; name: string }[];
  kept: number;
}
interface PanelState {
  armyId: number;
  ok: boolean;
  text: string;
  cells: number;
  losers: Loser[];
}

export default function FoundPreview({ bus }: { bus: Bus }) {
  const store = attachCrown(bus);
  useCrownData(store);
  const a = store.army(store.selected);
  const pop = colonistPop(a, store.player);
  const [panel, setPanel] = useState<PanelState | null>(null);
  const last = useRef({ id: 0, lon: 0, lat: 0, at: 0, busy: false });

  const lon = a?.lon ?? 0;
  const lat = a?.lat ?? 0;
  const id = pop ? (a?.id ?? 0) : 0;
  const polity = store.player;
  // a slow tick so a stop right after a throttled move still gets its own preview
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) return;
    const t = window.setInterval(() => setTick((x) => x + 1), 700);
    return () => window.clearInterval(t);
  }, [id]);

  useEffect(() => {
    if (!id) {
      last.current.id = 0;
      setFoundOverlay(null);
      return;
    }
    const L = last.current;
    const now = performance.now();
    const moved = L.id !== id || kmBetween(L.lon, L.lat, lon, lat) > REQUERY_KM;
    if (L.busy || (!moved && now - L.at < REQUERY_MS) || now - L.at < MIN_GAP_MS) return;
    L.busy = true;
    L.id = id;
    L.lon = lon;
    L.lat = lat;
    L.at = now;
    void store
      .query({ kind: "foundPreview", polityId: polity, lon, lat, pop })
      .then((r) => {
        L.busy = false;
        if (last.current.id !== id) return;
        const pv = r && r.kind === "foundPreview" ? r.preview : null;
        if (!pv) return;
        const deps = attachEcon(bus).deposits;
        const nodes: AreaNode[] = [];
        const losers: Loser[] = [];
        for (const l of pv.losers) {
          const lost: Loser["lost"] = [];
          let kept = 0;
          for (const n of l.nodes) {
            if (n.withinSafeKm) {
              kept++;
              continue;
            }
            lost.push({ good: n.good, name: GOODS_UI[n.good]?.name ?? "jazida" });
            const d = deps.find((x) => x.id === n.index);
            if (d && nodes.length < 16) nodes.push({ lon: d.lon, lat: d.lat, good: n.good, tone: "lost" });
          }
          losers.push({ id: l.id, name: l.name, cells: l.cells, lost, kept });
        }
        const ov: FoundOverlay = { armyId: id, lon, lat, ok: pv.ok, text: pv.text, cells: pv.cells, losers: pv.losers.map((l) => l.id), nodes, safeKm: pv.safeKm };
        setFoundOverlay(ov);
        setPanel({ armyId: id, ok: pv.ok, text: pv.text, cells: pv.cells.length, losers });
      })
      .catch(() => {
        L.busy = false;
      });
  }, [id, lon, lat, pop, polity, store, bus, tick]);

  useEffect(() => () => setFoundOverlay(null), []);
  // selecting a colonist closes a city's "Ver área" (the map shows the founding preview instead)
  useEffect(() => {
    if (id && getCityArea()) setCityArea(null);
  }, [id]);

  if (!panel || panel.armyId !== id || getCityArea()) return null;
  const lostAny = panel.losers.some((l) => l.lost.length > 0);
  return (
    <div className={styles.panel} data-ok={panel.ok} role="status" aria-live="polite">
      <span className={styles.kicker}>Prévia da fundação</span>
      {panel.ok ? (
        <p className={styles.ok}>
          <span className={styles.seal} aria-hidden>◈</span>
          Pode fundar aqui: a nova aldeia nasce com {panel.cells} {panel.cells === 1 ? "célula" : "células"} de terra e uma área de segurança de 100 km.
        </p>
      ) : (
        <p className={styles.no}>
          <span className={styles.seal} aria-hidden>✕</span>
          {panel.text || "Não se pode fundar aqui."}
        </p>
      )}
      {panel.ok && panel.losers.length > 0 && (
        <ul className={styles.losers}>
          {panel.losers.map((l) => (
            <li key={l.id} data-lost={l.lost.length > 0}>
              <b>{l.name}</b> perde {l.cells} {l.cells === 1 ? "célula" : "células"}
              {l.lost.map((n, i) => (
                <span key={i} className={styles.lostNode} title={`A jazida de ${n.name} passaria para a nova aldeia`}>
                  <GoodIcon good={n.good} size={14} /> perde {n.name}
                </span>
              ))}
              {l.kept > 0 && <small> ({l.kept} {l.kept === 1 ? "jazida fica" : "jazidas ficam"}: área de segurança)</small>}
            </li>
          ))}
        </ul>
      )}
      <small className={styles.legend}>
        <i className={styles.swGold} /> 100 km da nova cidade
        <i className={styles.swRed} /> sem fundação (100 km de outra cidade)
        {lostAny && (
          <>
            <i className={styles.swLost} /> jazida perdida
          </>
        )}
      </small>
    </div>
  );
}
