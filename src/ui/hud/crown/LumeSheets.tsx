"use client";

/**
 * M2b "A Coroa: o Lume" HUD (docs/M2-SPEC.md §13), owned by ui-audio. Illuminated-manuscript sheets:
 * - `LumeButton` + `LumePanel`: Profecia (cost, cooldown, the last visions), Rei-Nume (proclaim),
 *   Heróis (list, epithets, traits, deeds, "Acompanhar a hoste" = assignHero), Relicários (store Lume).
 * - `LumeCards`: one illuminated card per Lume moment of the player (vision, hunt/tame result, hero
 *   born/fallen, Relicário raised) — drop cap in gold leaf, ink reveal, gold dust, a sound each.
 * - `DivineCeremony`: the Rei-Nume proclamation (DynastyInfo.divine false → true), rays + choir.
 * - `MandateCard`: the Mandato crisis (DynastyInfo.mandateCrisis): Buscar o Mandato / Renunciar.
 * - `HuntBar`: a selected own host within reach of a Rascunho → Caçar / Domar.
 * - `ReliquaryChip`: on a cidade+ row of the realm card: Erguer Relicário / Guardar Lume.
 * - `OathScreen`: the Juramento do Silêncio (Year-0 sequence, before the Legado): three choices.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Bus } from "@/game/core/bus";
import type { SfxName } from "@/game/core/types";
import { type OathChoice, type SettlementId } from "@/game/sim/types";
import { HERO_TRAIT_LABEL, LUME_COST, RASCUNHO_REACH_KM, RELIQUARY_CAPACITY, type HeroInfo, type LumeSnapshot } from "@/game/sim/lume/types";
import type { LumeEvent } from "@/game/sim/lume";
import { exposeDebugHandle, haptic } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { useCrownData, useCrownView, type CrownStore } from "./crownStore";
import { gcKm } from "./fake";
import sheet from "./Sheet.module.css";
import styles from "./LumeSheets.module.css";

interface Props {
  bus: Bus;
  store: CrownStore;
}

const DIVINE = { lume: 50, autoridade: 40, legitimacy: 60 };
const MANDATE_LUME = 30;
const STORE_STEP = 10;

function sfx(bus: Bus, name: SfxName) {
  bus.emit("sfx", { name });
}

function yearsDays(days: number): string {
  if (days >= 365) return `${Math.ceil(days / 365)} ${Math.ceil(days / 365) === 1 ? "ano" : "anos"}`;
  return `${Math.max(1, Math.ceil(days))} dias`;
}

// ------------------------------------------------------------------------------- glyphs

function EyeGlyph({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="-14 -14 28 28" width={size} height={size} aria-hidden className={styles.eye}>
      <path d="M-12 0 C-6 -8 6 -8 12 0 C6 8 -6 8 -12 0 Z" fill="#fff6dc" stroke="#4d360f" strokeWidth={1.3} />
      <circle r={4.6} fill="#2c4fb0" stroke="#182f73" strokeWidth={1} />
      <circle r={2} fill="#0c1430" />
      <circle cx={-1.4} cy={-1.6} r={1} fill="#fff" />
      <path d="M0 -13 L0 -9 M-9 -10 L-7 -7 M9 -10 L7 -7" stroke="#d4a94a" strokeWidth={1.4} strokeLinecap="round" />
    </svg>
  );
}

function CrownGlyph({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="-14 -14 28 28" width={size} height={size} aria-hidden>
      <path d="M-11 7 L-12 -6 L-5 0 L0 -10 L5 0 L12 -6 L11 7 Z" fill="#f6d98a" stroke="#4d360f" strokeWidth={1.3} strokeLinejoin="round" />
      <circle cy={-10} r={1.8} fill="#c4342a" />
      <path d="M-10 4 L10 4" stroke="#a87522" strokeWidth={1.2} />
    </svg>
  );
}

function BladeGlyph({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="-12 -12 24 24" width={size} height={size} aria-hidden>
      <path d="M-8 8 L6 -6 L8 -8 L7 -4 L-6 9 Z" fill="#e8e2d2" stroke="#3b2a1a" strokeWidth={1} />
      <path d="M-9 4 L-4 9" stroke="#a87522" strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

function HaltGlyph({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="-12 -12 24 24" width={size} height={size} aria-hidden>
      <path d="M-8 4 C-8 -4 8 -4 8 4" fill="none" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
      <circle cx={0} cy={5} r={2.4} fill="#f6d98a" />
      <path d="M-4 -6 L-2 -9 M4 -6 L2 -9 M0 -6 L0 -10" stroke="#f6d98a" strokeWidth={1.3} strokeLinecap="round" />
    </svg>
  );
}

function ShrineGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="-12 -12 24 24" width={size} height={size} aria-hidden>
      <path d="M-8 9 L-8 -1 L0 -9 L8 -1 L8 9 Z" fill="#f6d98a" stroke="#4d360f" strokeWidth={1.2} strokeLinejoin="round" />
      <path d="M-3 9 L-3 2 C-3 -1 3 -1 3 2 L3 9" fill="#a87522" />
    </svg>
  );
}

/** Illuminated initial: gold leaf letter on lapis, vine border, drawn in. */
function DropCap({ letter, tone = "lapis" }: { letter: string; tone?: "lapis" | "vermilion" | "verdigris" }) {
  return (
    <span className={styles.cap} data-tone={tone} aria-hidden>
      <svg viewBox="0 0 60 60" className={styles.capVine}>
        <path d="M4 56 C4 30 10 8 30 4 C50 8 56 30 56 56" fill="none" stroke="#d4a94a" strokeWidth={1.6} />
        <circle cx={4} cy={56} r={2.2} fill="#c4342a" />
        <circle cx={56} cy={56} r={2.2} fill="#c4342a" />
        <path d="M30 4 C26 0 22 2 24 6 M30 4 C34 0 38 2 36 6" fill="none" stroke="#226448" strokeWidth={1.4} />
      </svg>
      <span className={styles.capLetter}>{letter.toUpperCase()}</span>
    </span>
  );
}

