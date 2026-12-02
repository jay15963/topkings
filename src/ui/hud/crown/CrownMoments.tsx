"use client";

/**
 * The dynasty's great moments as illuminated sheets (docs/M2-SPEC.md §9.8–9.10, GDD §5, §7, §10),
 * driven by the player's own Chronicle events from the real sim (or the fake feed):
 *
 * - **Succession** (`rulerDied` + `rulerCrowned` of the same day): a mourning sheet — a black ribbon,
 *   a candle that gutters, the dead ruler's name and reign — then a gold crown descends on the heir's
 *   name ("Viva …!") with a flash; the bell (GameRoot, `rulerDied`) and then the crowning (`follow`).
 * - **Peace** (`peace`): a treaty — the two standards slide in and meet, an olive sprig draws itself,
 *   the red wax seal is pressed (`seal`); then a stamp thumps down (`stamp`): vermilion "Terras
 *   cedidas" with the count of lands handed over (the map's stamp transfer fx shows where), or olive
 *   "Paz branca" when no land changed hands — even if the terms were a cession (round 3: the title
 *   then reads "Paz branca entre X e Y", never "X cede terras"). "Proposta aceita" when it answers ours.
 *   The bells are the event's own sound (GameRoot, `peace`).
 * - **Heir followed** (`heirFollowed`): "A casa segue para …" with the new realm's standard.
 *
 * One sheet at a time (queued), centre-right like the letters; it waits while the battle card or a
 * decision letter is open. Tap or ✕ closes it; it leaves on its own after a while.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { ChronicleEvent, PolityId } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { haptic, prefersReducedMotion } from "../hudStore";
import { attachSimHud, useSimWorld } from "../simHud";
import { type CrownStore, useCrownData, useCrownView } from "./crownStore";
import styles from "./CrownMoments.module.css";

export interface CrownMomentsProps {
  bus: Bus;
  store: CrownStore;
}

type Moment =
  | {
      kind: "succession";
      id: number;
      day: number;
      dead: string;
      deadText: string;
      heir: string;
      heirText: string;
      polityId: PolityId;
    }
  | {
      kind: "peace";
      id: number;
      day: number;
      title: string;
      text: string;
      cede: boolean;
      sides: [PolityId, PolityId];
      /** Lands handed over (transfer fx counted for ~2 s after the event). */
      lands: number;
      to: PolityId;
    }
  | {
      kind: "heir";
      id: number;
      day: number;
      title: string;
      text: string;
      polityId: PolityId;
    };

/** How long a moment stays (ms of real time) before it leaves on its own. */
const STAY_MS = 11000;
const LEAVE_MS = 600;
/** Game days after which a queued moment is dropped unseen (the Chronicle keeps it). */
const STALE_DAYS = 90;
/** When the crown lands on the heir / the seal is pressed / the cession stamp falls (ms). */
const CROWN_AT = 2300;
const SEAL_AT = 1150;
const CEDE_AT = 2050;

function after(prefix: RegExp, s: string): string {
  return s.replace(prefix, "").trim();
}

