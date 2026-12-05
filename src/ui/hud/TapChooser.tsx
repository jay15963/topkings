"use client";
/**
 * The tap chooser (user request 2026-12-04): when one tap lands on several clickable things at once
 * (hosts, fleets, a town), a small parchment list opens at the finger and the player picks which one
 * the tap meant. One thing under the tap (or an order flow armed) goes straight on as `mapTap`. In the
 * map mode Feiras the Feira region under the tap joins the list last (lowest priority).
 */
import { useEffect, useState } from "react";
import type { Bus } from "@/game/core/bus";
import { attachCrown } from "./crown/crownStore";
import { attachNavy } from "./navy/navyView";
import { attachEcon } from "./economy/econStore";
import { attachSimHud } from "./simHud";
import { CITY_TAP_MAX_KM, CITY_TAP_PX, feiraRegionAt, mapTapBusy, nearestSettlement } from "./mapClick";
import styles from "./TapChooser.module.css";

const widths = new WeakMap<Bus, { km: number; off: () => void }>();

function viewKm(bus: Bus): number {
  let w = widths.get(bus);
  if (!w) {
    const rec = { km: 4000, off: () => {} };
    rec.off = bus.on("camera", (c) => void (rec.km = c.widthKm));
    widths.set(bus, rec);
    w = rec;
  }
  return w.km;
}

/** Renderer tap → `mapTap`, or `mapChoose` when several things are under the finger. */
export function routeTap(bus: Bus, lon: number, lat: number, clientX: number, clientY: number, unitId: number, unitIds: number[]): void {
  const crown = attachCrown(bus);
  if (!crown.player || mapTapBusy(bus, crown)) {
    bus.emit("mapTap", { lon, lat, clientX, clientY, unitId });
    return;
  }
  const km = viewKm(bus);
  const kmPerPx = km / Math.max(1, window.innerWidth);
  const sid = km <= CITY_TAP_MAX_KM ? nearestSettlement(attachSimHud(bus).settlements, lon, lat, CITY_TAP_PX * kmPerPx) : 0;
  const ids = unitIds.length ? unitIds : unitId ? [unitId] : [];
  if (ids.length + (sid ? 1 : 0) >= 2) bus.emit("mapChoose", { lon, lat, clientX, clientY, unitIds: ids, settlementId: sid });
  else bus.emit("mapTap", { lon, lat, clientX, clientY, unitId });
}

interface Item {
  key: string;
  icon: string;
  label: string;
  sub: string;
  own: boolean;
  pick: () => void;
}

export default function TapChooser({ bus }: { bus: Bus }) {
  const [open, setOpen] = useState<{ x: number; y: number; items: Item[] } | null>(null);

  useEffect(() => {
    viewKm(bus);
    return bus.on("mapChoose", ({ lon, lat, clientX, clientY, unitIds, settlementId }) => {
      const crown = attachCrown(bus);
      const navy = attachNavy(bus);
      const hud = attachSimHud(bus);
      const econ = attachEcon(bus);
      const me = crown.player;
      const items: Item[] = [];
      const tapUnit = (id: number) => () => bus.emit("mapTap", { lon, lat, clientX, clientY, unitId: id });
      for (const id of unitIds) {
        if (id < 0) {
          const f = navy.fleet(-id);
          if (!f) continue;
          const own = f.polityId === me;
          items.push({ key: `f${f.id}`, icon: "⛵", label: f.name, sub: own ? "Sua frota" : `Frota · ${hud.polity(f.polityId)?.name ?? "estrangeira"}`, own, pick: tapUnit(id) });
        } else {
          const a = crown.army(id);
          if (!a) continue;
          const own = a.polityId === me;
          const kind = a.kind === "colonists" ? "Colonos" : a.kind === "scout" ? "Exploradores" : "Hoste";
          const icon = a.kind === "colonists" ? "⌂" : a.kind === "scout" ? "◎" : "⚔";
          items.push({ key: `a${a.id}`, icon, label: a.name, sub: own ? `${kind} · sua` : `${kind} · ${hud.polity(a.polityId)?.name ?? "estrangeira"}`, own, pick: tapUnit(id) });
        }
      }
      if (settlementId) {
        const b = hud.settlements;
        let pol = 0;
        let sLon = lon;
        let sLat = lat;
        if (b) {
          const n = Math.min(b.count, b.id.length);
          for (let i = 0; i < n; i++)
            if (b.id[i] === settlementId) {
              pol = b.polityId[i];
              sLon = b.lon[i];
              sLat = b.lat[i];
              break;
            }
        }
        const own = pol === me;
        const name = econ.cities.find((c) => c.settlementId === settlementId)?.name;
        items.push({
          key: `s${settlementId}`,
          icon: "♜",
          label: name ?? (own ? "Sua cidade" : "Cidade"),
          sub: own ? "Abrir a cidade" : `Cidade · ${hud.polity(pol)?.name ?? "estrangeira"}`,
          own,
          pick: () => bus.emit("mapTap", { lon: sLon, lat: sLat, clientX, clientY, unitId: 0 }),
        });
      }
      // Map mode Feiras: the Feira region under the tap is the last choice (towns and units come first).
      if (items.length >= 2 && hud.mapMode === "feiras") {
        const fe = feiraRegionAt(bus, lon, lat);
        const fv = fe >= 0 ? econ.snap?.feiras.find((f) => f.id === fe) ?? null : null;
        const nd = fe >= 0 ? econ.teia?.nodes.find((x) => x.id === fe) ?? null : null;
        const name = fv?.name ?? nd?.name;
        const pol = fv?.polityId ?? nd?.polityId ?? 0;
        if (fe >= 0 && name) {
          const own = pol === me;
          items.push({
            key: `m${fe}`,
            icon: "⚖",
            label: name,
            sub: own ? "Estoque da feira" : `Feira · ${hud.polity(pol)?.name ?? "estrangeira"}`,
            own,
            pick: () => econ.openWindow({ kind: "feira", id: fe, view: "estoque" }),
          });
        }
      }
      if (items.length <= 1) {
        if (items[0]) items[0].pick();
        else bus.emit("mapTap", { lon, lat, clientX, clientY, unitId: 0 });
        return;
      }
      bus.emit("sfx", { name: "tick" });
      setOpen({ x: clientX, y: clientY, items });
    });
  }, [bus]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(null);
    };
    const off = bus.on("camera", () => setOpen(null));
    window.addEventListener("keydown", onKey, true);
    return () => {
      off();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, bus]);

  if (!open) return null;
  const left = Math.min(open.x + 10, (typeof window !== "undefined" ? window.innerWidth : 1600) - 250);
  const top = Math.min(open.y - 10, (typeof window !== "undefined" ? window.innerHeight : 900) - 46 * open.items.length - 40);
  return (
    <div className={styles.backdrop} onPointerDown={(e) => e.target === e.currentTarget && setOpen(null)} onContextMenu={(e) => (e.preventDefault(), setOpen(null))}>
      <section className={styles.menu} style={{ left, top }} aria-label="O que você quer selecionar?">
        <span className={styles.kicker}>Neste ponto</span>
        {open.items.map((it) => (
          <button
            key={it.key}
            type="button"
            className={styles.item}
            data-own={it.own || undefined}
            onClick={() => {
              setOpen(null);
              it.pick();
            }}
          >
            <span className={styles.icon} aria-hidden>
              {it.icon}
            </span>
            <span className={styles.text}>
              <b>{it.label}</b>
              <small>{it.sub}</small>
            </span>
          </button>
        ))}
      </section>
    </div>
  );
}