/** Gold dust rising off a page (pure CSS motes). */
function GoldDust({ n = 14 }: { n?: number }) {
  return (
    <span className={styles.dust} aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <i key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i * 0.23) % 2.4}s`, animationDuration: `${2.2 + ((i * 7) % 10) / 6}s` }} />
      ))}
    </span>
  );
}

// ------------------------------------------------------------------------------- Lume button + panel

export function LumeButton({ bus, store }: Props) {
  useCrownView(store);
  useCrownData(store);
  if (!store.player) return null;
  const lume = Math.floor(store.data.realm?.lume ?? 0);
  const heroes = store.lume?.heroes.filter((h) => h.alive && h.polityId === store.player).length ?? 0;
  return (
    <button
      type="button"
      className={styles.lumeBtn}
      aria-expanded={store.lumeOpen}
      aria-label={`Lume (${lume})`}
      onClick={() => {
        sfx(bus, store.lumeOpen ? "close" : "lumeGain");
        if (!store.lumeOpen) {
          bus.emit("civSelect", { polityId: 0 });
          store.setWarsOpen(false);
        }
        store.setLumeOpen(!store.lumeOpen);
      }}
    >
      <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden className={styles.lumeFlame}>
        <path d="M0 -10 C4 -4 7 -1 7 3 C7 7 4 10 0 10 C-4 10 -7 7 -7 3 C-7 -1 -4 -4 0 -10 Z" fill="#f6d98a" stroke="#a87522" strokeWidth={1} />
        <path d="M0 -2 C2 1 3 3 3 5 C3 7 1.6 8 0 8 C-1.6 8 -3 7 -3 5 C-3 3 -2 1 0 -2 Z" fill="#fff6dc" />
      </svg>
      <span className={styles.lumeNum}>{lume}</span>
      {heroes > 0 && (
        <span className={styles.heroDot} aria-label={`${heroes} heróis`}>
          {heroes}
        </span>
      )}
    </button>
  );
}

function HeroRow({ store, h }: Props & { h: HeroInfo }) {
  const army = h.armyId ? store.army(h.armyId) : undefined;
  const sel = store.army(store.selected);
  const canAssign = sel && sel.polityId === store.player && sel.id !== h.armyId && !(sel.kind === "colonists");
  return (
    <li className={styles.hero} data-semideus={h.semideus || undefined}>
      <span className={styles.standard} aria-hidden>
        <svg viewBox="-10 -14 20 28" width="22" height="30">
          <path d="M-6 -12 L6 -12 L6 6 L0 10 L-6 6 Z" fill={h.semideus ? "#f6d98a" : "#c4342a"} stroke="#4d360f" strokeWidth={1.2} />
          <path d="M0 -8 L2 -3 L0 2 L-2 -3 Z" fill={h.semideus ? "#a87522" : "#f6d98a"} />
        </svg>
      </span>
      <span className={styles.heroText}>
        <b>{h.name}</b>
        <i>{h.epithet}</i>
        <small>
          {h.traits.map((t) => HERO_TRAIT_LABEL[t]).join(" · ")}
          {h.deeds.length ? ` · ${h.deeds.length} ${h.deeds.length === 1 ? "feito" : "feitos"}` : ""}
          {h.semideus ? " · destinado a Semideus" : ""}
        </small>
        <small className={styles.heroArmy}>{army ? `com ${army.name}` : "sem hoste"}</small>
      </span>
      {canAssign && (
        <button
          type="button"
          className={styles.miniBtn}
          onClick={() => {
            haptic(10);
            void store.submit({ kind: "assignHero", polityId: store.player, heroId: h.id, armyId: sel.id }, "dynasty").then((r) => {
              if (r.ok) store.say(`${h.name} cavalga com ${sel.name}.`, "gold", 2800);
            });
          }}
        >
          Acompanhar {sel.name.split(" ").slice(-1)[0]}
        </button>
      )}
    </li>
  );
}

export function LumePanel({ bus, store }: Props) {
  useCrownView(store);
  useCrownData(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && store.lumeOpen) store.setLumeOpen(false);
    };
    const off = bus.on("civSelect", ({ polityId }) => {
      if (polityId) store.setLumeOpen(false);
    });
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
    };
  }, [bus, store]);
  const pid = store.player;
  if (!store.lumeOpen || !pid || store.battleOpen) return null;
  const L: LumeSnapshot | null = store.lume;
  const r = store.data.realm;
  const dy = store.data.dynasty;
  const p = hud.polity(pid);
  const day = store.data.day;
  const lume = Math.floor(r?.lume ?? 0);
  const ready = L ? L.prophecyReadyDay <= day : true;
  const prophecyWhy = !ready ? `em ${yearsDays((L?.prophecyReadyDay ?? 0) - day)}` : lume < LUME_COST.prophecyLume ? "Lume insuficiente" : "";
  const heroes = (L?.heroes ?? []).filter((h) => h.alive && h.polityId === pid);
  const fallen = (L?.heroes ?? []).filter((h) => !h.alive && h.polityId === pid && h.semideus);
  const visions = (L?.visions ?? []).slice(-3).reverse();
  const relics = (L?.reliquaries ?? []).filter((x) => x.polityId === pid);
  const divine = !!dy?.divine;
  const legit = p?.legitimacy ?? 0;
  const divineWhy = !p?.numeId
    ? "o reino não tem um Nume"
    : legit < DIVINE.legitimacy
      ? `legitimidade ${Math.round(legit)}/${DIVINE.legitimacy}`
      : lume < DIVINE.lume
        ? "Lume insuficiente"
        : (r?.autoridade ?? 0) < DIVINE.autoridade
          ? "Autoridade insuficiente"
          : "";

  const prophecy = () => {
    haptic([10, 30, 14]);
    void store.submit({ kind: "prophecy", polityId: pid }, "lumeGain").then((res) => {
      if (res.ok) store.say("O profeta fecha os olhos…", "gold", 2600);
    });
  };
  const proclaim = () => {
    haptic([20, 40, 30]);
    void store.submit({ kind: "proclaimDivine", polityId: pid }, "numeBorn");
  };

  return (
    <section className={`${sheet.root} ${styles.panel}`} aria-label="Lume">
      <span className={sheet.paper} aria-hidden />
      <span className={`${sheet.ribbon} ${styles.ribbonGold}`}>Lume · {lume}</span>
      <button type="button" className={styles.close} aria-label="Fechar" onClick={() => store.setLumeOpen(false)}>
        <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
          <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </button>

      <h4 className={styles.h}>
        <EyeGlyph size={20} /> Profecia
      </h4>
      <button type="button" className={`${sheet.primary} ${styles.wide}`} disabled={!!prophecyWhy} onClick={prophecy}>
        Consultar o profeta
        <small className={styles.cost}>{prophecyWhy || `${LUME_COST.prophecyLume} de Lume`}</small>
      </button>
      {visions.length > 0 && (
        <ul className={styles.visions}>
          {visions.map((v) => (
            <li key={v.id}>
              <button type="button" className={styles.visionRow} onClick={() => bus.emit("flyTo", { lon: v.lon, lat: v.lat, widthKm: 1400 })}>
                <b>{v.title}</b>
                <small>{v.text}</small>
              </button>
            </li>
          ))}
        </ul>
      )}

      <h4 className={styles.h}>
        <CrownGlyph size={20} /> Rei-Nume
      </h4>
      {divine ? (
        <p className={styles.divineBadge}>O soberano é proclamado filho do Nume. O Mandato passa de herdeiro a herdeiro.</p>
      ) : (
        <button type="button" className={`${sheet.secondary} ${styles.wide}`} disabled={!!divineWhy} onClick={proclaim}>
          Proclamar o Rei-Nume
          <small className={styles.cost}>{divineWhy || `${DIVINE.lume} de Lume · ${DIVINE.autoridade} de Autoridade`}</small>
        </button>
      )}

      <h4 className={styles.h}>
        <BladeGlyph size={18} /> Heróis
      </h4>
      {heroes.length === 0 ? (
        <p className={styles.empty}>Nenhum herói ainda. Nascem de feitos: vitórias contra o dobro, cercos tomados, Rascunhos abatidos.</p>
      ) : (
        <ul className={styles.heroes}>
          {heroes.map((h) => (
            <HeroRow key={h.id} bus={bus} store={store} h={h} />
          ))}
        </ul>
      )}
      {fallen.length > 0 && <p className={styles.empty}>Semideuses: {fallen.map((h) => `${h.name}, ${h.epithet}`).join(" · ")}</p>}

      {relics.length > 0 && (
        <>
          <h4 className={styles.h}>
            <ShrineGlyph /> Relicários
          </h4>
          <ul className={styles.heroes}>
            {relics.map((x) => (
              <li key={x.id} className={styles.relic}>
                <span className={styles.heroText}>
                  <b>{x.name}</b>
                  <span className={styles.relicBar}>
                    <i style={{ width: `${(x.lume / RELIQUARY_CAPACITY) * 100}%` }} />
                  </span>
                  <small>
                    {Math.round(x.lume)}/{RELIQUARY_CAPACITY} de Lume guardado
                  </small>
                </span>
                <StoreLumeButton bus={bus} store={store} settlementId={x.settlementId} full={x.lume >= RELIQUARY_CAPACITY} />
              </li>
            ))}
          </ul>
        </>
      )}
      <p className={styles.foot}>Legado · Memória {Math.round(L?.legado ?? 0)}</p>
    </section>
  );
}

function StoreLumeButton({ bus, store, settlementId, full }: Props & { settlementId: SettlementId; full: boolean }) {
  const lume = store.data.realm?.lume ?? 0;
  const amount = Math.min(STORE_STEP, Math.floor(lume));
  return (
    <button
      type="button"
      className={styles.miniBtn}
      disabled={full || amount <= 0}
      onClick={() => {
        haptic(10);
        void store.submit({ kind: "storeLume", polityId: store.player, settlementId, amount }, "lumeFade").then((r) => {
          if (r.ok) store.say(`${amount} de Lume repousam no Relicário.`, "gold", 2600);
        });
        void bus;
      }}
    >
      {full ? "Cheio" : `Guardar ${amount}`}
    </button>
  );
}

/** Relicário chip on a city row of the realm card (cidade+). */
export function ReliquaryChip({ bus, store, settlementId, stage, className }: Props & { settlementId: SettlementId; stage: number; className?: string }) {
  useCrownData(store);
  if (stage < 3 || !store.player) return null;
  const rel = store.lume?.reliquaries.find((x) => x.settlementId === settlementId);
  if (rel) return <StoreLumeButton bus={bus} store={store} settlementId={settlementId} full={rel.lume >= RELIQUARY_CAPACITY} />;
  return (
    <button
      type="button"
      className={className}
      title={`Erguer Relicário: ${LUME_COST.reliquaryRiqueza} de Riqueza + ${LUME_COST.reliquaryLume} de Lume`}
      onClick={() => {
        haptic([10, 30, 14]);
        void store.submit({ kind: "buildReliquary", polityId: store.player, settlementId }, "cityGrow");
      }}
    >
      <ShrineGlyph size={15} />
      Relicário
    </button>
  );
}

// ------------------------------------------------------------------------------- Caçar / Domar

export function HuntBar({ store }: Props) {
  useCrownView(store);
  useCrownData(store);
  const a = store.army(store.selected);
  const fates = store.lume?.rascunhoFates;
  const near = useMemo(() => {
    if (!a) return null;
    let best = null as (typeof store.rascunhos)[number] | null;
    let bestKm = RASCUNHO_REACH_KM;
    for (const r of store.rascunhos) {
      if (fates?.some((f) => f.rascunhoId === r.id)) continue;
      const km = gcKm(a.lon, a.lat, r.lon, r.lat);
      if (km <= bestKm) {
        best = r;
        bestKm = km;
      }
    }
    return best;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a?.lon, a?.lat, a?.id, fates, store.rascunhos]);
  if (!a || !near || store.battleOpen || store.preview || a.kind === "colonists") return null;
  const hero = store.lume?.heroes.find((h) => h.alive && h.armyId === a.id);
  const lume = store.data.realm?.lume ?? 0;
  const tameWhy = !hero ? "precisa de um herói" : lume < LUME_COST.tameLume ? "Lume insuficiente" : "";
  const go = (kind: "hunt" | "tame") => {
    haptic([20, 40, 30]);
    void store.submit({ kind, polityId: store.player, armyId: a.id, rascunhoId: near.id }, kind === "hunt" ? "battleCommit" : "tormenta");
  };
  return (
    <div className={styles.hunt} role="group" aria-label={`Rascunho: ${near.name}`}>
      <span className={styles.huntName}>
        <i>Rascunho ao alcance</i>
        <b>{near.name}</b>
      </span>
      <button type="button" className={styles.huntBtn} onClick={() => go("hunt")}>
        <BladeGlyph size={20} />
        <span>
          Caçar
          <small>batalha</small>
        </span>
      </button>
      <button type="button" className={styles.huntBtn} data-tame disabled={!!tameWhy} onClick={() => go("tame")}>
        <HaltGlyph size={20} />
        <span>
          Domar
          <small>{tameWhy || `${LUME_COST.tameLume} de Lume`}</small>
        </span>
      </button>
    </div>
  );
}

// ------------------------------------------------------------------------------- illuminated cards

interface CardText {
  ribbon: string;
  title: string;
  text: string;
  tone: "lapis" | "vermilion" | "verdigris";
  glyph: ReactNode;
  sound: SfxName;
  lon: number;
  lat: number;
}

function cardOf(e: LumeEvent): CardText {
  switch (e.type) {
    case "vision":
      return { ribbon: "Profecia", title: e.vision.title, text: e.vision.text, tone: "lapis", glyph: <EyeGlyph size={40} />, sound: "numeBorn", lon: e.vision.lon, lat: e.vision.lat };
    case "hunt": {
      const r = e.result;
      return {
        ribbon: r.kind === "hunt" ? "Caçada" : "Doma",
        title: r.title,
        text: r.text,
        tone: r.success ? "verdigris" : "vermilion",
        glyph: r.kind === "hunt" ? <BladeGlyph size={40} /> : <HaltGlyph size={40} />,
        sound: r.success ? (r.kind === "hunt" ? "battleWon" : "awaken") : "battleLost",
        lon: r.lon,
        lat: r.lat,
      };
    }
    case "heroBorn": {
      const d = e.hero.deeds[e.hero.deeds.length - 1];
      return {
        ribbon: "Nasce um herói",
        title: `${e.hero.name}, ${e.hero.epithet}`,
        text: d ? d.text : "Um nome passa de boca em boca pelas fogueiras.",
        tone: "vermilion",
        glyph: <BladeGlyph size={40} />,
        sound: "dynasty",
        lon: d?.lon ?? 0,
        lat: d?.lat ?? 0,
      };
    }
    case "heroDied":
      return {
        ribbon: e.tomb ? "Um Semideus" : "Cai um herói",
        title: `${e.hero.name}, ${e.hero.epithet}`,
        text: e.tomb ? "Sua tumba de ouro guarda a terra ao redor. O nome não morre com ele." : "Os cantos lembram seus feitos; a hoste segue sem ele.",
        tone: e.tomb ? "lapis" : "vermilion",
        glyph: <CrownGlyph size={40} />,
        sound: "rulerDied",
        lon: e.tomb?.lon ?? 0,
        lat: e.tomb?.lat ?? 0,
      };
    case "reliquaryBuilt":
      return {
        ribbon: "Relicário",
        title: e.reliquary.name,
        text: "Um relicário de ouro se ergue. O que ele guarda atravessará até o Silêncio.",
        tone: "lapis",
        glyph: <ShrineGlyph size={40} />,
        sound: "cityGrow",
        lon: e.reliquary.lon,
        lat: e.reliquary.lat,
      };
  }
}

export function LumeCards({ bus, store }: Props) {
  useCrownView(store);
  const e = store.lumeCards[0];
  const c = e ? cardOf(e) : null;
  const key = e ? `${e.type}:${store.lumeCards.length}:${c?.title}` : "";
  useEffect(() => {
    if (!c) return;
    sfx(bus, c.sound);
    if (e?.type === "vision") window.setTimeout(() => sfx(bus, "lumeGain"), 700);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!e || !c || store.battleOpen) return null;
  return (
    <section key={key} className={styles.card} data-tone={c.tone} role="dialog" data-autopause aria-label={c.ribbon}>
      <span className={styles.vellum} aria-hidden />
      <GoldDust />
      <span className={styles.cardRibbon}>{c.ribbon}</span>
      <div className={styles.cardBody}>
        <DropCap letter={c.title.charAt(0)} tone={c.tone} />
        <div className={styles.cardText}>
          <h3 className={styles.cardTitle}>{c.title.slice(1)}</h3>
          <p className={styles.cardProse}>{c.text}</p>
        </div>
        <span className={styles.cardGlyph}>{c.glyph}</span>
      </div>
      <div className={sheet.row}>
        {(c.lon !== 0 || c.lat !== 0) && (
          <button type="button" className={sheet.secondary} onClick={() => bus.emit("flyTo", { lon: c.lon, lat: c.lat, widthKm: 1200 })}>
            Ver no mapa
          </button>
        )}
        <button
          type="button"
          className={sheet.primary}
          onClick={() => {
            sfx(bus, "close");
            store.popLumeCard();
          }}
        >
          Assim seja
        </button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------- Rei-Nume ceremony

export function DivineCeremony({ bus, store }: Props) {
  useCrownData(store);
  const divine = !!store.data.dynasty?.divine;
  const prev = useRef<boolean | null>(null);
  const [show, setShow] = useState(false);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useEffect(() => {
    if (prev.current === false && divine) {
      setShow(true);
      sfx(bus, "numeBorn");
      window.setTimeout(() => sfx(bus, "stamp"), 1600);
    }
    prev.current = divine;
  }, [bus, divine]);
  if (!show) return null;
  const dy = store.data.dynasty;
  const ruler = dy?.ruler;
  const realm = hud.polity(store.player);
  return (
    <div className={styles.ceremony} role="dialog" data-autopause aria-label="Proclamação do Rei-Nume" onClick={() => setShow(false)}>
      <span className={styles.rays} aria-hidden />
      <GoldDust n={28} />
      <div className={styles.ceremonyPage}>
        <span className={styles.vellum} aria-hidden />
        <span className={styles.ceremonyCrown}>
          <CrownGlyph size={74} />
        </span>
        <p className={styles.kicker}>Proclamação</p>
        <h2 className={styles.ceremonyTitle}>
          <DropCap letter={(ruler?.name ?? "R").charAt(0)} />
          <span>{(ruler?.name ?? "Rei").slice(1)}, Rei-Nume</span>
        </h2>
        <p className={styles.cardProse}>
          {realm ? `Em ${realm.name}` : "No reino"}, o soberano é chamado filho do Nume. O culto aproxima as terras distantes — e cada herdeiro terá de provar o Mandato.
        </p>
        <button
          type="button"
          className={`${sheet.primary} ${styles.wide}`}
          onClick={(ev) => {
            ev.stopPropagation();
            sfx(bus, "seal");
            setShow(false);
          }}
        >
          Que assim seja lembrado
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------- Mandato crisis

export function MandateCard({ bus, store }: Props) {
  useCrownData(store);
  useCrownView(store);
  const m = store.data.dynasty?.mandateCrisis;
  const open = !!m && !m.seeking;
  useEffect(() => {
    if (open) sfx(bus, "crack");
  }, [bus, open]);
  if (!m || store.battleOpen) return null;
  const pid = store.player;
  const left = Math.max(0, m.until - store.data.day);
  const lume = store.data.realm?.lume ?? 0;
  if (m.seeking)
    return (
      <button type="button" className={styles.pilgrim} onClick={() => bus.emit("flyTo", { lon: m.nascenteLon, lat: m.nascenteLat, widthKm: 1400 })}>
        <CrownGlyph size={20} />
        <span>
          Em busca do Mandato
          <small>{yearsDays(left)} para alcançar a Nascente</small>
        </span>
      </button>
    );
  return (
    <section className={styles.card} data-tone="vermilion" role="dialog" data-autopause aria-label="Crise do Mandato">
      <span className={styles.vellum} aria-hidden />
      <span className={styles.cardRibbon}>O Mandato</span>
      <div className={styles.cardBody}>
        <DropCap letter="O" tone="vermilion" />
        <div className={styles.cardText}>
          <h3 className={styles.cardTitle}> Nume se cala</h3>
          <p className={styles.cardProse}>
            {m.numeName || "O Nume"} não reconhece o novo soberano. Sem o Mandato, a legitimidade cai e a revolta fermenta. Responda em {yearsDays(left)}.
          </p>
        </div>
      </div>
      <div className={sheet.column}>
        <button
          type="button"
          className={sheet.primary}
          disabled={lume < MANDATE_LUME}
          onClick={() => {
            haptic([10, 30, 14]);
            void store.submit({ kind: "seekMandate", polityId: pid }, "follow").then((r) => {
              if (r.ok) {
                store.say("A hoste do soberano parte em peregrinação.", "gold", 3000);
                bus.emit("flyTo", { lon: m.nascenteLon, lat: m.nascenteLat, widthKm: 1600 });
              }
            });
          }}
        >
          Buscar o Mandato
          <small className={styles.cost}>{lume < MANDATE_LUME ? "Lume insuficiente" : `${MANDATE_LUME} de Lume · a hoste vai à Nascente`}</small>
        </button>
        <button
          type="button"
          className={sheet.secondary}
          onClick={() => {
            haptic(10);
            void store.submit({ kind: "renounceDivine", polityId: pid }, "lumeFade");
          }}
        >
          Renunciar à divindade
        </button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------- Juramento do Silêncio

const OATHS: { key: OathChoice; label: string; line: string; tone: "lapis" | "vermilion" | "verdigris" }[] = [
  { key: "lembrar", label: "Lembrar", line: "Guardaremos cada nome. O que o Lume foi, a tinta será.", tone: "lapis" },
  { key: "aceitar", label: "Aceitar", line: "O ouro se foi como vieram as chuvas. Seguimos com as mãos.", tone: "verdigris" },
  { key: "amaldicoar", label: "Amaldiçoar", line: "Que o Silente ouça nosso desprezo por cada era que virá.", tone: "vermilion" },
];

/** Year-0 sequence: the oath before the Legado. `onDone` opens the folio. */
export function OathScreen({ bus, store, onDone }: Props & { onDone: (oath: OathChoice | null) => void }) {
  const [chosen, setChosen] = useState<OathChoice | null>(null);
  useEffect(() => {
    sfx(bus, "silence");
  }, [bus]);
  const swear = (o: OathChoice) => {
    if (chosen) return;
    setChosen(o);
    haptic([20, 50, 30]);
    sfx(bus, "seal");
    if (store.player) void store.submit({ kind: "swearOath", polityId: store.player, oath: o }, null).catch(() => undefined);
    window.setTimeout(() => onDone(o), 1500);
  };
  return (
    <div className={styles.oath} role="dialog" data-autopause aria-modal="true" aria-label="Juramento do Silêncio" style={{ pointerEvents: "auto" }}>
      <div className={styles.oathPage}>
        <span className={styles.vellum} aria-hidden />
        <GoldDust n={10} />
        <p className={styles.kicker}>Ano 0 · o Silêncio</p>
        <h2 className={styles.ceremonyTitle}>
          <DropCap letter="J" />
          <span>uramento do Silêncio</span>
        </h2>
        <p className={styles.cardProse}>As Nascentes se apagaram. Antes de pesar o Legado, a casa diz o que fará com a memória do Lume.</p>
        <div className={styles.oathChoices}>
          {OATHS.map((o, i) => (
            <button
              key={o.key}
              type="button"
              className={styles.oathChoice}
              data-tone={o.tone}
              data-chosen={chosen === o.key || undefined}
              data-faded={(chosen && chosen !== o.key) || undefined}
              style={{ animationDelay: `${0.5 + i * 0.25}s` }}
              onClick={() => swear(o.key)}
            >
              <DropCap letter={o.label.charAt(0)} tone={o.tone} />
              <span>
                <b>{o.label.slice(1)}</b>
                <small>{o.line}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------- dev handle

/** Dev only: window.__topkings.lumeDemo(kind) pushes a sample card / opens a screen for screenshots. */
export function useLumeDemo(bus: Bus, store: CrownStore) {
  useEffect(
    () =>
      exposeDebugHandle({
        lumeDemo: (kind: string) => {
          const day = store.data.day;
          const p = store.player || 1;
          if (kind === "vision")
            store.pushLumeCard({
              type: "vision",
              vision: {
                id: 1,
                polityId: p,
                kind: "war",
                madeDay: day,
                eventDay: day + 400,
                lon: 30,
                lat: 30,
                title: "A lança do vizinho",
                text: "O profeta viu estandartes estrangeiros cruzando o vau antes que a colheita volte duas vezes.",
                category: "omen",
              },
            });
          else if (kind === "hunt")
            store.pushLumeCard({
              type: "hunt",
              result: {
                kind: "tame",
                rascunhoId: 1,
                armyId: 1,
                polityId: p,
                day,
                success: true,
                lossFrac: 0.1,
                nascenteId: -1,
                form: "unit",
                title: "Os Lobos-Tormenta curvam a cabeça",
                text: "A matilha de rascunho segue agora o estandarte do herói, mais rápida que o vento.",
                lon: 30,
                lat: 30,
              },
            });
          else if (kind === "panel") store.setLumeOpen(true);
          return true;
        },
      }),
    [bus, store],
  );
}
