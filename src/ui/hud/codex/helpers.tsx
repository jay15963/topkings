"use client";
/**
 * Ready-made tooltip wrappers for things every window shows: goods, deposits, buildings,
 * Ideas and the top-bar resources. Use them instead of hand-writing <Tip term="bem-…">.
 *
 *   <GoodTip good={goodId}>…</GoodTip>          entry "bem-<key>"
 *   <DepositTip good={goodId} amount={…}>…</DepositTip>
 *   <BuildingTip building={id}>…</BuildingTip>  entry "obra-<key>"
 *   <IdeaTip idea={index}>…</IdeaTip>           entry "ideia-<key>"
 *   <ResourceTip resource="riqueza" value="1,2 mil" delta="+40/mês">…</ResourceTip>
 */
import type { ReactNode } from "react";
import { GOODS_UI } from "@/ui/hud/economy/meta";
import { buildingEntryId, goodEntryId, ideaEntryId, getEntry, tipSummary } from "./entries";
import { RichText, Tip } from "./Tip";
import styles from "./helpers.module.css";

export function GoodTip({ good, children }: { good: number; children: ReactNode }): ReactNode {
  const id = goodEntryId(good);
  return id ? <Tip term={id}>{children}</Tip> : <>{children}</>;
}

export function BuildingTip({ building, children }: { building: number; children: ReactNode }): ReactNode {
  const id = buildingEntryId(building);
  return id ? <Tip term={id}>{children}</Tip> : <>{children}</>;
}

export function IdeaTip({ idea, children }: { idea: number; children: ReactNode }): ReactNode {
  const id = ideaEntryId(idea);
  return id ? <Tip term={id}>{children}</Tip> : <>{children}</>;
}

/** A deposit on the map or in a list: "Jazida de Cobre" + what the good is for. */
export function DepositTip({
  good,
  amount,
  depleting,
  children,
}: {
  good: number;
  /** Optional remaining size / output line, already formatted. */
  amount?: string;
  depleting?: boolean;
  children: ReactNode;
}): ReactNode {
  const g = GOODS_UI[good];
  const id = goodEntryId(good);
  const e = id ? getEntry(id) : undefined;
  if (!g) return <>{children}</>;
  return (
    <Tip
      title={`Jazida de ${g.name}`}
      content={
        <span className={styles.stack}>
          <span>
            <RichText text={e ? tipSummary(e) : g.name} />
          </span>
          {amount ? <span className={styles.row}>{amount}</span> : null}
          {depleting ? <span className={styles.warn}>Esta mina se esgota com o uso.</span> : null}
          <span className={styles.more}>
            <RichText text={`Uma construção de Extração no [[lotes|lote]] da cidade aproveita a [[recursos|jazida]]. Veja [[${id}|${g.name}]].`} />
          </span>
        </span>
      }
    >
      {children}
    </Tip>
  );
}

export type ResourceKey = "comida" | "riqueza" | "mao-de-obra" | "autoridade" | "lume" | "fe" | "tesouro" | "pesquisa";

const RESOURCE_ENTRY: Record<ResourceKey, string> = {
  comida: "celeiro",
  riqueza: "riqueza",
  "mao-de-obra": "mao-de-obra",
  autoridade: "autoridade",
  lume: "lume",
  fe: "fe",
  tesouro: "tesouro",
  pesquisa: "pesquisa",
};

/** Top-bar / card resource with the encyclopedia summary plus the live value and monthly change. */
export function ResourceTip({
  resource,
  value,
  delta,
  lines,
  children,
}: {
  resource: ResourceKey;
  value?: string;
  delta?: string;
  /** Extra breakdown lines (may use [[id]] links). */
  lines?: string[];
  children: ReactNode;
}): ReactNode {
  const id = RESOURCE_ENTRY[resource];
  const e = getEntry(id);
  if (!e) return <>{children}</>;
  if (!value && !delta && !lines?.length) return <Tip term={id}>{children}</Tip>;
  const neg = delta?.trim().startsWith("−") || delta?.trim().startsWith("-");
  return (
    <Tip
      term={id}
      content={
        <span className={styles.stack}>
          {value || delta ? (
            <span className={styles.figure}>
              {value ? <span className={styles.value}>{value}</span> : null}
              {delta ? (
                <span className={styles.delta} data-neg={neg ? "" : undefined}>
                  {delta}
                </span>
              ) : null}
            </span>
          ) : null}
          <span>
            <RichText text={tipSummary(e)} />
          </span>
          {lines?.map((l, i) => (
            <span key={i} className={styles.row}>
              <RichText text={l} />
            </span>
          ))}
        </span>
      }
    >
      {children}
    </Tip>
  );
}
