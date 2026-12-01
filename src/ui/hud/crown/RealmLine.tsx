"use client";

/**
 * The realm's numbers on the TopBar plate (docs/M2-SPEC.md §9.2, GDD §2 layout): phone shows four —
 * Riqueza · Grão · Lume · Autoridade —, wide screens (≥ 1200 px) add Mão de obra (always in the realm
 * card). Each number flickers gold when it changes (re-keyed on its shown text).
 */
import type { RealmEconomy } from "@/game/sim/types";
import { fmtK } from "./format";
import styles from "./RealmLine.module.css";

function N({ label, value, wide, warn }: { label: string; value: string; wide?: boolean; warn?: boolean }) {
  return (
    <span className={styles.item} data-wide={wide || undefined} data-warn={warn || undefined}>
      <span className={styles.label}>{label}</span>
      <span className={styles.value} key={value}>
        {value}
      </span>
    </span>
  );
}

export default function RealmLine({ realm }: { realm: RealmEconomy }) {
  return (
    <span className={styles.root}>
      <N label="Riqueza" value={fmtK(realm.riqueza)} warn={realm.riqueza < 0 || realm.riquezaNet < 0} />
      <N label="Grão" value={fmtK(realm.comida)} warn={realm.comida < 0} />
      <N label="Mão de obra" value={fmtK(realm.maoDeObra)} wide />
      <N label="Lume" value={fmtK(realm.lume)} />
      <N label="Autoridade" value={`${Math.round(realm.autoridade)}%`} warn={realm.autoridade < 25} />
    </span>
  );
}
