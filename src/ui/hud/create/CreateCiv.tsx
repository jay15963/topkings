"use client";
/**
 * M5 Passada B "Criar civilização" (create-civ, docs/M5-SPEC.md): an illuminated charter opened from
 * the title screen. Left: the banner as it will fly (and the totemic standard it is carried as until
 * ~1500 a.S.), the realm's names and colour. Right: the herald's tabs — Campo (division + tinctures),
 * Símbolo (search over the 630 procedural symbols, tincture, count), Peças (ordinary, border),
 * Brasão (escutcheon, crown, laurel) and Reino (names, colour, start place). "Sortear" rolls the
 * real flag generator. "Fundar" stores the identity (civStore) and starts the world; the onboarding
 * then sends the `customCiv` order with the chosen band.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createRng } from "@/game/core/names";
import { newFlag, type FlagEnv } from "@/game/sim/society/flags";
import { createRootLanguage, ethnicForms, word } from "@/game/sim/society/lang";
import { FLAG_DIVISIONS, FLAG_TINCTURES, type FlagArms, type FlagBorder, type FlagDivision, type FlagOrdinary, type FlagSpec } from "@/game/sim/types";
import type { CustomCivSpec } from "@/game/sim/crownTypes";
import { cleanCivName } from "@/game/sim/crown/customCiv";
import Flag, { tinctureCss } from "../flags/Flag";
import { SymbolPaint } from "../flags/heraldry";
import { flagFieldCount, isFlagAcceptable } from "../flags/filter";
import { allSymbols, crownSymbols, symbolInfo, SYMBOL_FAMILIES, type SymFamily } from "../flags/symbols";
import { setPendingCiv, type StartPlace } from "./civStore";
import styles from "./CreateCiv.module.css";

export type CreateSfx = "open" | "close" | "tick" | "rustle" | "seal" | "lumeGain" | "orderGiven";

export interface CreateCivProps {
  onClose: () => void;
  /** Stored: start the world (title flow). */
  onDone: () => void;
  sfx?: (name: CreateSfx) => void;
}

type Tab = "campo" | "simbolo" | "pecas" | "brasao" | "reino";

const TABS: { id: Tab; label: string }[] = [
  { id: "campo", label: "Campo" },
  { id: "simbolo", label: "Símbolo" },
  { id: "pecas", label: "Peças" },
  { id: "brasao", label: "Brasão" },
  { id: "reino", label: "Reino" },
];

const DIVISION_LABEL: Record<FlagDivision, string> = {
  plain: "Liso",
  perPale: "Partido",
  perFess: "Cortado",
  perBend: "Fendido",
  perBendSinister: "Talhado",
  perChevron: "Em asna",
  perSaltire: "Em aspa",
  quarterly: "Esquartelado",
  tiercedPale: "Terciado em pala",
  tiercedFess: "Terciado em faixa",
  chief: "Chefe",
  base: "Campanha",
  bordure: "Bordadura",
  gyronny: "Gironado",
  wavy: "Ondado",
};

const FAMILY_LABEL: Record<SymFamily, string> = {
  fera: "Feras",
  ave: "Aves",
  mar: "Mar",
  planta: "Plantas",
  arvore: "Árvores",
  astro: "Astros",
  ferramenta: "Ferramentas",
  arma: "Armas",
  edificio: "Edifícios",
  coroa: "Coroas",
  geometrico: "Geométricos",
  no: "Nós",
  onda: "Ondas",
  montanha: "Montanhas",
  cena: "Cenas",
};

const ORDINARY_LABEL: Record<FlagOrdinary["kind"], string> = {
  pale: "Pala",
  fess: "Faixa",
  bend: "Banda",
  bendSinister: "Barra",
  chevron: "Asna",
  twoBars: "Duas faixas",
  twoPales: "Duas palas",
  orle: "Orla",
  pile: "Pirâmide",
};
const LINE_LABEL: Record<FlagOrdinary["line"], string> = { straight: "Reta", wavy: "Ondada", indented: "Dentada", embattled: "Ameada" };
const BORDER_LABEL: Record<FlagBorder["kind"], string> = { plain: "Lisa", indented: "Dentada", compony: "Componada", bezants: "Besantes", engrailed: "Engrelada" };
const SHIELD_LABEL: Record<FlagArms["shield"], string> = {
  heater: "Clássico",
  round: "Redondo",
  iberian: "Ibérico",
  kite: "Amendoado",
  oval: "Oval",
  lozenge: "Losango",
  french: "Francês",
};
const POSITION_LABEL = { center: "Centro", chief: "Chefe", hoist: "Haste", fly: "Batente", canton: "Cantão" } as const;

