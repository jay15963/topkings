"use client";
/**
 * Dev-only flag gallery (`?flaggallery=1`, M5): 200 seeded random flags from the real generator,
 * inheritance chains (kin, rebel, colony, union) and the whole procedural symbol catalogue.
 * `&flagseed=XYZ` changes the seed. Never shown in production builds.
 */
import { useMemo } from "react";
import { createRng } from "@/game/core/names";
import { colonyFlag, kinFlag, newFlag, rebelFlag, unionFlag, type FlagEnv } from "@/game/sim/society/flags";
import type { FlagSpec } from "@/game/sim/types";
import Flag from "./Flag";
import { GLYPH_LABEL } from "./glyphShapes";
import { SymbolPaint } from "./heraldry";
import { allSymbols, symbolInfo, SYMBOL_COUNT } from "./symbols";
import styles from "./FlagGallery.module.css";

const ENVS: FlagEnv[] = ["coast", "river", "mountain", "forest", "steppe", "desert", "cold", "lume", "plain"];

function label(f: FlagSpec): string {
  const c = f.charge;
  if (!c) return f.quarters ? "união esquartelada" : "sem carga";
  const n = c.sym !== undefined ? (symbolInfo(c.sym)?.name ?? "?") : GLYPH_LABEL[c.glyph];
  return c.count > 1 ? `${c.count}× ${n}` : n;
}

function tags(f: FlagSpec): string {
  const t: string[] = [f.division];
  if (f.ordinary) t.push(`${f.ordinary.kind}${f.ordinary.line !== "straight" ? `·${f.ordinary.line}` : ""}`);
  if (f.border) t.push(`borda ${f.border.kind}`);
  if (f.arms) t.push(`brasão ${f.arms.shield}${f.arms.crown >= 0 ? " coroado" : ""}`);
  if (f.canton) t.push("cantão");
  if (f.totemic) t.push("totêmico");
  return t.join(" · ");
}

export default function FlagGallery() {
  const seed = typeof window !== "undefined" ? (new URLSearchParams(window.location.search).get("flagseed") ?? "galeria") : "galeria";
  const data = useMemo(() => {
    const rng = createRng(`flags:${seed}`);
    const flags: FlagSpec[] = [];
    for (let i = 0; i < 200; i++) flags.push(newFlag(rng, ENVS[i % ENVS.length], i % 25 === 24));
    const chains: { mother: FlagSpec; kin: FlagSpec; rebel: FlagSpec; colony: FlagSpec; union: FlagSpec }[] = [];
    for (let i = 0; i < 6; i++) {
      const env = ENVS[(i * 2) % ENVS.length];
      const mother = flags[i * 7];
      const other = flags[i * 7 + 3];
      chains.push({
        mother,
        kin: kinFlag(rng, mother, env, false),
        rebel: rebelFlag(rng, mother, env, false),
        colony: colonyFlag(rng, mother, env, false),
        union: unionFlag(rng, [mother, other], false),
      });
    }
    return { flags, chains };
  }, [seed]);

  return (
    <div className={styles.root}>
      <div className={styles.head}>
        <h1 className={styles.title}>Galeria de bandeiras</h1>
        <span className={styles.meta}>
          semente “{seed}” · {SYMBOL_COUNT} símbolos procedurais · só em desenvolvimento (?flaggallery=1&amp;flagseed=…)
        </span>
      </div>

      <h2 className={styles.section}>200 bandeiras do gerador</h2>
      <div className={styles.grid}>
        {data.flags.map((f, i) => (
          <div key={i} className={styles.tile} style={{ animationDelay: `${Math.min(i, 60) * 12}ms` }} title={tags(f)}>
            <Flag spec={f} size={52} title={label(f)} />
            <div className={styles.cap}>{label(f)}</div>
            <div className={styles.tags}>{f.arms ? "brasão" : f.ordinary ? "ordinário" : f.border ? "borda" : f.totemic ? "estandarte" : ""}</div>
          </div>
        ))}
      </div>

      <h2 className={styles.section}>Herança: mãe → parente · rebelde · colônia · união</h2>
      {data.chains.map((c, i) => (
        <div key={i} className={styles.chain}>
          <Flag spec={c.mother} size={46} animated />
          <span className={styles.arrow}>→</span>
          <Flag spec={c.kin} size={46} title="parente" />
          <Flag spec={c.rebel} size={46} title="rebelde" />
          <Flag spec={c.colony} size={46} title="colônia" />
          <Flag spec={c.union} size={46} title="união" />
        </div>
      ))}

      <h2 className={styles.section}>Catálogo de símbolos ({SYMBOL_COUNT})</h2>
      <div className={styles.symGrid}>
        {allSymbols().map((s) => (
          <div key={s.id} className={styles.sym} title={`#${s.id} ${s.family} · ${s.env.join(", ")}`}>
            <svg width={44} height={44} viewBox="-11 -11 22 22">
              <SymbolPaint sym={s.id} fill="rgb(226,178,64)" />
            </svg>
            {s.name}
          </div>
        ))}
      </div>
    </div>
  );
}
