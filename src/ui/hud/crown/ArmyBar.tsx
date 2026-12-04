"use client";

/**
 * The thumb zone of the crown (docs/M2-SPEC.md §9.3, §9.12; GDD §2 layout "Mover | Acampar | OK"):
 * bottom-left, a 56 px army strip for the selected unit (standard · name and state · strength plate
 * · morale and food gauges · ▸ expand · ✕) over a 44 px order bar, plus the route preview's ETA chip
 * (days, season of arrival, segment legend) beside them and the ink note for rejections. ▸ unfolds
 * the army panel upward (postures, Delegar, Fundir, Dissolver). With nothing selected and hosts in
 * the field, a round "Hostes" button cycles them (key E).
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { Bus } from "@/game/core/bus";
import type { TimeController } from "@/game/time/TimeController";
import { ARMY_FLAG, POSTURE_LABEL, POSTURES, type ArmyInfo, type Posture, type RouteSegmentKind } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic, useLeftHanded } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import { etaText, fmtK } from "./format";
import CampBar from "./CampBar";
import styles from "./ArmyBar.module.css";
import { SupplyLine } from "./m3/DepthBits";
import EmbarkButton from "../navy/EmbarkButton";
import { Tip } from "../codex/Tip";
import { ArmyUnits, colonoOf } from "./WarSheets";
import ColonyPreview from "./ColonyPreview";

export interface ArmyBarProps {
  bus: Bus;
  store: CrownStore;
  time: TimeController;
}

/** Desktop opens the army panel by default (§9.12). */
const DESKTOP_MIN_W = 1200;

const SEGMENT_LABEL: Record<RouteSegmentKind, string> = {
  march: "Marcha",
  attrition: "Atrito",
  embark: "Embarque",
  sea: "Cabotagem",
  ford: "Travessia de rio",
  enemyZoc: "Zona inimiga",
};

function stateText(a: ArmyInfo): string {
  const f = a.flags;
  if (f & ARMY_FLAG.inBattle) return "Em batalha";
  if (f & ARMY_FLAG.retreating) return "Em retirada";
  if (f & ARMY_FLAG.besieging) return "Sitiando";
  if (f & ARMY_FLAG.starving) return "Sem comida";
  if (f & ARMY_FLAG.embarked) return "Embarcada";
  if (f & ARMY_FLAG.moving) return a.etaDays >= 0 ? `Marchando · ${Math.max(1, Math.round(a.etaDays))} ${a.etaDays >= 1.5 ? "dias" : "dia"}` : "Marchando";
  if (f & ARMY_FLAG.inEnemyZoc) return "Detida pelo inimigo";
  return a.posture === "defender" ? "Acampada, em defesa" : POSTURE_LABEL[a.posture];
}

/**
 * The host's name without the "Hoste de" prefix, for the narrow strip on a phone ("Hoste de Lalisku"
 * → "Lalisku", "2ª Hoste de Lalisku" → "2ª · Lalisku"); names without the prefix are kept whole.
 */
export function shortHostName(name: string): string {
  const m = /^(.*?)\s*Hoste\s+(?:de|do|da|dos|das)\s+(.+)$/i.exec(name);
  if (!m) return name;
  return m[1] ? `${m[1]} · ${m[2]}` : m[2];
}

/** Small gold-line glyphs for the posture chips and actions (−12..12 box). */
function PostureGlyph({ p }: { p: Posture }): ReactElement {
  const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (p) {
    case "marcha":
      return <path {...s} d="M-8 6 L-2 0 L-8 -6 M1 6 L7 0 L1 -6" />;
    case "defender":
      return <path {...s} d="M0 -8 L7 -5 C7 2 4 6 0 8 C-4 6 -7 2 -7 -5 Z" />;
    case "guardar":
      return (
        <g {...s}>
          <circle r={7} strokeDasharray="2.4 2" />
          <circle r={2} fill="currentColor" />
        </g>
      );
    case "saquear":
      return <path {...s} d="M-2 8 C-7 5 -6 -1 -2 -3 C-2 0 0 1 1 -1 C1 -5 -1 -7 1 -9 C6 -6 7 2 3 8 Z" />;
    case "seguir":
      return <path {...s} d="M-8 4 C-4 -4 3 -4 7 -1 M3 -4 L7 -1 L3 2 M-8 8 L-5 8" />;
  }
}