const ENVS: FlagEnv[] = ["coast", "river", "mountain", "forest", "steppe", "desert", "cold", "lume", "plain"];
const PAGE = 96;

function freshSeed(): string {
  // UI only (never the simulation): a new roll each press.
  return `civ:${Date.now().toString(36)}:${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function rollFlag(seed: string): FlagSpec {
  const rng = createRng(seed);
  const f = newFlag(rng, rng.pick(ENVS), false);
  delete f.canton;
  delete f.quarters;
  return f;
}

function rollWord(seed: string, key: string): string {
  const rng = createRng(seed);
  const L = createRootLanguage(1, rng.int(1, 0x7fffffff), 0);
  const w = word(L, key);
  return w.charAt(0).toUpperCase() + w.slice(1);
}

function clone(f: FlagSpec): FlagSpec {
  return JSON.parse(JSON.stringify(f)) as FlagSpec;
}

function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/** Same cleaning as the sim (crown/customCiv.ts): "" input keeps the generated name. */
function nameOk(s: string): boolean {
  const t = s.trim();
  return t === "" || cleanCivName(t) !== "";
}

export default function CreateCiv({ onClose, onDone, sfx }: CreateCivProps) {
  const [seed0] = useState(freshSeed);
  const [flag, setFlag] = useState<FlagSpec>(() => rollFlag(seed0));
  const [tab, setTab] = useState<Tab>("campo");
  const [realm, setRealm] = useState(() => rollWord(seed0, "realm"));
  const [house, setHouse] = useState(() => rollWord(seed0 + "h", "house"));
  const [culture, setCulture] = useState(() => rollWord(seed0 + "c", "ethnonym"));
  const [hue, setHue] = useState(() => createRng(seed0).int(0, 359));
  const [place, setPlace] = useState<StartPlace>("map");
  const [rollKey, setRollKey] = useState(0);
  const [leaving, setLeaving] = useState(false);

  // The parent passes a fresh callback each render: keep the latest in a ref (stable `play`).
  const sfxRef = useRef(sfx);
  useEffect(() => {
    sfxRef.current = sfx;
  }, [sfx]);
  const play = useCallback((n: CreateSfx) => sfxRef.current?.(n), []);
  useEffect(() => play("open"), [play]);

  const edit = useCallback(
    (fn: (f: FlagSpec) => void, sound: CreateSfx = "tick") => {
      setFlag((prev) => {
        const f = clone(prev);
        fn(f);
        f.v = 2;
        return f;
      });
      play(sound);
    },
    [play],
  );

  const reroll = useCallback(() => {
    setFlag(rollFlag(freshSeed()));
    setRollKey((k) => k + 1);
    play("rustle");
  }, [play]);

  const rollAll = useCallback(() => {
    const s = freshSeed();
    setFlag(rollFlag(s));
    setRealm(rollWord(s, "realm"));
    setHouse(rollWord(s + "h", "house"));
    setCulture(rollWord(s + "c", "ethnonym"));
    setHue(createRng(s).int(0, 359));
    setRollKey((k) => k + 1);
    play("lumeGain");
  }, [play]);

  const ok = isFlagAcceptable(flag);
  const namesOk = nameOk(realm) && nameOk(house) && nameOk(culture);
  const forms = culture.trim() ? ethnicForms(culture.trim()) : null;

  const found = useCallback(() => {
    if (!ok || !namesOk || leaving) return;
    const civ: CustomCivSpec = { realmName: cleanCivName(realm), houseName: cleanCivName(house), cultureName: cleanCivName(culture), hue, flag: clone(flag) };
    setPendingCiv({ civ, place });
    play("seal");
    setLeaving(true);
    window.setTimeout(onDone, 650);
  }, [ok, namesOk, leaving, realm, house, culture, hue, flag, place, play, onDone]);

  const close = useCallback(() => {
    play("close");
    onClose();
  }, [play, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);

  const realmCss = `oklch(0.62 0.15 ${hue})`;

  return (
    <div className={styles.backdrop} data-leaving={leaving || undefined} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Criar civilização">
      <div className={styles.sheet} style={{ "--realm": realmCss } as CSSProperties}>
        <span className={styles.paper} aria-hidden />
        <header className={styles.head}>
          <h2>Criar civilização</h2>
          <p>Desenhe o estandarte, dê nome ao seu povo e escolha onde ele acende o primeiro fogo.</p>
          <button type="button" className={styles.x} onClick={close} aria-label="Voltar">
            ×
          </button>
        </header>

        <div className={styles.body}>
          {/* ---------------------------------------------------------------- preview */}
          <aside className={styles.preview}>
            <div className={styles.stage}>
              <div className={styles.glow} aria-hidden />
              <div className={styles.bigFlag} key={rollKey}>
                <Flag spec={flag} size={150} animated title="Bandeira do reino" />
              </div>
              <div className={styles.standard} title="Até ~1500 a.S. a bandeira é levada como estandarte totêmico">
                <Flag spec={{ ...flag, totemic: true }} size={74} animated />
                <span>estandarte</span>
              </div>
            </div>
            {!ok && <p className={styles.warn}>Esta combinação não pode ser usada (ilegível ou parecida com um símbolo real). Mude cores ou o símbolo.</p>}
            <div className={styles.titles}>
              <strong style={{ color: realmCss }}>{realm.trim() || "—"}</strong>
              <span>{house.trim() ? `Casa ${house.trim()}` : "Casa a escolher na cerimônia"}</span>
              {forms && (
                <span className={styles.people}>
                  {forms.people} · língua {forms.language}
                </span>
              )}
            </div>
            <div className={styles.rolls}>
              <button type="button" className={styles.ghost} onClick={reroll}>
                <Dice /> Sortear bandeira
              </button>
              <button type="button" className={styles.ghost} onClick={rollAll}>
                <Dice /> Sortear tudo
              </button>
            </div>
          </aside>

          {/* ---------------------------------------------------------------- editor */}
          <section className={styles.editor}>
            <nav className={styles.tabs}>
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  data-on={tab === t.id || undefined}
                  onClick={() => {
                    setTab(t.id);
                    play("rustle");
                  }}
                >
                  {t.label}
                </button>
              ))}
            </nav>
            <div className={styles.pane} key={tab}>
              {tab === "campo" && <FieldTab flag={flag} edit={edit} />}
              {tab === "simbolo" && <SymbolTab flag={flag} edit={edit} />}
              {tab === "pecas" && <PiecesTab flag={flag} edit={edit} />}
              {tab === "brasao" && <ArmsTab flag={flag} edit={edit} />}
              {tab === "reino" && (
                <RealmTab
                  realm={realm}
                  house={house}
                  culture={culture}
                  hue={hue}
                  place={place}
                  setRealm={setRealm}
                  setHouse={setHouse}
                  setCulture={setCulture}
                  setHue={setHue}
                  setPlace={(p) => {
                    setPlace(p);
                    play("tick");
                  }}
                  roll={(k) => {
                    const s = freshSeed();
                    if (k === "realm") setRealm(rollWord(s, "realm"));
                    if (k === "house") setHouse(rollWord(s, "house"));
                    if (k === "culture") setCulture(rollWord(s, "ethnonym"));
                    play("rustle");
                  }}
                />
              )}
            </div>
          </section>
        </div>

        <footer className={styles.foot}>
          <span className={styles.footHint}>
            {place === "map" ? "Depois você toca num acampamento no mapa para ser o seu povo." : "O lugar de início será sorteado entre os bandos mais férteis."}
          </span>
          <button type="button" className={styles.ghost} onClick={close}>
            Voltar
          </button>
          <button type="button" className={styles.primary} onClick={found} disabled={!ok || !namesOk}>
            <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
              <path d="M0 -10 L2.2 -2.6 L10 0 L2.2 2.6 L0 10 L-2.2 2.6 L-10 0 L-2.2 -2.6 Z" fill="currentColor" />
            </svg>
            Fundar civilização
          </button>
        </footer>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------- pieces

type Edit = (fn: (f: FlagSpec) => void, sound?: CreateSfx) => void;

function Dice() {
  return (
    <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
      <rect x={-8} y={-8} width={16} height={16} rx={3.5} fill="none" stroke="currentColor" strokeWidth={1.8} />
      <circle cx={-3.5} cy={-3.5} r={1.6} fill="currentColor" />
      <circle cx={3.5} cy={3.5} r={1.6} fill="currentColor" />
      <circle r={1.6} fill="currentColor" />
    </svg>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={styles.group}>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

function Swatches({ value, onPick, exclude }: { value: number; onPick: (t: number) => void; exclude?: number }) {
  return (
    <div className={styles.swatches}>
      {FLAG_TINCTURES.map((t, i) => (
        <button
          key={t.id}
          type="button"
          title={t.label}
          aria-label={t.label}
          data-on={value === i || undefined}
          data-metal={t.metal || undefined}
          disabled={exclude === i}
          style={{ background: tinctureCss(i) }}
          onClick={() => onPick(i)}
        />
      ))}
    </div>
  );
}

function Chips<T extends string>({ items, value, label, onPick, none }: { items: readonly T[]; value: T | null; label: Record<T, string>; onPick: (v: T | null) => void; none?: string }) {
  return (
    <div className={styles.chips}>
      {none && (
        <button type="button" data-on={value === null || undefined} onClick={() => onPick(null)}>
          {none}
        </button>
      )}
      {items.map((k) => (
        <button key={k} type="button" data-on={value === k || undefined} onClick={() => onPick(k)}>
          {label[k]}
        </button>
      ))}
    </div>
  );
}

function FieldTab({ flag, edit }: { flag: FlagSpec; edit: Edit }) {
  const n = Math.max(1, flagFieldCount(flag.division));
  return (
    <>
      <Group title="Divisão do campo">
        <div className={styles.divisions}>
          {FLAG_DIVISIONS.map((d, i) => {
            const preview: FlagSpec = { division: d, tinctures: flag.tinctures.length >= 3 ? flag.tinctures.slice(0, 3) : [...flag.tinctures, flag.tinctures[0] === 0 ? 3 : 0, 2].slice(0, 3), charge: null, totemic: false, v: 2 };
            return (
              <button
                key={d}
                type="button"
                className={styles.division}
                data-on={flag.division === d || undefined}
                style={{ animationDelay: `${i * 0.02}s` }}
                onClick={() =>
                  edit((f) => {
                    f.division = d;
                    const need = Math.max(2, flagFieldCount(d));
                    while (f.tinctures.length < need) f.tinctures.push(f.tinctures.includes(0) ? (f.tinctures.includes(3) ? 4 : 3) : 0);
                  })
                }
              >
                <FlatField spec={preview} />
                <span>{DIVISION_LABEL[d]}</span>
              </button>
            );
          })}
        </div>
      </Group>
      {Array.from({ length: Math.max(n, flag.division === "plain" ? 1 : 2) }, (_, i) => (
        <Group key={i} title={n === 1 ? "Cor do campo" : `Cor ${i + 1}`}>
          <Swatches
            value={flag.tinctures[i] ?? -1}
            onPick={(t) =>
              edit((f) => {
                while (f.tinctures.length <= i) f.tinctures.push(0);
                f.tinctures[i] = t;
              })
            }
          />
        </Group>
      ))}
      <p className={styles.note}>Regra das cores: metal (ouro, prata) sobre cor e cor sobre metal deixa o estandarte legível de longe.</p>
    </>
  );
}

/** Field-only preview (the Flag component draws the full flag; here a cheap thumbnail). */
function FlatField({ spec }: { spec: FlagSpec }) {
  return <Flag spec={{ ...spec, charge: spec.division === "plain" || spec.division === "perPale" || spec.division === "perFess" || spec.division === "tiercedPale" || spec.division === "tiercedFess" ? { glyph: "espiga", tincture: FLAG_TINCTURES[spec.tinctures[0]]?.metal ? 2 : 0, position: "center", count: 1 } : null }} size={26} />;
}

function SymbolTab({ flag, edit }: { flag: FlagSpec; edit: Edit }) {
  const [q, setQ] = useState("");
  const [fam, setFam] = useState<SymFamily | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const all = allSymbols();
  const list = useMemo(() => {
    const nq = normalize(q.trim());
    return all.filter((s) => (!fam || s.family === fam) && (!nq || normalize(s.name).includes(nq) || normalize(FAMILY_LABEL[s.family]).includes(nq)));
  }, [all, q, fam]);
  const c = flag.charge;
  const cur = c?.sym !== undefined ? symbolInfo(c.sym) : null;
  const ink = c ? tinctureCss(c.tincture) : "#e9d6a8";

  return (
    <>
      <div className={styles.searchRow}>
        <input
          className={styles.search}
          placeholder={`Buscar entre ${all.length} símbolos (leão, torre, espiga…)`}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setLimit(PAGE);
          }}
        />
        <span className={styles.count}>{list.length}</span>
      </div>
      <div className={styles.chips}>
        <button type="button" data-on={fam === null || undefined} onClick={() => setFam(null)}>
          Todos
        </button>
        {SYMBOL_FAMILIES.map((f) => (
          <button
            key={f}
            type="button"
            data-on={fam === f || undefined}
            onClick={() => {
              setFam(fam === f ? null : f);
              setLimit(PAGE);
            }}
          >
            {FAMILY_LABEL[f]}
          </button>
        ))}
      </div>
      <div className={styles.symGrid}>
        <button
          type="button"
          className={styles.sym}
          data-on={!c || undefined}
          title="Sem símbolo"
          onClick={() =>
            edit((f) => {
              f.charge = null;
              delete f.arms;
            })
          }
        >
          <svg viewBox="-11 -11 22 22">
            <circle r={7} fill="none" stroke="#a88a55" strokeWidth={1.2} />
            <path d="M-5 5 L5 -5" stroke="#a88a55" strokeWidth={1.2} />
          </svg>
        </button>
        {list.slice(0, limit).map((s) => (
          <button
            key={s.id}
            type="button"
            className={styles.sym}
            title={s.name}
            data-on={c?.sym === s.id || undefined}
            onClick={() =>
              edit((f) => {
                const t = f.charge?.tincture ?? (FLAG_TINCTURES[f.tinctures[0]]?.metal ? 2 : 0);
                f.charge = { glyph: s.legacy, sym: s.id, tincture: t, position: f.charge?.position ?? "center", count: f.charge?.count ?? 1 };
              })
            }
          >
            <svg viewBox="-11 -11 22 22">
              <SymbolPaint sym={s.id} fill={ink} inkWidth={0.9} />
            </svg>
          </button>
        ))}
        {list.length > limit && (
          <button type="button" className={styles.more} onClick={() => setLimit((l) => l + PAGE * 2)}>
            +{list.length - limit}
          </button>
        )}
      </div>
      {c && (
        <>
          <Group title={`Cor do símbolo${cur ? ` · ${cur.name}` : ""}`}>
            <Swatches value={c.tincture} onPick={(t) => edit((f) => f.charge && (f.charge.tincture = t))} />
          </Group>
          <Group title="Quantidade e posição">
            <div className={styles.chips}>
              {([1, 2, 3] as const).map((k) => (
                <button key={k} type="button" data-on={c.count === k || undefined} onClick={() => edit((f) => f.charge && (f.charge.count = k))}>
                  {k}×
                </button>
              ))}
              <span className={styles.sep} />
              {(Object.keys(POSITION_LABEL) as (keyof typeof POSITION_LABEL)[]).map((k) => (
                <button key={k} type="button" data-on={c.position === k || undefined} disabled={!!flag.arms} onClick={() => edit((f) => f.charge && (f.charge.position = k))}>
                  {POSITION_LABEL[k]}
                </button>
              ))}
            </div>
          </Group>
        </>
      )}
    </>
  );
}

function PiecesTab({ flag, edit }: { flag: FlagSpec; edit: Edit }) {
  const o = flag.ordinary ?? null;
  const b = flag.border ?? null;
  return (
    <>
      <Group title="Peça honrosa">
        <Chips
          items={Object.keys(ORDINARY_LABEL) as FlagOrdinary["kind"][]}
          value={o?.kind ?? null}
          label={ORDINARY_LABEL}
          none="Nenhuma"
          onPick={(k) =>
            edit((f) => {
              if (!k) delete f.ordinary;
              else f.ordinary = { kind: k, line: f.ordinary?.line ?? "straight", tincture: f.ordinary?.tincture ?? (FLAG_TINCTURES[f.tinctures[0]]?.metal ? 3 : 0) };
            })
          }
        />
      </Group>
      {o && (
        <>
          <Group title="Linha">
            <Chips items={Object.keys(LINE_LABEL) as FlagOrdinary["line"][]} value={o.line} label={LINE_LABEL} onPick={(k) => k && edit((f) => f.ordinary && (f.ordinary.line = k))} />
          </Group>
          <Group title="Cor da peça">
            <Swatches value={o.tincture} onPick={(t) => edit((f) => f.ordinary && (f.ordinary.tincture = t))} />
          </Group>
        </>
      )}
      <Group title="Borda">
        <Chips
          items={Object.keys(BORDER_LABEL) as FlagBorder["kind"][]}
          value={b?.kind ?? null}
          label={BORDER_LABEL}
          none="Nenhuma"
          onPick={(k) =>
            edit((f) => {
              if (!k) delete f.border;
              else f.border = { kind: k, tincture: f.border?.tincture ?? 0, tincture2: f.border?.tincture2 ?? 2 };
            })
          }
        />
      </Group>
      {b && (
        <>
          <Group title="Cor da borda">
            <Swatches value={b.tincture} onPick={(t) => edit((f) => f.border && (f.border.tincture = t))} />
          </Group>
          <Group title="Segunda cor (componada, besantes)">
            <Swatches value={b.tincture2} onPick={(t) => edit((f) => f.border && (f.border.tincture2 = t))} />
          </Group>
        </>
      )}
    </>
  );
}

function ArmsTab({ flag, edit }: { flag: FlagSpec; edit: Edit }) {
  const a = flag.arms ?? null;
  const crowns = crownSymbols();
  const crownInk = a ? tinctureCss(a.crownTincture) : tinctureCss(0);
  return (
    <>
      <Group title="Escudo">
        <Chips
          items={Object.keys(SHIELD_LABEL) as FlagArms["shield"][]}
          value={a?.shield ?? null}
          label={SHIELD_LABEL}
          none="Sem escudo"
          onPick={(k) =>
            edit((f) => {
              if (!k) {
                delete f.arms;
                return;
              }
              const field = f.arms?.field ?? (FLAG_TINCTURES[f.tinctures[0]]?.metal ? 3 : 1);
              f.arms = { shield: k, field, crown: f.arms?.crown ?? -1, crownTincture: f.arms?.crownTincture ?? 0, wreath: f.arms?.wreath, div: f.arms?.div, field2: f.arms?.field2 };
              if (f.charge) f.charge.position = "center";
              else f.charge = { glyph: "espiga", sym: allSymbols()[0]?.id, tincture: FLAG_TINCTURES[field].metal ? 2 : 0, position: "center", count: 1 };
            })
          }
        />
      </Group>
      {a && (
        <>
          <Group title="Campo do escudo">
            <Swatches value={a.field} onPick={(t) => edit((f) => f.arms && (f.arms.field = t))} />
          </Group>
          <Group title="Coroa">
            <div className={styles.symGrid}>
              <button type="button" className={styles.sym} data-on={a.crown < 0 || undefined} title="Sem coroa" onClick={() => edit((f) => f.arms && (f.arms.crown = -1))}>
                <svg viewBox="-11 -11 22 22">
                  <circle r={7} fill="none" stroke="#a88a55" strokeWidth={1.2} />
                  <path d="M-5 5 L5 -5" stroke="#a88a55" strokeWidth={1.2} />
                </svg>
              </button>
              {crowns.map((id) => (
                <button key={id} type="button" className={styles.sym} data-on={a.crown === id || undefined} title={symbolInfo(id)?.name} onClick={() => edit((f) => f.arms && (f.arms.crown = id), "orderGiven")}>
                  <svg viewBox="-11 -11 22 22">
                    <SymbolPaint sym={id} fill={crownInk} inkWidth={0.9} />
                  </svg>
                </button>
              ))}
            </div>
          </Group>
          {a.crown >= 0 && (
            <Group title="Metal da coroa">
              <Swatches value={a.crownTincture} onPick={(t) => edit((f) => f.arms && (f.arms.crownTincture = t))} />
            </Group>
          )}
          <Group title="Ornamentos">
            <div className={styles.chips}>
              <button type="button" data-on={a.wreath || undefined} onClick={() => edit((f) => f.arms && (f.arms.wreath = !f.arms.wreath))}>
                Coroa de louros
              </button>
            </div>
          </Group>
        </>
      )}
    </>
  );
}

function RealmTab(p: {
  realm: string;
  house: string;
  culture: string;
  hue: number;
  place: StartPlace;
  setRealm: (s: string) => void;
  setHouse: (s: string) => void;
  setCulture: (s: string) => void;
  setHue: (h: number) => void;
  setPlace: (p: StartPlace) => void;
  roll: (k: "realm" | "house" | "culture") => void;
}) {
  const forms = p.culture.trim() ? ethnicForms(p.culture.trim()) : null;
  return (
    <>
      <NameField label="Nome do reino" hint="Os títulos crescem em volta dele: Tribo, Chefia, Reino…" value={p.realm} onChange={p.setRealm} onRoll={() => p.roll("realm")} />
      <NameField label="Nome da Casa" hint="A dinastia que você vai conduzir de geração em geração." prefix="Casa" value={p.house} onChange={p.setHouse} onRoll={() => p.roll("house")} />
      <NameField
        label="Nome do povo e da língua"
        hint={forms ? `${forms.people} falam ${forms.language}; coisas ${forms.adjective}s.` : "Vazio: o povo mantém o nome que a história lhe deu."}
        value={p.culture}
        onChange={p.setCulture}
        onRoll={() => p.roll("culture")}
      />
      <Group title="Cor do reino no mapa">
        <div className={styles.hueRow}>
          <input type="range" min={0} max={359} value={p.hue} className={styles.hue} onChange={(e) => p.setHue(Number(e.target.value))} aria-label="Matiz da cor do reino" />
          <span className={styles.hueSwatch} style={{ background: `oklch(0.62 0.15 ${p.hue})` }} />
        </div>
      </Group>
      <Group title="Lugar de início">
        <div className={styles.places}>
          <button type="button" data-on={p.place === "map" || undefined} onClick={() => p.setPlace("map")}>
            <svg viewBox="-12 -12 24 24" width="26" height="26" aria-hidden>
              <path d="M0 10 C-6 3 -7 -1 -7 -3.5 A7 7 0 0 1 7 -3.5 C7 -1 6 3 0 10 Z" fill="none" stroke="currentColor" strokeWidth={1.6} />
              <circle cy={-3.5} r={2.4} fill="currentColor" />
            </svg>
            <strong>Escolher no mapa</strong>
            <span>Você toca no acampamento do seu povo.</span>
          </button>
          <button type="button" data-on={p.place === "random" || undefined} onClick={() => p.setPlace("random")}>
            <Dice />
            <strong>Sortear</strong>
            <span>Um dos bandos mais férteis do mundo.</span>
          </button>
        </div>
      </Group>
    </>
  );
}

function NameField({ label, hint, value, onChange, onRoll, prefix }: { label: string; hint: string; value: string; onChange: (s: string) => void; onRoll: () => void; prefix?: string }) {
  const bad = !nameOk(value);
  return (
    <div className={styles.group}>
      <h3>{label}</h3>
      <div className={styles.nameRow} data-bad={bad || undefined}>
        {prefix && <span className={styles.prefix}>{prefix}</span>}
        <input value={value} maxLength={22} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className={styles.roll} onClick={onRoll} title="Sortear" aria-label={`Sortear ${label.toLowerCase()}`}>
          <Dice />
        </button>
      </div>
      <p className={styles.note}>{bad ? "Use só letras, espaços, hífen ou apóstrofo (2 a 22), sem nomes proibidos." : hint}</p>
    </div>
  );
}
