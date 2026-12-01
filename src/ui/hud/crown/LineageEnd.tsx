"use client";

/**
 * "Fim da linhagem" (docs/M2-SPEC.md §9.9, GDD §5 "Fim só quando a linhagem se extingue"): when the
 * dynasty dies out, one deep bell tolls, the clock stops and the Year-0 folio opens in its "extinct"
 * mode (Year0Screen reads the same CrownStore): the Crônica and the Legado so far, then "Continuar como
 * espectador" — the world goes on, watched.
 */
import { useEffect, useRef } from "react";
import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";
import { type CrownStore, useCrownData } from "./crownStore";

export interface LineageEndProps {
  bus: Bus;
  store: CrownStore;
  time: TimeController;
}

export default function LineageEnd({ bus, store, time }: LineageEndProps) {
  useCrownData(store);
  const done = useRef(false);
  const extinct = store.data.dynasty?.status === "extinct";
  useEffect(() => {
    if (!extinct || done.current) return;
    done.current = true;
    store.deselect();
    store.closeBattle();
    bus.emit("sfx", { name: "rulerDied" });
    if (!time.state.paused) time.pause("menu");
  }, [extinct, store, bus, time]);
  return null;
}