export default function CrownMoments({ bus, store }: CrownMomentsProps) {
  useCrownData(store);
  useCrownView(store);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  useSimWorld(hud);
  const [queue, setQueue] = useState<Moment[]>([]);
  const [leaving, setLeaving] = useState(false);

  // Collect the player's moments from the Chronicle.
  useEffect(() => {
    const ours = (e: ChronicleEvent) => {
      const dy = store.data.dynasty;
      return !!dy && dy.lineageId !== 0 && e.lineages.includes(dy.lineageId);
    };
    const offs = [
      bus.on("chronicleEvent", (e) => {
        if (!ours(e)) return;
        if (e.type === "rulerDied") {
          const m: Moment = {
            kind: "succession",
            id: e.id,
            day: e.day,
            dead: after(/^Morre\s+/, e.title),
            deadText: e.text,
            heir: "",
            heirText: "",
            polityId: e.actors[0] ?? 0,
          };
          setQueue((q) => [...q, m]);
        } else if (e.type === "rulerCrowned") {
          const heir = e.title.replace(/\s+é coroad[oa]$/, "");
          setQueue((q) => {
            const i = q.findIndex((m) => m.kind === "succession" && !m.heir && m.day === e.day);
            if (i < 0)
              return [
                ...q,
                {
                  kind: "succession",
                  id: e.id,
                  day: e.day,
                  dead: "",
                  deadText: "",
                  heir,
                  heirText: e.text,
                  polityId: e.actors[0] ?? 0,
                },
              ];
            const out = q.slice();
            out[i] = {
              ...(q[i] as Extract<Moment, { kind: "succession" }>),
              heir,
              heirText: e.text,
            };
            return out;
          });
        } else if (e.type === "peace") {
          // Titles (crown/diplomacy.ts): "X cede terras a Y", "X capitula", "Y submete X"; else "Paz entre …".
          const cede = /cede terras|capitula|submete/i.test(e.title);
          const [a, b] = [e.actors[0] ?? 0, e.actors[1] ?? 0];
          const m: Moment = {
            kind: "peace",
            id: e.id,
            day: e.day,
            title: e.title,
            text: e.text,
            cede,
            sides: [a, b],
            lands: 0,
            to: 0,
          };
          setQueue((q) => [...q, m]);
        } else if (e.type === "heirFollowed") {
          setQueue((q) => [
            ...q,
            {
              kind: "heir",
              id: e.id,
              day: e.day,
              title: e.title,
              text: e.text,
              polityId: e.actors[0] ?? 0,
            },
          ]);
        }
      }),
      // Count the lands a peace hands over (the transfers arrive right after the event).
      bus.on("transfer", (t) => {
        setQueue((q) => {
          const i = q.findIndex((m) => m.kind === "peace" && m.cede && Math.abs(t.day - m.day) <= 2 && m.sides.includes(t.polityId));
          if (i < 0) return q;
          const m = q[i] as Extract<Moment, { kind: "peace" }>;
          const out = q.slice();
          out[i] = { ...m, lands: m.lands + 1, to: t.polityId };
          return out;
        });
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [bus, store]);

  // A moment that waited too long in the queue (fast-forward, a long battle) is old news: drop it
  // instead of replaying a decade of treaties one sheet at a time over the map.
  // (The sheet already on screen is never pulled away.) Stale entries are purged on the next close.
  const showing = useRef("");
  const keyOf = (m: Moment) => `${m.kind}:${m.id}`;
  const fresh = (m: Moment) => keyOf(m) === showing.current || store.data.day - m.day <= STALE_DAYS;

  const pid = store.player;
  const blocked = !!store.battleOpen || !!store.heir || (pid !== 0 && store.data.peaceOffers.some((o) => o.to === pid)) || hud.ended;
  // eslint-disable-next-line react-hooks/refs -- the ref only names the sheet already on screen
  const cur = blocked ? undefined : queue.find(fresh);

  const close = useCallback(() => {
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(
      () => {
        setLeaving(false);
        const done = showing.current;
        const day = store.data.day;
        showing.current = "";
        setQueue((q) => q.filter((m) => `${m.kind}:${m.id}` !== done && day - m.day <= STALE_DAYS));
      },
      prefersReducedMotion() ? 0 : LEAVE_MS,
    );
  }, [leaving, store]);

  // Timed beats of the current moment (sounds) + the auto close.
  const curKey = cur ? `${cur.kind}:${cur.id}` : "";
  const heirReady = cur?.kind === "succession" ? !!cur.heir : true;
  useEffect(() => {
    if (!cur) return;
    showing.current = curKey;
    haptic([14, 50, 14]);
    const ts: number[] = [];
    if (cur.kind === "succession") {
      if (cur.heir) ts.push(window.setTimeout(() => (bus.emit("sfx", { name: "follow" }), haptic([10, 30, 30])), CROWN_AT));
    } else if (cur.kind === "peace") {
      ts.push(window.setTimeout(() => (bus.emit("sfx", { name: "seal" }), haptic(24)), SEAL_AT));
      // The stamp falls on every treaty: "Terras cedidas" or "Paz branca".
      ts.push(window.setTimeout(() => (bus.emit("sfx", { name: "stamp" }), haptic([30, 20, 40])), CEDE_AT));
    } else {
      bus.emit("sfx", { name: "rustle" });
    }
    ts.push(window.setTimeout(close, STAY_MS));
    return () => ts.forEach((t) => window.clearTimeout(t));
    // Keyed by the moment (and the heir arriving a snapshot later), not by every queue change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey, heirReady]);

  // Esc closes it (desktop).
  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cur, close]);

  if (!cur) return null;

  const closeBtn = (
    <button
      type="button"
      className={styles.close}
      aria-label="Fechar"
      onClick={(e) => {
        e.stopPropagation();
        bus.emit("sfx", { name: "close" });
        close();
      }}
    >
      <svg viewBox="-12 -12 24 24" width="14" height="14" aria-hidden>
        <path d="M-6 -6 L6 6 M6 -6 L-6 6" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" />
      </svg>
    </button>
  );

  const fly = (id: PolityId) => {
    const p = hud.polity(id);
    if (p)
      bus.emit("flyTo", {
        lon: p.capitalLon,
        lat: p.capitalLat,
        widthKm: 1400,
      });
  };

  if (cur.kind === "succession") {
    const p = hud.polity(cur.polityId);
    return (
      <aside
        key={curKey}
        className={styles.root}
        data-kind="succession"
        data-leaving={leaving || undefined}
        style={{ pointerEvents: "auto" }}
        aria-label="Sucessão"
        onClick={close}
      >
        <span className={styles.paper} aria-hidden />
        <span className={styles.ribbon} data-tone="mourning">
          Morre o governante
        </span>
        {closeBtn}
        <div className={styles.mourn}>
          <Candle />
          <div className={styles.mournText}>
            <h3 className={styles.dead}>{cur.dead || "O governante"}</h3>
            {cur.deadText && <p className={styles.small}>{cur.deadText}</p>}
          </div>
        </div>
        {cur.heir && (
          <div className={styles.heir}>
            <span className={styles.crown} aria-hidden>
              <CrownGlyph />
            </span>
            <span className={styles.flash} aria-hidden />
            <p className={styles.viva}>
              Viva <strong>{cur.heir}</strong>!
            </p>
            {cur.heirText && <p className={styles.small}>{cur.heirText}</p>}
            {p && (
              <span className={styles.house}>
                <Flag spec={p.flag} size={18} /> {p.name}
              </span>
            )}
          </div>
        )}
        <span className={styles.timer} style={{ animationDuration: `${STAY_MS}ms` }} aria-hidden />
      </aside>
    );
  }

  if (cur.kind === "peace") {
    const [a, b] = cur.sides.map((id) => hud.polity(id));
    const to = cur.to ? hud.polity(cur.to) : undefined;
    const lands = cur.lands;
    // No land changed hands: whatever the terms asked, this is a white peace (title, text and stamp).
    const white = !cur.cede || lands === 0;
    const title = white && cur.cede ? `Paz branca entre ${a?.shortName ?? "os dois"} e ${b?.shortName ?? "o inimigo"}` : cur.title;
    const text = white && cur.cede && cur.text.includes(";") ? `${cur.text.split(";")[0]}, sem que nenhum dos dois cedesse terra.` : cur.text;
    const ours = cur.sides.some((id) => {
      const d = store.accepted.get(id);
      return d !== undefined && Math.abs(d - cur.day) <= 5;
    });
    return (
      <aside
        key={curKey}
        className={styles.root}
        data-kind="peace"
        data-cede={!white || undefined}
        data-leaving={leaving || undefined}
        style={{ pointerEvents: "auto" }}
        aria-label="Paz selada"
        onClick={close}
      >
        <span className={styles.paper} aria-hidden />
        <span className={styles.ribbon} data-tone="peace">
          {ours ? "Proposta aceita" : "Paz selada"}
        </span>
        {closeBtn}
        <div className={styles.treaty}>
          <span className={styles.sideL}>{a && <Flag spec={a.flag} size={34} animated />}</span>
          <span className={styles.sealWrap} aria-hidden>
            <Sprig />
            <WaxSeal />
          </span>
          <span className={styles.sideR}>{b && <Flag spec={b.flag} size={34} animated />}</span>
        </div>
        <h3 className={styles.peaceTitle}>{title}</h3>
        <p className={styles.small}>{text}</p>
        {white ? (
          <>
            <span className={styles.cedeStamp} data-white aria-hidden>
              Paz branca
            </span>
            {cur.cede && <p className={styles.none}>Nenhuma terra estava ocupada: as fronteiras ficam como estão.</p>}
          </>
        ) : (
          <>
            <span className={styles.cedeStamp} aria-hidden>
              Terras cedidas
            </span>
            <button
              type="button"
              className={styles.lands}
              onClick={(e) => {
                e.stopPropagation();
                bus.emit("sfx", { name: "flyTo" });
                fly(cur.to || cur.sides[0]);
              }}
            >
              {`${lands} ${lands === 1 ? "terra passa" : "terras passam"} a ${to?.shortName ?? "quem as ocupava"}`}
              <svg viewBox="-12 -12 24 24" width="12" height="12" aria-hidden>
                <path
                  d="M-9 7 C-4 6 2 1 8 -8 M3 -8 L8 -8 L8 -3"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </>
        )}
        <span className={styles.timer} style={{ animationDuration: `${STAY_MS}ms` }} aria-hidden />
      </aside>
    );
  }

  const p = hud.polity(cur.polityId);
  return (
    <aside
      key={curKey}
      className={styles.root}
      data-kind="heir"
      data-leaving={leaving || undefined}
      style={{ pointerEvents: "auto" }}
      aria-label="A casa segue o herdeiro"
      onClick={close}
    >
      <span className={styles.paper} aria-hidden />
      <span className={styles.ribbon} data-tone="peace">
        Decisão da dinastia
      </span>
      {closeBtn}
      <div className={styles.journey}>
        <svg viewBox="0 0 120 30" className={styles.path} aria-hidden>
          <path d="M6 22 C30 4 52 28 76 12 C90 3 104 8 114 14" fill="none" stroke="#8a6421" strokeWidth={1.6} strokeDasharray="3 4" strokeLinecap="round" />
          <circle cx={114} cy={14} r={3.2} fill="#d4a94a" stroke="#4d360f" strokeWidth={0.8} />
        </svg>
        {p && (
          <span className={styles.newFlag}>
            <Flag spec={p.flag} size={34} animated />
          </span>
        )}
      </div>
      <h3 className={styles.peaceTitle}>{cur.title}</h3>
      <p className={styles.small}>{cur.text}</p>
      <span className={styles.timer} style={{ animationDuration: `${STAY_MS}ms` }} aria-hidden />
    </aside>
  );
}

// ------------------------------------------------------------------------------------ drawings

function Candle() {
  return (
    <svg viewBox="-16 -30 32 48" className={styles.candle} aria-hidden>
      <defs>
        <radialGradient id="cmGlow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffe9a8" stopOpacity="0.9" />
          <stop offset="1" stopColor="#ffb34a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cmWax" x1="0" x2="1">
          <stop offset="0" stopColor="#d9ccb0" />
          <stop offset="0.5" stopColor="#f6efdc" />
          <stop offset="1" stopColor="#bfae8a" />
        </linearGradient>
      </defs>
      <circle className={styles.glow} cy={-16} r={14} fill="url(#cmGlow)" />
      <path className={styles.flame} d="M0 -26 C4 -20 4 -14 0 -10 C-4 -14 -4 -20 0 -26 Z" fill="#ffd36b" stroke="#e0862a" strokeWidth={0.8} />
      <path d="M0 -10 L0 -6" stroke="#2a1a0c" strokeWidth={1} />
      <rect x={-5} y={-6} width={10} height={20} rx={1.5} fill="url(#cmWax)" stroke="#6b5235" strokeWidth={0.7} />
      <path d="M-5 -4 C-3 -2 -4 2 -2.5 4" stroke="#efe5cc" strokeWidth={1.2} fill="none" />
      <path d="M-10 14 L10 14 L8 17 L-8 17 Z" fill="#4d360f" />
    </svg>
  );
}

function CrownGlyph() {
  return (
    <svg viewBox="-20 -14 40 26" width="100%" height="100%">
      <defs>
        <linearGradient id="cmGold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff3c4" />
          <stop offset="0.4" stopColor="#f0cd76" />
          <stop offset="0.7" stopColor="#b98a35" />
          <stop offset="1" stopColor="#f6dc94" />
        </linearGradient>
      </defs>
      <path d="M-16 8 L-18 -6 L-9 1 L0 -11 L9 1 L18 -6 L16 8 Z" fill="url(#cmGold)" stroke="#4d360f" strokeWidth={1.1} strokeLinejoin="round" />
      <rect x={-16} y={8} width={32} height={4} rx={1} fill="url(#cmGold)" stroke="#4d360f" strokeWidth={1} />
      <circle cx={0} cy={-11} r={2} fill="#b8321c" stroke="#4d360f" strokeWidth={0.6} />
      <circle cx={-18} cy={-6} r={1.6} fill="#2c4fb0" stroke="#4d360f" strokeWidth={0.5} />
      <circle cx={18} cy={-6} r={1.6} fill="#2c4fb0" stroke="#4d360f" strokeWidth={0.5} />
      <circle cx={0} cy={10} r={1.4} fill="#2e7d4f" />
    </svg>
  );
}

function Sprig() {
  return (
    <svg viewBox="-30 -14 60 28" className={styles.sprig}>
      <path className={styles.stem} d="M-26 6 C-12 -2 12 -2 26 6" fill="none" stroke="#5d6b2a" strokeWidth={1.3} strokeLinecap="round" />
      {[-20, -12, -4, 4, 12, 20].map((x, i) => (
        <ellipse
          key={x}
          className={styles.leaf}
          style={{ animationDelay: `${0.5 + i * 0.07}s` }}
          cx={x}
          cy={i % 2 ? -1 : 5}
          rx={4.4}
          ry={1.8}
          fill={i % 2 ? "#7d8f3a" : "#93a548"}
          transform={`rotate(${i % 2 ? -28 : 24} ${x} ${i % 2 ? -1 : 5})`}
        />
      ))}
    </svg>
  );
}

function WaxSeal() {
  const pts: string[] = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const r = 13 + Math.sin(i * 3.1) * 1 + Math.cos(i * 1.7) * 0.7;
    pts.push(`${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`);
  }
  return (
    <svg viewBox="-16 -16 32 32" className={styles.wax}>
      <defs>
        <radialGradient id="cmWaxG" cx="0.38" cy="0.32" r="0.8">
          <stop offset="0" stopColor="#e2543a" />
          <stop offset="0.55" stopColor="#a8241a" />
          <stop offset="1" stopColor="#5e0d08" />
        </radialGradient>
      </defs>
      <path d={`M${pts.join(" L")} Z`} fill="url(#cmWaxG)" />
      <circle r={9.5} fill="none" stroke="#5a120a" strokeWidth={0.9} opacity={0.6} />
      {/* the pact: an eight-rayed star of the Lume pressed into the wax */}
      <path d="M0 -7 L1.6 -1.6 L7 0 L1.6 1.6 L0 7 L-1.6 1.6 L-7 0 L-1.6 -1.6 Z" fill="#f6d98a" opacity={0.92} />
      <path d="M0 -4.6 L1 -1 L4.6 0 L1 1 L0 4.6 L-1 1 L-4.6 0 L-1 -1 Z" fill="#f6d98a" opacity={0.55} transform="rotate(45)" />
      <ellipse cx={-5} cy={-6} rx={4} ry={2} fill="#ffd2b8" opacity={0.28} transform="rotate(-30 -5 -6)" />
    </svg>
  );
}