function Gauge({ value, kind }: { value: number; kind: "morale" | "food" }) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <span className={styles.gauge} data-kind={kind} data-low={v < 0.3 || undefined} title={kind === "morale" ? `Moral ${Math.round(v * 100)}%` : `Comida para ${Math.round(v * 30)} dias`}>
      <svg viewBox="-6 -6 12 12" width="13" height="13" aria-hidden>
        {kind === "morale" ? (
          <path className={styles.flame} d="M0 5.5 C-3.6 4.4 -3.8 0.6 -1.4 -1.6 C-1.2 0 0 0.6 0.4 -0.4 C0.6 -2.6 -0.4 -4 0.8 -5.6 C3.6 -3.6 4.4 1.6 0 5.5 Z" />
        ) : (
          <path d="M-5 2 C-5 -2.6 -2.6 -4 0 -4 C2.6 -4 5 -2.6 5 2 L5 3.4 L-5 3.4 Z M-2.6 -1.4 L-1.6 0.8 M0.4 -1.8 L1.2 0.6" fill="currentColor" stroke="#4d360f" strokeWidth={0.5} />
        )}
      </svg>
      <span className={styles.gaugeTrack}>
        <span className={styles.gaugeFill} style={{ width: `${v * 100}%` }} />
      </span>
    </span>
  );
}

/** One line per posture (GDD §7): the ink note after the order and the chip's tooltip. */
const POSTURE_HINT: Record<Posture, string> = {
  marcha: "Marcha: avança rápido, defende menos",
  defender: "Defender: firme no lugar, zona de controle plena",
  guardar: "Guardar área: intercepta quem entrar na zona",
  saquear: "Saquear: rende Riqueza, arrasa a terra inimiga",
  seguir: "Seguir: acompanha a hoste escolhida",
};

