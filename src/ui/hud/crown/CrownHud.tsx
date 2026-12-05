"use client";

/**
 * M2a "A Coroa" HUD root (docs/M2-SPEC.md §9), owned by ui-audio. GameRoot mounts it once; everything
 * the crown needs on screen lives under src/ui/hud/crown/**: the "Nasce um povo" ceremony, unit
 * selection + the army strip and order bar (Mover | Acampar | OK), the route preview with its ETA
 * chip, the battle card (3 acts, Comprometer reservas / Recuar), decisions (peace offers, "Seguir o
 * herdeiro?") and "Fim da linhagem". The realm line lives in the TopBar and the realm card in the
 * CivCard (both read the same CrownStore).
 *
 * Tap flow (§9.3, GDD §7 "tocar exército → tocar destino → prévia → tocar de novo para confirmar"):
 * a tap on an own unit selects it; with a unit selected a tap on land draws the route preview; a
 * second tap within 44 CSS px of the preview's destination (or OK / Enter) sends `move`; a tap on open
 * sea, ✕ or Esc deselects. Keys: E next own unit, Enter confirm, Esc cancel.
 *
 * `?warfake=1` swaps the snapshot feed for crown/fake.ts (orders and routes answered locally).
 */
import { useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { TimeController } from "@/game/time/TimeController";
import { ARMY_FLAG, SIM_CELLS, SIM_H, SIM_W, marchKmPerDay, simCellOf, type ArmyInfo } from "@/game/sim/types";
import { exposeDebugHandle, haptic, shortcutsBlocked } from "../hudStore";
import { attachSimHud } from "../simHud";
import { attachCrown, useCrownView } from "./crownStore";
import { attachNavy } from "../navy/navyView";
import { LandUnit, coarsePointer, type Unit } from "../unit";
import { FakeCrown, fakeRequested, gcKm } from "./fake";
import { cameraOf, clampInto, frameAt, freeRectForPreview, screenOfApprox } from "./frame";
import Ceremony from "./Ceremony";
import ArmyBar from "./ArmyBar";
import BattleCard from "./BattleCard";
import Decisions from "./Decisions";
import LineageEnd from "./LineageEnd";
import CrownMoments from "./CrownMoments";
import PeaceAnswer from "./PeaceAnswer";
import AudioReadout, { audioReadoutRequested } from "./AudioReadout";
import DepthHud from "./m3/DepthHud";
import EconHud from "../economy/EconHud";
import { ColonistBar, SiegeCard, WarsButton, WarsPanel } from "./WarSheets";
import { DivineCeremony, HuntBar, LumeCards, LumePanel, MandateCard, useLumeDemo } from "./LumeSheets";
import { ShellRightColumn } from "../shell/DiploPanel";
import RankingWindow from "../shell/RankingWindow";
import DecisionModal from "../shell/DecisionModal";

export interface CrownHudProps {
  bus: Bus;
  sim: SimClient;
  time: TimeController;
}

/** GDD §9.3: a confirming tap must land within this many CSS px of the preview's destination. */
const CONFIRM_RADIUS_PX = 44;
/** Fake feed only (no renderer picks yet): a tap this close (CSS px) to a unit selects it. */
const GEO_PICK_PX = 26;

/**
 * Explored mask of the player's lineage (copied from snapshots: the buffer returns to the pool).
 * A destination under the cloud sea is clamped to the last explored point on the way there.
 */
class ExploredMask {
  private mask: Uint8Array | null = null;
  feed(fog: Uint8Array): void {
    if (fog.length !== SIM_CELLS) return;
    if (!this.mask) this.mask = new Uint8Array(SIM_CELLS);
    this.mask.set(fog);
  }
  explored(lon: number, lat: number): boolean {
    return !this.mask || this.mask[simCellOf(lon, lat)] >= 128;
  }
  /** [lon, lat, clamped]: the farthest explored point along the straight way from a to b. */
  clamp(aLon: number, aLat: number, bLon: number, bLat: number): [number, number, boolean] {
    if (!this.mask || this.explored(bLon, bLat)) return [bLon, bLat, false];
    let dLon = bLon - aLon;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    const steps = Math.max(8, Math.ceil(Math.max(Math.abs(dLon) * (SIM_W / 360), Math.abs(bLat - aLat) * (SIM_H / 180)) * 2));
    let lastLon = aLon;
    let lastLat = aLat;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const lon = aLon + dLon * t;
      const lat = aLat + (bLat - aLat) * t;
      if (!this.explored(lon, lat)) break;
      lastLon = lon;
      lastLat = lat;
    }
    return [lastLon, lastLat, true];
  }
}

