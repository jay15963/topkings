"use client";
/**
 * ui-silence (M3, GDD §0 "cinemática completa do Silêncio, Desmandato e Juízo"): the beats after the
 * gold-to-sepia sweep. 1) the Lacuna closes (a gold iris shrinking to a seam), 2) Desmandato: the
 * sacred realms lose the Mandato one by one (gold struck to ash), 3) Juízo: the dynasty is judged
 * (Legado × oath) on an illuminated verdict. From the verdict: the Legado folio or the Livro do Silêncio.
 */
import { useEffect, useMemo, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import type { LegacyScore } from "@/game/sim/types";
import type { OathChoice } from "@/game/sim/crownTypes";
import { fmtInt } from "../simHud";
import { prefersReducedMotion } from "../hudStore";
import styles from "./Silence.module.css";

export type Beat = "lacuna" | "desmandato" | "juizo";

export interface SacredRealm {
  id: number;
  name: string;
  color: string;
  divine: boolean;
}

/** Realms that reigned under a Nume (kingdoms/empires with one), the player's divine realm first. */
export function sacredRealms(sim: SimClient, playerPolity: number, playerDivine: boolean): SacredRealm[] {
  const ps = sim.latest?.polities ?? [];
  const out: SacredRealm[] = [];
  for (const p of ps) {
    const mine = p.id === playerPolity;
    if (!(mine && playerDivine) && !(p.numeId && (p.stage === "kingdom" || p.stage === "empire"))) continue;
    out.push({ id: p.id, name: p.name, color: `rgb(${p.color[0]},${p.color[1]},${p.color[2]})`, divine: mine && playerDivine });
  }
  out.sort((a, b) => Number(b.divine) - Number(a.divine) || (ps.find((p) => p.id === b.id)?.pop ?? 0) - (ps.find((p) => p.id === a.id)?.pop ?? 0));
  return out.slice(0, 7);
}

const OATH_MUL: Record<OathChoice, number> = { lembrar: 1.15, aceitar: 1, amaldicoar: 0.9 };
const OATH_LINE: Record<OathChoice, string> = {
  lembrar: "Jurou lembrar: a memória pesa a favor.",
  aceitar: "Aceitou o Silêncio em paz.",
  amaldicoar: "Amaldiçoou o Silêncio: o juízo é severo.",
};

export interface Verdict {
  score: number;
  title: string;
  text: string;
  tier: 0 | 1 | 2 | 3;
}

export function judge(score: LegacyScore | null, oath: OathChoice | null | undefined): Verdict {
  const base = score ? score.total : 0;
  const s = Math.round(base * (oath ? OATH_MUL[oath] : 1) + (score ? score.memoria * 0.5 : 0));
  if (s >= 120000) return { score: s, tier: 3, title: "Gravada nas estrelas", text: "Quando o mundo voltar a falar, começará por este nome." };
  if (s >= 60000) return { score: s, tier: 2, title: "Cantada", text: "Os Rascunhos guardarão seus feitos como canção." };
  if (s >= 20000) return { score: s, tier: 1, title: "Lembrada", text: "Algumas pedras ainda dirão quem as ergueu." };
  return { score: s, tier: 0, title: "Esquecida", text: "O Silêncio a cobriu como a areia cobre a trilha." };
}

export interface SilenceCinematicProps {
  bus: Bus;
  houseName: string;
  realms: SacredRealm[];
  score: LegacyScore | null;
  oath: OathChoice | null | undefined;
  onLegacy: () => void;
  onBook: () => void;
}

const LACUNA_MS = 4200;
const REALM_MS = 900;

export default function SilenceCinematic({ bus, houseName, realms, score, oath, onLegacy, onBook }: SilenceCinematicProps) {
  const reduced = useMemo(() => prefersReducedMotion(), []);
  const [beat, setBeat] = useState<Beat>("lacuna");
  const [struck, setStruck] = useState(0);
  const verdict = useMemo(() => judge(score, oath), [score, oath]);

  useEffect(() => {
    bus.emit("sfx", { name: "lacuna" });
    const t = window.setTimeout(() => setBeat("desmandato"), reduced ? 600 : LACUNA_MS);
    return () => window.clearTimeout(t);
  }, [bus, reduced]);

  useEffect(() => {
    if (beat !== "desmandato") return;
    const n = realms.length;
    const timers: number[] = [];
    for (let i = 0; i < n; i++)
      timers.push(
        window.setTimeout(() => {
          setStruck(i + 1);
          bus.emit("sfx", { name: "lumeFade" });
        }, 900 + i * REALM_MS),
      );
    timers.push(
      window.setTimeout(() => {
        setBeat("juizo");
        bus.emit("sfx", { name: "seal" });
      }, 900 + n * REALM_MS + (n ? 1600 : 2400)),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [beat, realms, bus]);

  return (
    <div className={styles.cine} role="dialog" data-autopause aria-modal="true" aria-label="O Silêncio" style={{ pointerEvents: "auto" }}>
      <span className={styles.sepia} aria-hidden />
      {beat === "lacuna" && (
        <div className={styles.lacuna}>
          <svg viewBox="-100 -100 200 200" className={styles.iris} aria-hidden>
            <defs>
              <radialGradient id="silGold" r="0.6">
                <stop offset="0" stopColor="#fff3c4" />
                <stop offset="0.5" stopColor="#f2c25a" />
                <stop offset="1" stopColor="#8a5a14" stopOpacity="0" />
              </radialGradient>
            </defs>
            <ellipse className={styles.irisGlow} cx="0" cy="0" rx="80" ry="34" fill="url(#silGold)" />
            <ellipse className={styles.irisRing} cx="0" cy="0" rx="70" ry="26" fill="none" stroke="#f6d98a" strokeWidth="2.4" />
          </svg>
          <p className={styles.caption}>A Lacuna se fecha.</p>
          <p className={styles.small}>O ouro do céu se apaga; o mundo perde a cor.</p>
        </div>
      )}
      {beat === "desmandato" && (
        <div className={styles.panel}>
          <p className={styles.kicker}>Ano 0</p>
          <h2 className={styles.big}>Desmandato</h2>
          <p className={styles.small}>Os Numes calam. Nenhum trono fala mais em nome deles.</p>
          {realms.length === 0 ? (
            <p className={styles.small}>Nenhum reino reinava pelo Mandato: o céu não tinha a quem renegar.</p>
          ) : (
            <ul className={styles.realms}>
              {realms.map((r, i) => (
                <li key={r.id} className={`${styles.realm} ${i < struck ? styles.realmStruck : ""}`} style={{ animationDelay: `${i * 0.12}s` }}>
                  <span className={styles.realmDot} style={{ background: r.color }} aria-hidden />
                  <span className={styles.realmName}>{r.name}</span>
                  <span className={styles.realmTag}>{i < struck ? "perde o Mandato" : r.divine ? "Rei-Nume" : "sob o Mandato"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {beat === "juizo" && (
        <div className={`${styles.panel} ${styles.verdict}`}>
          <p className={styles.kicker}>Juízo</p>
          <h2 className={styles.big}>{houseName || "A linhagem"}</h2>
          <div className={`${styles.seal} ${styles[`tier${verdict.tier}`]}`} aria-hidden>
            <svg viewBox="-50 -50 100 100">
              <circle r="44" fill="#7a1d12" stroke="#3a0a04" strokeWidth="3" />
              <circle r="36" fill="none" stroke="#f6d98a" strokeWidth="1.4" strokeDasharray="3 3" />
              <path d="M0 -26 L6 -8 L25 -8 L10 4 L16 22 L0 11 L-16 22 L-10 4 L-25 -8 L-6 -8 Z" fill="#f6d98a" />
            </svg>
          </div>
          <p className={styles.verdictTitle}>{verdict.title}</p>
          <p className={styles.small}>{verdict.text}</p>
          <p className={styles.small}>
            Legado {fmtInt(score?.total ?? 0)} · Memória {fmtInt(score?.memoria ?? 0)}
            {oath ? ` · ${OATH_LINE[oath]}` : " · Nenhum juramento."}
          </p>
          <p className={styles.verdictScore}>{fmtInt(verdict.score)}</p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={onLegacy}>
              Ver o Legado
            </button>
            <button type="button" className={styles.primary} onClick={onBook}>
              Abrir o Livro do Silêncio
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
