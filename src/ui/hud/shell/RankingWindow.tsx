"use client";

/**
 * M5 Ranking de potências window (GDD §6c, Victoria 3 style): every realm by score, grouped in gold
 * (1–10, grandes potências), silver (11–32) and bronze (33+). Undiscovered realms show "?" and
 * "Desconhecida". Clicking a known realm flies there and opens its card (civSelect).
 * Until sim-diplo sends `ranking`, a provisional order by population and area is shown.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Bus } from "@/game/core/bus";
import type { PolityId } from "@/game/sim/types";
import Flag from "../flags/Flag";
import { attachSimHud, useSimWorld } from "../simHud";
import { attachCrown, useCrownData } from "../crown/crownStore";
import { attachShell, tierOf, useShell, type RankEntry, type RankTier } from "./shellStore";
import styles from "./Shell.module.css";

const TIER_HEAD: Record<RankTier, string> = {
  gold: "Ouro · grandes potências",
  silver: "Prata · potências",
  bronze: "Bronze · reinos menores",
};

type Filter = "all" | RankTier;

function fmtScore(n: number): string {
  return Math.round(n).toLocaleString("pt-BR");
}

export default function RankingWindow({ bus }: { bus: Bus }) {
  const shell = useMemo(() => attachShell(bus), [bus]);
  const hud = useMemo(() => attachSimHud(bus), [bus]);
  const crown = useMemo(() => attachCrown(bus), [bus]);
  useShell(shell);
  useSimWorld(hud);
  useCrownData(crown);
  const [filter, setFilter] = useState<Filter>("all");
  const open = shell.window === "ranking" || (shell.window === "diplomacy" && !shell.hasOwner("diplomacy"));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        bus.emit("sfx", { name: "close" });
        shell.close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, bus, shell]);

  if (!open) return null;
  const player = crown.player;
  let rows: RankEntry[] = shell.ranking;
  const provisional = rows.length === 0;
  if (provisional) {
    rows = [...hud.polities]
      .map((p) => ({ id: p.id, score: p.pop / 1000 + p.area / 50, rank: 0, tier: "bronze" as RankTier, known: shell.knows(p.id, player) }))
      .sort((a, b) => b.score - a.score)
      .map((r, i) => ({ ...r, rank: i + 1, tier: tierOf(i + 1) }));
  }
  const diplomacyFallback = shell.window === "diplomacy";
  // Diplomacy fallback (no diplomacy window mounted): only the realms the player knows.
  if (diplomacyFallback) rows = rows.filter((r) => r.id !== player && r.known && shell.knows(r.id, player));
  const shown = filter === "all" ? rows : rows.filter((r) => r.tier === filter);

  return (
    <section className={styles.window} aria-label={diplomacyFallback ? "Diplomacia" : "Ranking de potências"}>
      <header className={styles.winHead}>
        <svg viewBox="-12 -12 24 24" width="26" height="26" aria-hidden>
          <path d="M0 -10 L2.6 -4.6 L8.5 -3.8 L4.2 0.3 L5.3 6.2 L0 3.4 L-5.3 6.2 L-4.2 0.3 L-8.5 -3.8 L-2.6 -4.6 Z" fill="#f2c84b" stroke="#8a6421" strokeWidth={1} />
        </svg>
        <div style={{ flex: 1 }}>
          <h2 className={styles.winTitle}>{diplomacyFallback ? "Diplomacia · reinos conhecidos" : "Ranking de potências"}</h2>
          <div className={styles.winSub}>
            {provisional
              ? "Ordem provisória por população e área: a pontuação sai no começo do mês."
              : "Exército, marinha, Ideias, padrão de vida, área, população e economia."}
          </div>
        </div>
        <button
          type="button"
          className={styles.closeBtn}
          aria-label="Fechar (Esc)"
          onClick={() => {
            bus.emit("sfx", { name: "close" });
            shell.close();
          }}
        >
          ✕
        </button>
      </header>
      <div className={styles.rankTabs} role="group" aria-label="Faixa">
        {(["all", "gold", "silver", "bronze"] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            className={styles.rankTab}
            aria-pressed={filter === f}
            onClick={() => {
              bus.emit("sfx", { name: "tick" });
              setFilter(f);
            }}
          >
            {f === "all" ? "Todos" : f === "gold" ? "Ouro" : f === "silver" ? "Prata" : "Bronze"}
          </button>
        ))}
      </div>
      <ol className={styles.rankList}>
        {shown.length === 0 && <li className={styles.empty}>Nenhum reino nesta faixa.</li>}
        {shown.map((r, i) => {
          const head = filter === "all" && (i === 0 || shown[i - 1].tier !== r.tier) ? r.tier : null;
          const p = hud.polity(r.id);
          const known = r.id === player || (r.known && shell.knows(r.id, player));
          return (
            <RankRow
              key={r.id}
              head={head}
              r={r}
              me={r.id === player}
              known={known && !!p}
              name={known && p ? p.name : "Desconhecida"}
              flag={known && p ? <Flag spec={p.flag} size={26} /> : <span className={styles.unknownFlag}>?</span>}
              delay={Math.min(i, 20) * 18}
              onPick={() => {
                if (!known || !p) return;
                bus.emit("sfx", { name: "flyTo" });
                bus.emit("flyTo", { lon: p.capitalLon, lat: p.capitalLat, widthKm: 2200 });
                bus.emit("civSelect", { polityId: r.id as PolityId });
              }}
            />
          );
        })}
      </ol>
    </section>
  );
}

function RankRow({
  head,
  r,
  me,
  known,
  name,
  flag,
  delay,
  onPick,
}: {
  head: RankTier | null;
  r: RankEntry;
  me: boolean;
  known: boolean;
  name: string;
  flag: ReactNode;
  delay: number;
  onPick: () => void;
}) {
  return (
    <>
      {head && <li className={styles.tierHead}>{TIER_HEAD[head]}</li>}
      <li
        className={styles.rankRow}
        data-me={me || undefined}
        data-unknown={!known || undefined}
        style={{ animationDelay: `${delay}ms` }}
        onClick={onPick}
        title={known ? `${name}: ${fmtScore(r.score)} pontos` : "Reino ainda não descoberto"}
      >
        <span className={styles.rankPos} data-tier={r.tier}>
          {r.rank}
        </span>
        <span className={styles.rankRowFlag}>{flag}</span>
        <span className={styles.rankName}>{name}</span>
        <span className={styles.rankScore}>{known ? fmtScore(r.score) : "—"}</span>
      </li>
    </>
  );
}