export default function CrownHud({ bus, sim, time }: CrownHudProps) {
  const store = useMemo(() => attachCrown(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  const camera = useMemo(() => cameraOf(bus), [bus]);
  // Client-only component (the game loads with ssr: false): the URL is readable at first render.
  const [audioDebug] = useState(audioReadoutRequested);
  useCrownView(store);
  useLumeDemo(bus, store);

  // Dev handle: window.__topkings.crown (stripped in production).
  useEffect(() => exposeDebugHandle({ crown: store }), [store]);

  // Wire the store to the sim (orders, route queries) and, in dev, to the fake feed.
  useEffect(() => {
    store.attachSim(sim);
    if (!fakeRequested()) return;
    const fake = new FakeCrown(bus, store, hud);
    store.setFake(fake);
    return () => {
      fake.dispose();
      store.setFake(null);
    };
  }, [bus, sim, store, hud]);

  // Map taps: selection, route preview, confirmation (§9.3).
  useEffect(() => {
    let reclick = 0;
    const mask = new ExploredMask();
    let widthKm = 40000;
    const offs = [
      bus.on("camera", (c) => {
        widthKm = c.widthKm;
      }),
      bus.on("simSnapshot", (s) => {
        if (s.fog && store.player) mask.feed(s.fog);
      }),
      bus.on("mapTap", ({ lon, lat, unitId }) => {
        // A drag from the unit sends two taps in a row (unit, then destination): the second one
        // cancels the "tap the selected unit again" deselect armed by the first.
        window.clearTimeout(reclick);
        if (!store.player || hud.onboarding || hud.ended) return;
        const kmPerPx = widthKm / Math.max(1, window.innerWidth);
        // a negative id is a fleet (NavyHud owns it), never a host
        let id = unitId && unitId > 0 ? unitId : 0;
        // Fake feed: the renderer has no picks for fake units; pick by distance on screen.
        if (!id && store.fake) {
          let best: ArmyInfo | null = null;
          let bestPx = GEO_PICK_PX;
          for (const a of store.data.armies) {
            if (!store.visible(a)) continue;
            const px = gcKm(lon, lat, a.lon, a.lat) / kmPerPx;
            if (px < bestPx) {
              best = a;
              bestPx = px;
            }
          }
          id = best?.id ?? 0;
        }
        // "Enviar colonos": a tap plants the stake (OK sends the cart; a second tap on it too).
        if (store.colonistFrom) {
          const t = store.colonistTarget;
          if (t && gcKm(lon, lat, t.lon, t.lat) / kmPerPx <= CONFIRM_RADIUS_PX) {
            void sendColonists();
            return;
          }
          void sim.query({ kind: "at", lon, lat }).then((r) => {
            if (r.kind === "at" && r.hit.terrain <= 1) {
              store.say("Colonos não fundam aldeias no mar.", "vermilion");
              bus.emit("sfx", { name: "orderRejected" });
              return;
            }
            store.setColonists(store.colonistFrom, { lon, lat });
            bus.emit("sfx", { name: "routeDraw" });
          });
          return;
        }
        // Posture Seguir: the tapped host is the one to follow.
        if (store.followPick && store.selected) {
          const target = id ? store.army(id) : undefined;
          store.setFollowPick(false);
          if (!target || target.id === store.selected) {
            store.say("Seguir: toque numa hoste.", "vermilion");
            bus.emit("sfx", { name: "orderRejected" });
            return;
          }
          void store.submit({ kind: "setPosture", polityId: store.player, armyId: store.selected, posture: "seguir", targetArmyId: target.id }).then((r) => {
            if (r.ok) store.say(`Seguindo ${target.name}`, "gold", 2600);
          });
          return;
        }
        if (id) {
          const a = store.army(id);
          if (!a) return;
          // A host in a battle or a siege: the tap opens that card (cards never open by themselves).
          if (a.battleId && !(store.selected && a.polityId !== store.player)) store.openBattle(a.battleId);
          else if (a.siegeId && !(store.selected && a.polityId !== store.player)) store.setSiegeOpen(a.siegeId);
          if (a.polityId === store.player) {
            if (id === store.selected) {
              // Tapping the selected unit again cancels its destination (preview or march); with
              // nothing to cancel, a touch screen lets it go (no right click there). Deferred one
              // tick: see above.
              reclick = window.setTimeout(() => {
                if (store.selected !== id) return;
                void cancelDestination(new LandUnit(a));
              }, 0);
              return;
            }
            store.select(id);
            haptic(8);
          } else if (store.selected) {
            // An enemy host with one of ours selected: march onto it (Seguir comes with M2a-3 postures).
            void preview(a.lon, a.lat);
          } else {
            bus.emit("civSelect", { polityId: a.polityId });
          }
          return;
        }
        if (store.camp) {
          const t = store.campTarget;
          if (t && gcKm(lon, lat, t.lon, t.lat) / kmPerPx <= CONFIRM_RADIUS_PX) {
            void confirmCamp();
            return;
          }
          const p = hud.polity(store.player);
          const [cLon, cLat, clamped] = hud.reveal || !p ? [lon, lat, false] : mask.clamp(p.capitalLon, p.capitalLat, lon, lat);
          void sim.query({ kind: "at", lon: cLon, lat: cLat }).then((r) => {
            if (r.kind === "at" && r.hit.terrain <= 1) {
              store.say("O bando não atravessa o mar.", "vermilion");
              bus.emit("sfx", { name: "orderRejected" });
              return;
            }
            store.setCampTarget(
              { lon: cLon, lat: cLat },
              p ? { lon: p.capitalLon, lat: p.capitalLat, kmPerDay: marchKmPerDay(hud.yearAS) * 0.8, day: store.data.day } : undefined,
            );
            if (clamped) store.say("Terra desconhecida", "ink", 2400);
          });
          return;
        }
        if (!store.selected) return;
        const pv = store.preview;
        if (pv && gcKm(lon, lat, pv.toLon, pv.toLat) / kmPerPx <= CONFIRM_RADIUS_PX) {
          void confirm();
          return;
        }
        void preview(lon, lat);
      }),
    ];

    const preview = async (lon: number, lat: number) => {
      const a = store.army(store.selected);
      if (!a) return;
      const [tLon, tLat, clamped] = hud.reveal ? [lon, lat, false] : mask.clamp(a.lon, a.lat, lon, lat);
      const p = await store.requestPreview(tLon, tLat, clamped);
      if (p) {
        if (clamped) store.say("Terra desconhecida", "ink", 2400);
        return;
      }
      if (store.previewPending || !store.selected) return;
      // No way there: open sea deselects (GDD §9.3); on land the ink note says why.
      const r = await sim.query({ kind: "at", lon, lat }).catch(() => null);
      if (r && r.kind === "at" && r.hit.terrain <= 1) store.deselect();
      else store.say("Sem caminho até lá.", "vermilion");
      bus.emit("sfx", { name: "orderRejected" });
    };

    const confirm = async () => {
      if (!store.preview) return;
      haptic([10, 30, 14]);
      await store.confirmPreview();
    };

    /** Shared by hosts and fleets (../unit.ts): drop the preview, else stop the march / voyage. */
    const cancelDestination = async (u: Unit): Promise<void> => {
      const pv = store.preview;
      if (pv && pv.unit.sameAs(u)) {
        store.clearPreview();
        store.setMoveMode(false);
        bus.emit("sfx", { name: "close" });
        haptic(6);
        store.say("Destino cancelado.", "ink", 1800);
        return;
      }
      if (u.moving) {
        haptic(6);
        const r = await store.submit(u.stopOrder(store.player), "close");
        if (r.ok) store.say(u.domain === "sea" ? "A frota para onde está." : "A hoste para onde está.", "ink", 2200);
        return;
      }
      if (coarsePointer()) {
        bus.emit("sfx", { name: "close" });
        haptic(6);
        if (u.domain === "land") store.deselect();
        else navy.select(0);
      }
    };
    store.setCancelDestination(cancelDestination);

    const sendColonists = async () => {
      const t = store.colonistTarget;
      const from = store.colonistFrom;
      if (!t || !from) return;
      haptic([10, 30, 14]);
      const r = await store.submit({ kind: "sendColonists", polityId: store.player, settlementId: from, toLon: t.lon, toLat: t.lat }, "colonists");
      if (r.ok) {
        store.setColonists(0);
        store.say("Os colonos partem com seus carros de boi.", "gold", 3200);
      }
    };

    const confirmCamp = async () => {
      const t = store.campTarget;
      if (!t || !store.camp) return;
      store.setCampTarget(null);
      haptic([10, 30, 14]);
      const r = await store.submit({ kind: "moveCamp", polityId: store.player, settlementId: store.camp, toLon: t.lon, toLat: t.lat });
      if (r.ok) store.say("O bando levanta acampamento.", "gold", 2600);
    };
    store.setConfirmCamp(confirmCamp);

    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e) || !store.player) return;
      if (e.key === "e" || e.key === "E") {
        const p = hud.polity(store.player);
        if (p && p.stage === "band" && !store.own().length && p.capitalId) {
          store.selectCamp(p.capitalId);
          bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: Math.min(widthKm, 1600) });
          e.preventDefault();
          return;
        }
        const a = store.selectNext();
        if (a) bus.emit("flyTo", { lon: a.lon, lat: a.lat, widthKm: Math.min(widthKm, 1600) });
        e.preventDefault();
      } else if (e.key === "Enter" && store.preview) {
        e.preventDefault();
        void confirm();
      } else if (e.key === "Enter" && store.campTarget) {
        e.preventDefault();
        void confirmCamp();
      } else if (e.key === "Escape") {
        if (store.colonistFrom) store.setColonists(0);
        else if (store.followPick) store.setFollowPick(false);
        else if (store.prodigyAim) store.setProdigyAim(null);
        else if (store.siegeOpen) store.setSiegeOpen(0);
        else if (store.lumeCards.length) store.popLumeCard();
        else if (store.battleOpen) store.closeBattle();
        else if (store.preview) store.clearPreview();
        else if (store.selected || store.camp) store.deselect();
      }
    };
    window.addEventListener("keydown", onKey);

    // Right click on the map (a click, not a right-drag pan): first cancels an armed pick (Mover,
    // Seguir, colonos, Prodígio, a fleet's target), then lets the selected unit / camp / fleet go.
    // The browser's context menu never opens over the map.
    const navy = attachNavy(bus);
    const isMap = (t: EventTarget | null): t is HTMLCanvasElement => t instanceof HTMLCanvasElement && t.clientWidth >= window.innerWidth * 0.8;
    let rDown: { x: number; y: number; t: number } | null = null;
    const onRightDown = (e: PointerEvent) => {
      rDown = e.button === 2 && isMap(e.target) ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
    };
    const onRightUp = (e: PointerEvent) => {
      const d = rDown;
      rDown = null;
      if (e.button !== 2 || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 600) return;
      if (!store.player || hud.onboarding || hud.ended) return;
      const had = rightCancel();
      if (had) {
        bus.emit("sfx", { name: "close" });
        haptic(6);
      }
    };
    const rightCancel = (): boolean => {
      if (store.colonistFrom) store.setColonists(0);
      else if (store.followPick) store.setFollowPick(false);
      else if (store.prodigyAim) store.setProdigyAim(null);
      else if (store.selected) {
        // Right click lets the unit go at once (its preview / Mover mode go with it).
        store.clearPreview();
        store.setMoveMode(false);
        store.deselect();
      } else if (store.campTarget) store.setCampTarget(null);
      else if (store.camp) store.deselect();
      else if (navy.selected) {
        // A fleet goes the same way (its pick and preview with it).
        store.clearPreview();
        navy.select(0); // plays its own "close"
        return false;
      } else if (store.preview || store.previewPending || store.moveMode) {
        store.clearPreview();
        store.setMoveMode(false);
      } else return false;
      return true;
    };
    const onContext = (e: MouseEvent) => {
      if (isMap(e.target)) e.preventDefault();
    };
    window.addEventListener("pointerdown", onRightDown, true);
    window.addEventListener("pointerup", onRightUp, true);
    window.addEventListener("contextmenu", onContext);
    return () => {
      offs.forEach((off) => off());
      window.clearTimeout(reclick);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onRightDown, true);
      window.removeEventListener("pointerup", onRightUp, true);
      window.removeEventListener("contextmenu", onContext);
    };
  }, [bus, sim, store, hud]);

  // A route preview whose end lands under the HUD (Astrolábio, ETA chip, thumb zone, notices) slides
  // the map just enough to bring the destination flag into the free area. Never while a finger or
  // the mouse is down (a drag from the unit is still choosing), and only once per preview.
  useEffect(() => {
    let down = 0;
    let framed: unknown = null;
    let pending = false;
    const frame = () => {
      const pv = store.preview;
      const cam = camera.cam;
      if (!pv || !cam || framed === pv) return;
      framed = pv;
      const at = screenOfApprox(cam, pv.toLon, pv.toLat);
      if (!at) return;
      const { pt, inside } = clampInto(at, freeRectForPreview());
      if (!inside) frameAt(bus, cam, pv.toLon, pv.toLat, pt);
    };
    const onView = () => {
      if (!store.preview) return;
      if (down > 0) pending = true;
      else frame();
    };
    const onDown = () => {
      down++;
    };
    const onUp = () => {
      down = Math.max(0, down - 1);
      if (down === 0 && pending) {
        pending = false;
        // Let the release land its preview first (the drag ends with a route query).
        window.setTimeout(frame, 60);
      }
    };
    const off = store.subscribeView(onView);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      off();
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
    };
  }, [bus, store, camera]);

  // Chronicle events of the M2 types that concern the player are voiced by simEvents.ts (GameRoot);
  // battle outcomes of the player are voiced by the battle card. Here: the end of a player battle
  // the card did not see (closed early) still gets its brass or its low choir.
  useEffect(() => {
    let seenEnded = new Set<number>();
    return bus.on("simSnapshot", () => {
      const next = new Set<number>();
      for (const b of store.data.battles) {
        if (b.state !== "ended") continue;
        next.add(b.id);
        if (seenEnded.has(b.id) || store.battleOpen === b.id) continue;
        const side = store.sideOf(b);
        if (side) bus.emit("sfx", { name: b.outcome === side ? "battleWon" : b.outcome === "draw" ? "battleRetreat" : "battleLost" });
      }
      seenEnded = next;
    });
  }, [bus, store]);

  // "Delegar o reino": hosts raised after the switch go to the generals too (once per host).
  useEffect(() => {
    const sent = new Set<number>();
    return bus.on("simSnapshot", () => {
      if (!store.realmDelegated || !store.player) return;
      for (const a of store.own()) {
        if (a.flags & ARMY_FLAG.delegated || sent.has(a.id)) continue;
        sent.add(a.id);
        void store.submit({ kind: "setDelegated", polityId: store.player, armyId: a.id, delegated: true }, null);
      }
    });
  }, [bus, store]);

  // Retreating hosts cannot take orders: drop their preview.
  const sel = store.army(store.selected);
  useEffect(() => {
    if (sel && sel.flags & ARMY_FLAG.retreating && store.preview) store.clearPreview();
  }, [sel, store]);

  return (
    <>
      <Ceremony bus={bus} store={store} sim={sim} time={time} />
      <ArmyBar bus={bus} store={store} time={time} />
      <BattleCard bus={bus} store={store} time={time} />
      <Decisions bus={bus} store={store} time={time} />
      <CrownMoments bus={bus} store={store} />
      <PeaceAnswer bus={bus} store={store} />
      <LineageEnd bus={bus} store={store} time={time} />
      <WarsButton bus={bus} store={store} />
      <WarsPanel bus={bus} store={store} />
      <SiegeCard bus={bus} store={store} />
      <ColonistBar bus={bus} store={store} />
      <LumePanel bus={bus} store={store} />
      <HuntBar bus={bus} store={store} />
      <MandateCard bus={bus} store={store} />
      <LumeCards bus={bus} store={store} />
      <DivineCeremony bus={bus} store={store} />
      <DepthHud bus={bus} store={store} time={time} />
      <EconHud bus={bus} store={store} sim={sim} />
      {/* M5 shell (Lume moved to the button row under the realm card, TopBar/ShellBar). */}
      {/* Top-right column: Unidades panel with the Diplomacia panel under it. */}
      <ShellRightColumn bus={bus} />
      <RankingWindow bus={bus} />
      <DecisionModal bus={bus} time={time} />
      {audioDebug && <AudioReadout />}
    </>
  );
}
