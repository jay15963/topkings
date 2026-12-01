"use client";

/**
 * M2a "A Coroa" HUD root (docs/M2-SPEC.md §9), owned by ui-audio. GameRoot mounts it once; everything
 * the crown needs on screen lives under src/ui/hud/crown/**: the "Nasce um povo" ceremony, the realm
 * line of the TopBar (Riqueza · Grão · Mão de obra · Autoridade · Lume), unit selection + order bar
 * (Mover | Acampar | OK), route preview with ETA, the army panel, the battle card (3 acts, Comprometer
 * reservas / Recuar / Tormenta / Tremor), the siege card, the war list and peace decisions, the heir
 * choice and the end-of-lineage screen.
 *
 * ARCHITECT STUB: renders nothing. Replace the body, keep the default export and props.
 * Talk to the game only through the bus (`order`, `armySelect`, `routePreview`, `mapTap`, `battleOpen`,
 * `siegeOpen`, `orderResult`, `warAlert`, `simSnapshot`) and `sim.query` (route, realm). Text pt-BR.
 */
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { TimeController } from "@/game/time/TimeController";

export interface CrownHudProps {
  bus: Bus;
  sim: SimClient;
  time: TimeController;
}

export default function CrownHud(props: CrownHudProps) {
  void props;
  return null;
}
