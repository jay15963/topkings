"use client";

/**
 * M5 painel de unidades (GDD §6c), top-right: every own army / colonist / scout in a vertically
 * scrolling list. Drag an entry onto "Novo grupo" (or onto a group) to gather it into a group with an
 * icon and a colour (both clickable to change); drag it back to the loose list to take it out. Groups
 * persist in the UI save (localStorage). Each entry has its attrition bar (worst of supply and
 * army budget: red loses men, yellow holds, green heals the wounded). Click selects and flies there.
 */
import { useCallback, useEffect, useMemo, useState, type DragEvent, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import type { ArmyInfo } from "@/game/sim/types";
import { haptic } from "../hudStore";
import { attachSimHud } from "../simHud";
import { attachCrown, useCrownData, useCrownView } from "../crown/crownStore";
import { Term, Tip } from "../codex/Tip";
import styles from "./Shell.module.css";
import { attachNavy, useNavy, type FleetView } from "../navy/navyView";
import { ShipGlyph, SupplyIcon, fleetAttrText } from "../navy/NavyHud";

const GROUPS_KEY = "topkings.unitGroups.v1";
const FOLD_KEY = "topkings.unitPanelFolded";
const COLOURS = ["#d4a94a", "#c2381f", "#2f7d5b", "#4f86e8", "#9b5bd6", "#e07a2e", "#e8e4da", "#43b7b0"];
const ICONS = ["shield", "sword", "bow", "horse", "tower", "star"] as const;
type IconId = (typeof ICONS)[number];

interface Group {
  id: number;
  name: string;
  icon: IconId;
  color: string;
  members: number[];
}

type AttrTier = "red" | "yellow" | "green";

function loadGroups(): Group[] {
  try {
    const raw = window.localStorage.getItem(GROUPS_KEY);
    const v = raw ? (JSON.parse(raw) as Group[]) : [];
    return Array.isArray(v) ? v.filter((g) => g && Array.isArray(g.members)) : [];
  } catch {
    return [];
  }
}
function saveGroups(g: Group[]): void {
  try {
    window.localStorage.setItem(GROUPS_KEY, JSON.stringify(g));
  } catch {
    /* storage blocked */
  }
}

const L = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

function GroupGlyph({ icon }: { icon: IconId }): ReactElement {
  const paths: Record<IconId, ReactElement> = {
    shield: <path d="M0 -7 L6 -5 L5.4 1 Q4 5.5 0 7.5 Q-4 5.5 -5.4 1 L-6 -5 Z" {...L} fill="currentColor" fillOpacity={0.25} />,
    sword: <path d="M-5.5 5.5 L5 -5 M5 -5 L5.5 -6.5 L4 -6 M-3 1 L-1 3 M-6.5 6.5 L-5 5" {...L} />,
    bow: <path d="M-3 -7 Q6 0 -3 7 M-3 -7 L-3 7 M-6 0 L5 0 L3 -1.6 M5 0 L3 1.6" {...L} />,
    horse: <path d="M-6 6 L-4 0 Q-4 -4 0 -5 L3 -7 L3.5 -4 L6 -2 L5 0 L2 -1 L2 6" {...L} />,
    tower: <path d="M-4 7 L-4 -3 L-5 -3 L-5 -7 L-2.5 -7 L-2.5 -5 L0 -5 L0 -7 L2.5 -7 L2.5 -5 L5 -5 L5 -3 L4 -3 L4 7 Z" {...L} />,
    star: <path d="M0 -7 L2 -2 L7 -2 L3 1.4 L4.5 6.5 L0 3.4 L-4.5 6.5 L-3 1.4 L-7 -2 L-2 -2 Z" {...L} fill="currentColor" fillOpacity={0.3} />,
  };
  return (
    <svg viewBox="-8 -8 16 16" width="14" height="14" aria-hidden>
      {paths[icon]}
    </svg>
  );
}

function KindGlyph({ a }: { a: ArmyInfo }): ReactElement {
  const loose = a as unknown as { units?: { domain?: string }[] };
  const naval = loose.units?.length && loose.units.every((u) => u.domain === "sea");
  return (
    <svg viewBox="-10 -10 20 20" width="20" height="20" aria-hidden>
      {naval ? (
        <path d="M-8 3 L8 3 L5 7 L-5 7 Z M0 3 L0 -8 L6 1 L0 1" {...L} />
      ) : a.kind === "colonists" ? (
        <path d="M-8 4 L-8 -2 L4 -2 L4 4 Z M4 0 L8 0 L8 4 M-5 7 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0 M5 7 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0" {...L} />
      ) : a.kind === "scout" ? (
        <path d="M-8 0 Q0 -7 8 0 Q0 7 -8 0 Z M0 0 m-2.4 0 a2.4 2.4 0 1 0 4.8 0 a2.4 2.4 0 1 0 -4.8 0" {...L} />
      ) : (
        <path d="M0 -8 L6.5 -5.5 L6 1 Q4.5 6 0 8 Q-4.5 6 -6 1 L-6.5 -5.5 Z M-3 -1 L3 -1 M0 -4 L0 3" {...L} />
      )}
    </svg>
  );
}

/** Attrition of an army: sim-units sends `attrition.tier`; before that, a guess from food. */
function attritionOf(a: ArmyInfo): { tier: AttrTier; reasons: string[] } {
  const loose = a as unknown as { attrition?: { tier?: AttrTier; reasons?: unknown[] } };
  const t = loose.attrition?.tier;
  if (t === "red" || t === "yellow" || t === "green") {
    return { tier: t, reasons: (loose.attrition?.reasons ?? []).map((r) => (typeof r === "string" ? r : String((r as { text?: string; kind?: string })?.text ?? (r as { kind?: string })?.kind ?? ""))) };
  }
  if (a.kind === "colonists") return { tier: "green", reasons: [] };
  return { tier: a.foodDays <= 0 ? "red" : a.foodDays < 10 ? "yellow" : "green", reasons: a.foodDays <= 0 ? ["sem comida"] : [] };
}

const REASON_TEXT: Record<string, string> = {
  overLimit: "a cidade não sustenta tantas unidades",
  farFromCities: "longe de cidades",
  closedTerritory: "território fechado",
  closedBorder: "território fechado",
  budget: "orçamento cortado",
  budgetCut: "orçamento cortado",
};

const TIER_TEXT: Record<AttrTier, string> = {
  green: "Suprida: os feridos se recuperam.",
  yellow: "Estável: sem perdas, sem cura.",
  red: "Em desgaste: perde homens aos poucos.",
};

export default function UnitPanel({ bus }: { bus: Bus }) {
  const crown = useMemo(() => attachCrown(bus), [bus]);
  const navy = useMemo(() => attachNavy(bus), [bus]);
  useCrownData(crown);
  useCrownView(crown);
  useNavy(navy);
  const [groups, setGroups] = useState<Group[]>(() => loadGroups());
  const [folded, setFolded] = useState(() => {
    try {
      return window.localStorage.getItem(FOLD_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [drag, setDrag] = useState(0);
  const [over, setOver] = useState<number | "new" | "loose" | null>(null);
  const [paletteFor, setPaletteFor] = useState(0);

  const update = useCallback((fn: (g: Group[]) => Group[]) => {
    setGroups((prev) => {
      const next = fn(prev).filter((g) => g.members.length > 0);
      saveGroups(next);
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(FOLD_KEY, folded ? "1" : "0");
    } catch {
      /* storage blocked */
    }
  }, [folded]);

  const own = crown.own();
  if (!crown.player || attachSimHud(bus).onboarding) return null;
  const byId = new Map(own.map((a) => [a.id, a]));
  // M5 Passada B: fleets share the panel and the groups; their group member ids are negative (−fleetId).
  const fleets = navy.mine();
  const fleetById = new Map(fleets.map((f) => [-f.id, f]));
  const has = (m: number) => (m > 0 ? byId.has(m) : fleetById.has(m));
  const grouped = new Set<number>();
  for (const g of groups) for (const m of g.members) if (has(m)) grouped.add(m);
  const loose = own.filter((a) => !grouped.has(a.id));
  const looseFleets = fleets.filter((f) => !grouped.has(-f.id));

  const moveTo = (armyId: number, target: number | "new" | "loose") => {
    if (!armyId) return;
    bus.emit("sfx", { name: target === "loose" ? "rustle" : "seal" });
    haptic(10);
    update((prev) => {
      let next = prev.map((g) => ({ ...g, members: g.members.filter((m) => m !== armyId && has(m)) }));
      if (target === "new") {
        const id = Math.max(0, ...prev.map((g) => g.id)) + 1;
        next = [...next, { id, name: `Grupo ${id}`, icon: ICONS[(id - 1) % ICONS.length], color: COLOURS[(id - 1) % COLOURS.length], members: [armyId] }];
      } else if (target !== "loose") {
        next = next.map((g) => (g.id === target ? { ...g, members: [...g.members, armyId] } : g));
      }
      return next;
    });
  };

  const dropProps = (target: number | "new" | "loose") => ({
    onDragOver: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      if (over !== target) setOver(target);
    },
    onDragLeave: () => setOver((o) => (o === target ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const id = Number(e.dataTransfer.getData("text/x-army")) || drag;
      setOver(null);
      setDrag(0);
      moveTo(id, target);
    },
  });

  const fleetEntry = (f: FleetView, i: number) => {
    const key = -f.id;
    const hull = f.hull / Math.max(1, f.hullMax);
    return (
      <div
        key={`f${f.id}`}
        className={styles.unit}
        data-sel={navy.selected === f.id || undefined}
        data-drag={drag === key || undefined}
        draggable
        style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/x-army", String(key));
          e.dataTransfer.effectAllowed = "move";
          setDrag(key);
          bus.emit("sfx", { name: "armySelect" });
        }}
        onDragEnd={() => {
          setDrag(0);
          setOver(null);
        }}
        onClick={() => {
          haptic(8);
          if (crown.selected) crown.deselect();
          navy.select(f.id);
          bus.emit("flyTo", { lon: f.lon, lat: f.lat, widthKm: 1400 });
        }}
      >
        <span className={styles.unitIcon}>
          <ShipGlyph kind={f.ships[0]?.kind ?? ""} />
        </span>
        <span className={styles.unitName}>{f.name}</span>
        <span className={styles.unitMen}>
          <SupplyIcon tier={f.supplyTier} /> {f.ships.length} {f.ships.length === 1 ? "navio" : "navios"}
        </span>
        <Tip block className={styles.attrWrap} title={`Casco ${Math.round(hull * 100)}%`} text={fleetAttrText(f)}>
          <span className={styles.attr} data-tier={f.attrition.tier} aria-label={`Casco ${Math.round(hull * 100)}%`}>
            <span className={styles.attrFill} style={{ width: `${Math.max(0.06, Math.min(1, hull)) * 100}%` }} />
          </span>
        </Tip>
      </div>
    );
  };

  const entry = (a: ArmyInfo, i: number) => {
    const at = attritionOf(a);
    const fill = a.menMax > 0 ? Math.max(0.06, Math.min(1, a.men / a.menMax)) : 1;
    const reasons = at.reasons.map((r) => REASON_TEXT[r] ?? r).filter(Boolean);
    return (
      <div
        key={a.id}
        className={styles.unit}
        data-sel={crown.selected === a.id || undefined}
        data-drag={drag === a.id || undefined}
        data-battle={a.battleId ? true : undefined}
        draggable
        style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/x-army", String(a.id));
          e.dataTransfer.effectAllowed = "move";
          setDrag(a.id);
          bus.emit("sfx", { name: "armySelect" });
        }}
        onDragEnd={() => {
          setDrag(0);
          setOver(null);
        }}
        onClick={() => {
          haptic(8);
          if (navy.selected) navy.select(0);
          crown.select(a.id);
          bus.emit("flyTo", { lon: a.lon, lat: a.lat, widthKm: 1400 });
        }}
      >
        <span className={styles.unitIcon}>
          <KindGlyph a={a} />
        </span>
        <span className={styles.unitName}>{a.name}</span>
        <span className={styles.unitMen}>{a.kind === "army" ? armyLine(a) : a.kind === "colonists" ? "colono" : "explorador"}</span>
        <Tip
          block
          className={styles.attrWrap}
          title={`${a.men.toLocaleString("pt-BR")} homens`}
          text={`[[desgaste|Desgaste]]: ${TIER_TEXT[at.tier]}${reasons.length ? ` (${reasons.join("; ")})` : ""} A cor é a pior entre o [[suprimento]] e o [[orcamento|orçamento]] do exército.`}
        >
          <span className={styles.attr} data-tier={at.tier} aria-label={TIER_TEXT[at.tier]}>
            <span className={styles.attrFill} style={{ width: `${fill * 100}%` }} />
          </span>
        </Tip>
      </div>
    );
  };

  let n = 0;
  return (
    <aside className={styles.units} data-folded={folded || undefined} aria-label="Painel de unidades">
      <div className={styles.unitsHead}>
        <svg viewBox="-10 -10 20 20" width="18" height="18" aria-hidden>
          <path d="M0 -8 L6.5 -5.5 L6 1 Q4.5 6 0 8 Q-4.5 6 -6 1 L-6.5 -5.5 Z" fill="rgba(246,217,138,0.25)" stroke="#f6d98a" strokeWidth={1.4} />
        </svg>
        <span>
          <Term id="painel-unidades">Unidades</Term> · {own.length}
          {fleets.length > 0 && <> · <Term id="frota">{fleets.length} {fleets.length === 1 ? "frota" : "frotas"}</Term></>}
        </span>
        <button
          type="button"
          className={styles.headBtn}
          aria-label={folded ? "Abrir o painel de unidades" : "Recolher o painel de unidades"}
          onClick={() => {
            bus.emit("sfx", { name: folded ? "open" : "close" });
            setFolded(!folded);
          }}
        >
          {folded ? "▾" : "▴"}
        </button>
      </div>
      <div className={styles.unitScroll}>
        {groups.map((g) => {
          const members = g.members.map((m) => byId.get(m)).filter((a): a is ArmyInfo => !!a);
          const gFleets = g.members.map((m) => fleetById.get(m)).filter((f): f is FleetView => !!f);
          if (!members.length && !gFleets.length) return null;
          return (
            <section key={g.id} className={styles.group} style={{ ["--gc" as string]: g.color }} data-drop={over === g.id || undefined} {...dropProps(g.id)}>
              <div className={styles.groupHead}>
                <button
                  type="button"
                  className={styles.groupIcon}
                  aria-label="Trocar o ícone do grupo (botão direito: cor)"
                  title="Clique: ícone · botão direito: cor"
                  onClick={() => {
                    bus.emit("sfx", { name: "tick" });
                    update((prev) => prev.map((x) => (x.id === g.id ? { ...x, icon: ICONS[(ICONS.indexOf(x.icon) + 1) % ICONS.length] } : x)));
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setPaletteFor(paletteFor === g.id ? 0 : g.id);
                  }}
                >
                  <GroupGlyph icon={g.icon} />
                </button>
                <input
                  className={styles.groupName}
                  value={g.name}
                  maxLength={24}
                  aria-label="Nome do grupo"
                  onChange={(e) => {
                    const v = e.target.value;
                    update((prev) => prev.map((x) => (x.id === g.id ? { ...x, name: v } : x)));
                  }}
                />
                <button
                  type="button"
                  className={styles.headBtn}
                  aria-label="Selecionar e ir até o grupo"
                  title="Ir até o grupo"
                  onClick={() => {
                    const a = members[0];
                    if (a) {
                      crown.select(a.id);
                      bus.emit("flyTo", { lon: a.lon, lat: a.lat, widthKm: 1800 });
                    } else if (gFleets[0]) {
                      navy.select(gFleets[0].id);
                      bus.emit("flyTo", { lon: gFleets[0].lon, lat: gFleets[0].lat, widthKm: 1800 });
                    }
                  }}
                >
                  ◎
                </button>
              </div>
              {paletteFor === g.id && (
                <div className={styles.palette}>
                  {COLOURS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={styles.swatch}
                      style={{ background: c }}
                      aria-label={`Cor ${c}`}
                      onClick={() => {
                        bus.emit("sfx", { name: "tick" });
                        update((prev) => prev.map((x) => (x.id === g.id ? { ...x, color: c } : x)));
                        setPaletteFor(0);
                      }}
                    />
                  ))}
                </div>
              )}
              {members.map((a) => entry(a, n++))}
              {gFleets.map((f) => fleetEntry(f, n++))}
            </section>
          );
        })}
        <div className={styles.loose} data-drop={over === "loose" || undefined} {...dropProps("loose")}>
          {loose.map((a) => entry(a, n++))}
          {looseFleets.map((f) => fleetEntry(f, n++))}
          {own.length === 0 && fleets.length === 0 && <div className={styles.unitsEmpty}>Nenhuma unidade. Construa unidades numa cidade.</div>}
        </div>
        {own.length + fleets.length > 0 && (
          <section className={styles.group} data-drop={over === "new" || undefined} {...dropProps("new")}>
            <div className={styles.unitsEmpty}>{drag ? "Solte aqui para criar um grupo" : "Arraste uma unidade para cá: novo grupo"}</div>
          </section>
        )}
      </div>
    </aside>
  );
}

/** "3 un · 1.200": unit count (when sim-units sends units[]) and men. */
function armyLine(a: ArmyInfo): string {
  const units = (a as unknown as { units?: unknown[] }).units;
  return units?.length ? `${units.length} un · ${fmtMen(a.men)}` : fmtMen(a.men);
}

function fmtMen(n: number): string {
  return n >= 10000 ? `${Math.round(n / 1000)} mil` : n.toLocaleString("pt-BR");
}