export default function ArmyBar({ bus, store, time }: ArmyBarProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const left = useLeftHanded();
  /** Two-tap "Dissolver": armed for this army id (0 = not armed). */
  const [armedFor, setArmedFor] = useState(0);
  const autoExpanded = useRef(false);

  const a = store.army(store.selected);
  const own = store.own();
  const pv = store.preview;

  // Desktop: the army panel opens expanded by default.
  useEffect(() => {
    if (!a) {
      autoExpanded.current = false;
      return;
    }
    if (!autoExpanded.current && window.innerWidth >= DESKTOP_MIN_W) store.setExpanded(true);
    autoExpanded.current = true;
  }, [a, store]);

  if (!store.player || hud.ended) return null;

  const note = store.note && (
    <p className={styles.note} key={store.note.id} data-tone={store.note.tone} data-free={!a || undefined} data-left={left || undefined} role="status">
      {store.note.text}
    </p>
  );

  // A band dynasty orders its camp (no hosts before the tribe, Decision 4).
  const realmPolity = hud.polity(store.player);
  if (!a && realmPolity && realmPolity.stage === "band" && !own.length && realmPolity.capitalId) {
    return (
      <>
        <CampBar bus={bus} store={store} polity={realmPolity} />
        {!store.camp && note}
      </>
    );
  }

  if (!a) {
    return (
      <>
        {own.length > 0 && (
      <button
        type="button"
        className={styles.hosts}
        data-left={left || undefined}
        style={{ pointerEvents: "auto" }}
        aria-label={`Hostes (${own.length}) — E`}
        onClick={() => {
          const n = store.selectNext();
          if (n) bus.emit("flyTo", { lon: n.lon, lat: n.lat, widthKm: 1400 });
        }}
      >
        <svg viewBox="-12 -12 24 24" width="26" height="26" aria-hidden>
          <path d="M-6 10 L-6 -9" stroke="#f6d98a" strokeWidth={1.6} strokeLinecap="round" />
          <path className={styles.pennant} d="M-6 -9 L8 -6 L2 -3 L8 0 L-6 1 Z" fill="#c2381f" stroke="#f6d98a" strokeWidth={1} strokeLinejoin="round" />
          <path d="M-9 10 L3 10" stroke="#f6d98a" strokeWidth={1.6} strokeLinecap="round" />
        </svg>
        <span className={styles.hostsCount}>{own.length}</span>
      </button>
        )}
        {note}
      </>
    );
  }

  const p = hud.polity(a.polityId);
  const fighting = (a.flags & ARMY_FLAG.inBattle) !== 0;
  const locked = fighting || (a.flags & ARMY_FLAG.retreating) !== 0;
  const delegated = (a.flags & ARMY_FLAG.delegated) !== 0;
  const mergeTarget = own
    .filter((o) => o.id !== a.id && o.kind === a.kind)
    .sort((x, y) => Math.hypot(x.lon - a.lon, x.lat - a.lat) - Math.hypot(y.lon - a.lon, y.lat - a.lat))[0];
  const mergeNear = mergeTarget && Math.hypot(mergeTarget.lon - a.lon, mergeTarget.lat - a.lat) * 111 <= Math.max(a.zocKm, mergeTarget.zocKm);
  const expanded = store.expanded;
  const pid = store.player;
  const confirmDisband = armedFor === a.id;
  const colono = colonoOf(a);

  const posture = (q: Posture) => {
    haptic(8);
    // Seguir needs a target: the next tap on a host picks it (CrownHud mapTap).
    if (q === "seguir") {
      bus.emit("sfx", { name: "tick" });
      store.setFollowPick(!store.followPick);
      if (!store.followPick) return;
      store.say("Toque na hoste a seguir", "gold", 3200);
      return;
    }
    store.setFollowPick(false);
    void store.submit({ kind: "setPosture", polityId: pid, armyId: a.id, posture: q }).then((r) => {
      if (r.ok) store.say(POSTURE_HINT[q], "gold", 2400);
    });
  };

  const camp = () => {
    haptic([8, 20, 8]);
    store.clearPreview();
    store.setMoveMode(false);
    void store.submit({ kind: "stop", polityId: pid, armyId: a.id }, null).then((r) => {
      if (r.ok) void store.submit({ kind: "setPosture", polityId: pid, armyId: a.id, posture: "defender" }, "orderGiven");
    });
  };

  const ok = () => {
    if (!pv) return;
    haptic([10, 30, 14]);
    store.clearPreview();
    store.setMoveMode(false);
    void store.submit({ kind: "move", polityId: pid, armyId: a.id, toLon: pv.toLon, toLat: pv.toLat });
  };

  // A centre-right sheet (battle card, decision letter) is open: on a phone it owns the middle.
  const sheetOpen = !!store.battleOpen || !!store.heir || !!store.civOpen || store.data.peaceOffers.some((o) => o.to === pid);
  const lastSegKinds = pv ? [...new Set(pv.plan.segments.map((s) => s.kind))] : [];
  const destLat = pv ? pv.toLat : a.lat;

  return (
    <div className={styles.root} data-left={left || undefined} data-expanded={expanded || undefined} data-sheet={sheetOpen || undefined}>
      {expanded && (
        <section className={styles.panel} style={{ pointerEvents: "auto" }} aria-label={`Hoste: ${a.name}`}>
          <span className={styles.paper} aria-hidden />
          <header className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <h3>{a.name}</h3>
              <p>
                {p?.name ?? ""} · qualidade {a.quality.toFixed(1).replace(".", ",")} · zona {Math.round(a.zocKm)} km
              </p>
            </div>
            <span className={styles.bigPlate}>
              <b>{fmtK(a.men)}</b>
              <small>/ {fmtK(a.menMax)}</small>
            </span>
          </header>
          <div className={styles.bars}>
            <label>
              <span>Moral</span>
              <Gauge value={a.morale} kind="morale" />
              <em>{Math.round(a.morale * 100)}%</em>
            </label>
            <label>
              <span>Comida</span>
              <Gauge value={a.foodDays / 30} kind="food" />
              <em>{Math.round(a.foodDays)} d</em>
            </label>
          </div>
          <div className={styles.postures} role="radiogroup" aria-label="Postura">
            {POSTURES.map((q) => (
              <button
                key={q}
                type="button"
                role="radio"
                aria-checked={a.posture === q}
                className={styles.chip}
                data-on={a.posture === q || undefined}
                data-picking={(q === "seguir" && store.followPick) || undefined}
                title={POSTURE_HINT[q]}
                disabled={locked}
                onClick={() => posture(q)}
              >
                <svg viewBox="-12 -12 24 24" width="17" height="17" aria-hidden>
                  <PostureGlyph p={q} />
                </svg>
                {POSTURE_LABEL[q]}
              </button>
            ))}
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.action}
              data-on={delegated || undefined}
              aria-pressed={delegated}
              onClick={() => void store.submit({ kind: "setDelegated", polityId: pid, armyId: a.id, delegated: !delegated })}
            >
              <svg viewBox="-12 -12 24 24" width="17" height="17" aria-hidden>
                <circle cy={-4} r={3.6} fill="none" stroke="currentColor" strokeWidth={1.6} />
                <path d="M-7 8 C-6 2 6 2 7 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
              </svg>
              {delegated ? "Delegada" : "Delegar"}
            </button>
            <button
              type="button"
              className={styles.action}
              disabled={!mergeNear || locked}
              title={mergeNear ? `Fundir com ${mergeTarget!.name}` : "Nenhuma hoste sua por perto"}
              onClick={() => mergeTarget && void store.submit({ kind: "merge", polityId: pid, armyId: a.id, intoArmyId: mergeTarget.id })}
            >
              <svg viewBox="-12 -12 24 24" width="17" height="17" aria-hidden>
                <path d="M-8 -7 C-2 -7 -2 0 4 0 M-8 7 C-2 7 -2 0 4 0 M1 -3 L5 0 L1 3" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Fundir
            </button>
            {!(a.flags & ARMY_FLAG.embarked) && <EmbarkButton bus={bus} store={store} army={a} className={styles.action} disabled={locked} />}
            <button
              type="button"
              className={styles.action}
              data-danger
              data-armed={confirmDisband || undefined}
              disabled={locked}
              onClick={() => {
                if (!confirmDisband) {
                  setArmedFor(a.id);
                  bus.emit("sfx", { name: "tick" });
                  return;
                }
                setArmedFor(0);
                void store.submit({ kind: "disband", polityId: pid, armyId: a.id }, "close");
              }}
            >
              <svg viewBox="-12 -12 24 24" width="17" height="17" aria-hidden>
                <path d="M-6 -6 L6 6 M6 -6 L-6 6" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" />
              </svg>
              {confirmDisband ? "Confirmar" : "Dissolver"}
            </button>
          </div>
          <ArmyUnits bus={bus} store={store} army={a} />
        </section>
      )}

      <div className={styles.strip} style={{ pointerEvents: "auto" }} data-fighting={fighting || undefined}>
        <span className={styles.paper} aria-hidden />
        <button
          type="button"
          className={styles.standard}
          aria-label={`Ir até ${a.name}`}
          onClick={() => bus.emit("flyTo", { lon: a.lon, lat: a.lat, widthKm: 900 })}
        >
          {p ? <Flag spec={p.flag} size={30} /> : null}
        </button>
        <div className={styles.who}>
          <span className={styles.name} title={a.name}>
            <span className={styles.nameFull}>{a.name}</span>
            <span className={styles.nameShort}>{shortHostName(a.name)}</span>
          </span>
          <span className={styles.state}>{stateText(a)}</span>
          <SupplyLine bus={bus} army={a} />
        </div>
        <span className={styles.plate} key={Math.round(a.men / 50)}>
          {fmtK(a.men)}
          <small>/{fmtK(a.menMax)}</small>
        </span>
        <span className={styles.gauges}>
          <Gauge value={a.morale} kind="morale" />
          <Gauge value={a.foodDays / 30} kind="food" />
        </span>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={expanded ? "Recolher o painel" : "Abrir o painel da hoste"}
          aria-expanded={expanded}
          onClick={() => {
            bus.emit("sfx", { name: expanded ? "close" : "open" });
            store.setExpanded(!expanded);
          }}
        >
          <svg viewBox="-12 -12 24 24" width="20" height="20" aria-hidden className={styles.chev}>
            <path d="M-6 3 L0 -4 L6 3" fill="none" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <Tip title="Desselecionar (Esc)" text="Solta a unidade. Também: clique de novo nela, botão direito no mapa ou Esc. Veja [[desselecionar]].">
          <button
            type="button"
            className={styles.iconBtn}
            data-close
            aria-label="Desselecionar (Esc)"
            onClick={() => {
              bus.emit("sfx", { name: "close" });
              haptic(6);
              store.deselect();
            }}
          >
            <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
              <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#f6d98a" strokeWidth={2} strokeLinecap="round" />
            </svg>
          </button>
        </Tip>
      </div>

      <div className={styles.bar} style={{ pointerEvents: "auto" }} role="toolbar" aria-label="Ordens">
        <button
          type="button"
          className={styles.order}
          aria-pressed={store.moveMode}
          data-on={store.moveMode || undefined}
          disabled={locked}
          onClick={() => {
            bus.emit("sfx", { name: "tick" });
            store.setMoveMode(!store.moveMode);
            if (!store.moveMode) store.clearPreview();
            else store.say("Toque no destino", "gold", 2600);
          }}
        >
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <path d="M-9 7 C-5 -1 1 5 5 -3" fill="none" stroke="currentColor" strokeWidth={1.7} strokeDasharray="2.6 2" strokeLinecap="round" />
            <path d="M2 -7 L8 -6 L6 0" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Mover
        </button>
        <button type="button" className={styles.order} disabled={locked} onClick={camp}>
          <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
            <path d="M-9 8 L0 -8 L9 8 Z M0 -8 L0 8 M-3 8 L0 2 L3 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
          </svg>
          Acampar
        </button>
        {!expanded && colono && (
          <Tip title={a.foundHere && !a.foundHere.ok ? "Não se pode fundar aqui" : colono.coastal === undefined ? "Fundar uma aldeia aqui" : colono.coastal ? "Fundar aqui · com mar" : "Fundar aqui · sem mar"} content={<ColonyPreview bus={bus} army={a} coastal={colono.coastal} />} side="above">
            <button
              type="button"
              className={styles.order}
              data-gold={a.foundHere && !a.foundHere.ok ? undefined : true}
              data-refused={a.foundHere && !a.foundHere.ok ? true : undefined}
              disabled={locked}
              aria-label={a.foundHere && !a.foundHere.ok ? `Colonizar: ${a.foundHere.text}` : "Colonizar: fundar uma aldeia aqui"}
              onClick={() => void store.submit({ kind: "colonize", polityId: pid, armyId: a.id, unitId: colono.id } as unknown as Parameters<CrownStore["submit"]>[0], "colonists")}
            >
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                <path d="M-8 8 L-8 -1 L0 -8 L8 -1 L8 8 Z M-3 8 L-3 2 L3 2 L3 8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
              </svg>
              <span className={styles.orderLabel}>Colonizar</span>
            </button>
          </Tip>
        )}
        {a.kind === "scout" && (
          <Tip title={a.flags & ARMY_FLAG.exploring ? "Explorando sozinhos" : "Explorar sozinhos"} content="Os batedores escolhem sozinhos o próximo destino, buscando terras livres e povos que você ainda não conhece. Voltam para casa quando ficam desfalcados. Toque de novo para retomar o comando." side="above">
            <button
              type="button"
              className={styles.order}
              data-gold
              data-on={a.flags & ARMY_FLAG.exploring ? true : undefined}
              aria-pressed={!!(a.flags & ARMY_FLAG.exploring)}
              disabled={locked}
              onClick={() => {
                const on = !(a.flags & ARMY_FLAG.exploring);
                void store.submit({ kind: "setExploring", polityId: pid, armyId: a.id, on });
                store.say(on ? "Os batedores partem por conta própria" : "Os batedores aguardam suas ordens", "gold", 2400);
              }}
            >
              <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                <circle r={8} fill="none" stroke="currentColor" strokeWidth={1.5} />
                <path d="M3.5 -3.5 L-1.5 -1.5 L-3.5 3.5 L1.5 1.5 Z" fill="currentColor" />
              </svg>
              <span className={styles.orderLabel}>{a.flags & ARMY_FLAG.exploring ? "Explorando" : "Explorar"}</span>
            </button>
          </Tip>
        )}
        <button type="button" className={styles.ok} disabled={!pv || locked} data-ready={(pv && !locked) || undefined} onClick={ok}>
          OK
        </button>
      </div>

      {(pv || store.previewPending) && (
        <div className={styles.eta} key={pv ? `${pv.toLon.toFixed(3)},${pv.toLat.toFixed(3)}` : "pending"} aria-live="polite">
          <span className={styles.paperSmall} aria-hidden />
          {pv ? (
            <>
              <span className={styles.etaDays}>{etaText(pv.plan.etaDays, pv.plan.arriveDay, destLat).split(" · ")[0]}</span>
              <span className={styles.etaWhen}>{etaText(pv.plan.etaDays, pv.plan.arriveDay, destLat).split(" · ")[1]}</span>
              <span className={styles.etaKm}>{Math.round(pv.plan.totalKm)} km</span>
              <span className={styles.legend}>
                {lastSegKinds.map((k) => (
                  <span key={k} className={styles.legendItem} data-kind={k}>
                    <i aria-hidden />
                    {SEGMENT_LABEL[k]}
                  </span>
                ))}
              </span>
              <span className={styles.etaHint}>Toque de novo ou OK</span>
            </>
          ) : (
            <span className={styles.etaWhen}>Traçando a rota…</span>
          )}
        </div>
      )}

      {note}
      {/* The battle card carries its own cap chip in its header; with the card closed, the chip sits above the strip. */}
      {time.maxSpeed < 5 && fighting && !store.battleOpen && <span className={styles.capHint}>Batalha: velocidade máxima 1</span>}
    </div>
  );
}
