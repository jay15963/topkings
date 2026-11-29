"use client";

/**
 * The parchment panel behind the ≡ button: Som (volumes, mute), Leis do Tempo (per-category
 * law editor), Jogo (fullscreen, left hand, shortcuts) and Créditos (from public/data/manifest.json).
 * It unrolls like a scroll; TopBar owns opening/closing (and the 'menu' pause).
 */
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import type { Bus } from "@/game/core/bus";
import type { AudioEngine, AudioVolumes } from "@/game/audio/AudioEngine";
import type { NoticeCategory, TimeLawAction } from "@/game/core/types";
import { assetUrl } from "@/game/core/paths";
import { NOTICE_CATEGORIES, TIME_LAW_ACTIONS, type TimeController } from "@/game/time/TimeController";
import { CategoryGlyph, LawGlyph } from "./glyphs";
import { fullscreenSupported, haptic, hud, toggleFullscreen, useLeftHanded, type MenuTab } from "./hudStore";
import { CATEGORY_LABEL, LAW_HINT, LAW_LABEL } from "./labels";
import { attachSimHud, useSimState } from "./simHud";
import styles from "./MenuPanel.module.css";

export interface MenuPanelProps {
  bus: Bus;
  time: TimeController;
  audio: AudioEngine;
  tab: MenuTab;
  closing: boolean;
  onTab: (tab: MenuTab) => void;
  onClose: () => void;
}

const TABS: Array<{ id: MenuTab; label: string; icon: ReactNode }> = [
  {
    id: "som",
    label: "Som",
    icon: (
      <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        <path d="M-6 -9 C-10 -4 -9 5 -3 8 L3 8 C9 5 10 -4 6 -9" />
        <path d="M-6.5 -9 L6.5 -9" />
        <path d="M-2.5 -9 L-2.5 6 M0 -9 L0 6.5 M2.5 -9 L2.5 6" strokeWidth={0.9} />
        <path d="M-3 8 L-3 11 L3 11 L3 8" />
      </g>
    ),
  },
  {
    id: "leis",
    label: "Leis do Tempo",
    icon: (
      <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round">
        <path d="M-7 -10 L7 -10 M-7 10 L7 10" strokeLinecap="round" />
        <path d="M-5.5 -10 C-5.5 -3 -1.4 -2 -1.4 0 C-1.4 2 -5.5 3 -5.5 10 L5.5 10 C5.5 3 1.4 2 1.4 0 C1.4 -2 5.5 -3 5.5 -10 Z" />
        <path d="M-3 7.5 L3 7.5 L0 3.5 Z" fill="currentColor" stroke="none" />
      </g>
    ),
  },
  {
    id: "jogo",
    label: "Jogo",
    icon: (
      <g fill="none" stroke="currentColor" strokeWidth={1.4}>
        <circle r={8.5} />
        <circle r={4.5} strokeWidth={1} />
        <path d="M0 -11.5 L0 -8.5 M0 8.5 L0 11.5 M-11.5 0 L-8.5 0 M8.5 0 L11.5 0" strokeLinecap="round" />
        <path d="M0 -4.5 L1.6 0 L0 4.5 L-1.6 0 Z" fill="currentColor" stroke="none" />
      </g>
    ),
  },
  {
    id: "creditos",
    label: "Créditos",
    icon: (
      <g fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round">
        <path d="M9 -10 C2 -8 -4 -2 -6 6 C-2 2 3 -1 6 -4 C3 -1 -1 2 -5 7" />
        <path d="M-6 6 L-9 11" />
      </g>
    ),
  },
];

const SEAL_PATH = (() => {
  const pts: string[] = [];
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const r = 21 + Math.sin(i * 2.7) * 1.6 + Math.cos(i * 5.3) * 1.1;
    pts.push(`${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`);
  }
  return `M${pts.join(" L")} Z`;
})();

export default function MenuPanel({ bus, time, audio, tab, closing, onTab, onClose }: MenuPanelProps) {
  return (
    <div
      className={styles.backdrop}
      data-closing={closing || undefined}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={styles.panel} role="dialog" aria-modal="true" aria-label="Ajustes" data-closing={closing || undefined}>
        <div className={styles.paper} aria-hidden />
        <div className={styles.roll} aria-hidden />
        <aside className={styles.side}>
          <h2 className={styles.title}>
            <span className={styles.initial}>
              <span className={styles.initialLetter}>A</span>
            </span>
            <span>justes</span>
          </h2>
          <nav className={styles.tabs} role="tablist" aria-orientation="vertical">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={styles.tab}
                onClick={() => tab !== t.id && onTab(t.id)}
              >
                <svg viewBox="-12 -12 24 24" width="20" height="20" aria-hidden>
                  {t.icon}
                </svg>
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
          <p className={styles.sideFoot}>TopKings · A Era do Lume</p>
        </aside>

        <section key={tab} className={styles.content} role="tabpanel">
          {tab === "som" && <SoundTab bus={bus} audio={audio} />}
          {tab === "leis" && <LawsTab bus={bus} time={time} />}
          {tab === "jogo" && <GameTab bus={bus} />}
          {tab === "creditos" && <CreditsTab />}
        </section>

        <button type="button" className={styles.seal} aria-label="Fechar" onClick={onClose}>
          <svg viewBox="-26 -26 52 52" width="48" height="48" aria-hidden>
            <defs>
              <radialGradient id="tk-menu-seal" cx="0.38" cy="0.32" r="0.75">
                <stop offset="0" stopColor="#e2603d" />
                <stop offset="0.55" stopColor="#b3301a" />
                <stop offset="1" stopColor="#6e180a" />
              </radialGradient>
            </defs>
            <path d={SEAL_PATH} fill="url(#tk-menu-seal)" />
            <circle r={14} fill="none" stroke="#6e180a" strokeWidth={1.4} opacity={0.7} />
            <circle r={14} fill="none" stroke="#f08a66" strokeWidth={0.6} opacity={0.5} transform="translate(-0.6 -0.6)" />
            <path d="M-6 -6 L6 6 M6 -6 L-6 6" stroke="#5a1206" strokeWidth={3} strokeLinecap="round" />
            <path d="M-6 -6 L6 6 M6 -6 L-6 6" stroke="#f3a283" strokeWidth={1.1} strokeLinecap="round" transform="translate(-0.5 -0.6)" opacity={0.8} />
            <ellipse cx={-8} cy={-11} rx={6} ry={3} fill="#fff" opacity={0.18} transform="rotate(-30 -8 -11)" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------- pieces

function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className={styles.h}>
      <span>{children}</span>
    </h3>
  );
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const pct = Math.round(value * 100);
  return (
    <label className={styles.sliderRow}>
      <span className={styles.sliderLabel}>{label}</span>
      <input
        className={styles.slider}
        type="range"
        min={0}
        max={100}
        step={1}
        value={pct}
        style={{ "--v": `${pct}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value) / 100)}
      />
      <span className={styles.sliderValue}>{pct}</span>
    </label>
  );
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} className={styles.toggleRow} onClick={() => onChange(!checked)}>
      <span className={styles.toggleText}>
        <span className={styles.toggleLabel}>{label}</span>
        {hint && <span className={styles.toggleHint}>{hint}</span>}
      </span>
      <span className={styles.switch} aria-hidden>
        <span className={styles.knob} />
      </span>
    </button>
  );
}

// ------------------------------------------------------------------------------------- Som

function SoundTab({ bus, audio }: { bus: Bus; audio: AudioEngine }) {
  const [vol, setVol] = useState<AudioVolumes>(() => ({ ...audio.volumes }));
  const [muted, setMuted] = useState(() => audio.muted);
  const lastTick = useRef(0);

  const set = (k: keyof AudioVolumes, v: number) => {
    const next = { ...vol, [k]: v };
    setVol(next);
    audio.setVolumes({ [k]: v });
    const now = performance.now();
    if (now - lastTick.current > 90) {
      lastTick.current = now;
      bus.emit("sfx", { name: "tick" });
    }
  };

  return (
    <>
      <Heading>Som</Heading>
      <p className={styles.lead}>A trilha, o vento e os sinos do mundo, cada um no seu volume.</p>
      <div className={styles.group} data-muted={muted || undefined}>
        <Slider label="Geral" value={vol.master} onChange={(v) => set("master", v)} />
        <Slider label="Música" value={vol.music} onChange={(v) => set("music", v)} />
        <Slider label="Efeitos" value={vol.sfx} onChange={(v) => set("sfx", v)} />
        <Slider label="Ambiente" value={vol.ambience} onChange={(v) => set("ambience", v)} />
      </div>
      <Toggle
        label="Silenciar tudo"
        hint="O mundo segue em silêncio"
        checked={muted}
        onChange={(m) => {
          setMuted(m);
          audio.setMuted(m);
          if (!m) bus.emit("sfx", { name: "tick" });
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------------------------- Leis

function LawsTab({ bus, time }: { bus: Bus; time: TimeController }) {
  const laws = useSyncExternalStore(
    (fn) => time.onLawsChange(fn),
    () => time.laws,
    () => time.laws,
  );
  const choose = (cat: NoticeCategory, a: TimeLawAction) => {
    if (laws[cat] === a) return;
    time.setLaw(cat, a);
    bus.emit("sfx", { name: "tick" });
    haptic(8);
  };
  return (
    <>
      <Heading>Leis do Tempo</Heading>
      <p className={styles.lead}>O que o tempo faz quando algo acontece: pausar com um selo, frear para a lua crescente, só avisar, ou guardar em silêncio na Crônica.</p>
      <div className={styles.laws}>
        {NOTICE_CATEGORIES.map((cat) => {
          const fixed = time.isLawFixed(cat);
          return (
            <div key={cat} className={styles.lawRow}>
              <span className={styles.lawIcon} aria-hidden>
                <svg viewBox="-13 -13 26 26" width="26" height="26">
                  <CategoryGlyph category={cat} paint="#f6d98a" />
                </svg>
              </span>
              <span className={styles.lawLabel}>{CATEGORY_LABEL[cat]}</span>
              {fixed ? (
                <span className={styles.fixed}>
                  <svg viewBox="-12 -12 24 24" width="16" height="16" aria-hidden>
                    <path d="M-5 -1 L-5 -5 C-5 -10 5 -10 5 -5 L5 -1" fill="none" stroke="currentColor" strokeWidth={2} />
                    <rect x={-7.5} y={-1.5} width={15} height={11} rx={2} fill="currentColor" />
                  </svg>
                  Pausar · fixo
                </span>
              ) : (
                <div className={styles.segs} role="radiogroup" aria-label={CATEGORY_LABEL[cat]}>
                  {TIME_LAW_ACTIONS.map((a) => (
                    <button
                      key={a}
                      type="button"
                      role="radio"
                      aria-checked={laws[cat] === a}
                      title={LAW_HINT[a]}
                      className={styles.seg}
                      onClick={() => choose(cat, a)}
                    >
                      <svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden>
                        <LawGlyph action={a} paint="currentColor" dark="#120c05" />
                      </svg>
                      <span>{LAW_LABEL[a]}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className={styles.textButton}
        onClick={() => {
          time.resetLaws();
          bus.emit("sfx", { name: "tick" });
        }}
      >
        Restaurar as leis antigas
      </button>
    </>
  );
}

// ------------------------------------------------------------------------------------- Jogo

const subscribeFullscreen = (fn: () => void) => {
  document.addEventListener("fullscreenchange", fn);
  return () => document.removeEventListener("fullscreenchange", fn);
};

function GameTab({ bus }: { bus: Bus }) {
  const fs = useSyncExternalStore(
    subscribeFullscreen,
    () => !!document.fullscreenElement,
    () => false,
  );
  const left = useLeftHanded();
  const canFs = fullscreenSupported();
  const simHud = attachSimHud(bus);
  useSimState(simHud);
  return (
    <>
      <Heading>Mundo</Heading>
      <Toggle
        label="Revelar o mundo"
        hint={simHud.reveal ? "Modo espectador: o mar de nuvens foi dissipado" : "Dissipa o mar de nuvens e mostra todos os povos"}
        checked={simHud.reveal}
        onChange={(v) => {
          bus.emit("sfx", { name: v ? "reveal" : "tick" });
          bus.emit("revealWorld", { reveal: v });
        }}
      />
      <Heading>Jogo</Heading>
      <Toggle
        label="Tela cheia"
        hint={canFs ? "Atalho: F" : "Neste aparelho, instale o jogo na tela de início"}
        checked={fs}
        disabled={!canFs}
        onChange={() => {
          bus.emit("sfx", { name: "tick" });
          void toggleFullscreen();
        }}
      />
      <Toggle
        label="Mão esquerda"
        hint="Espelha o Astrolábio e os avisos"
        checked={left}
        onChange={(v) => {
          bus.emit("sfx", { name: "tick" });
          hud.setLeftHanded(v);
        }}
      />
      <Heading>Gestos e atalhos</Heading>
      <dl className={styles.keys}>
        <dt>Espaço</dt>
        <dd>pausar ou retomar</dd>
        <dt>1 – 5</dt>
        <dd>escolher a lua (velocidade)</dd>
        <dt>+ / −</dt>
        <dd>acelerar ou frear</dd>
        <dt>Tab</dt>
        <dd>próximo aviso</dd>
        <dt>C</dt>
        <dd>abrir a Crônica</dd>
        <dt>M</dt>
        <dd>trocar o modo do mapa (Reinos, Culturas, Lume)</dd>
        <dt>F</dt>
        <dd>tela cheia</dd>
        <dt>Dois dedos</dt>
        <dd>tocar no mapa pausa ou retoma</dd>
        <dt>Arrastar</dt>
        <dd>do centro do Astrolábio até uma lua</dd>
        <dt>Tocar</dt>
        <dd>num povo abre a ficha dele</dd>
        <dt>Toque longo</dt>
        <dd>no Astrolábio abre as Leis do Tempo; num aviso, silencia o tipo</dd>
      </dl>
    </>
  );
}

// ------------------------------------------------------------------------------------- Créditos

interface CreditItem {
  title: string;
  detail?: string;
  url?: string;
}

const FALLBACK_CREDITS: CreditItem[] = [
  { title: "Natural Earth", detail: "costas, lagos, rios e geleiras · domínio público", url: "https://www.naturalearthdata.com/" },
  { title: "NOAA ETOPO", detail: "relevo e batimetria · domínio público", url: "https://www.ncei.noaa.gov/products/etopo-global-relief-model" },
  { title: "Köppen-Geiger (Beck et al.)", detail: "clima e biomas · CC BY 4.0" },
  { title: "Vulcões e crateras de impacto", detail: "coordenadas como fatos geográficos" },
];

function parseCredits(c: unknown): CreditItem[] {
  if (!c) return [];
  if (typeof c === "string") return [{ title: c }];
  if (Array.isArray(c)) return c.flatMap(parseCredits);
  if (typeof c === "object") {
    const o = c as Record<string, unknown>;
    const title = o.name ?? o.source ?? o.title ?? o.dataset;
    if (typeof title === "string") {
      const detail = [o.license, o.licence, o.attribution, o.use, o.note, o.description]
        .filter((x): x is string => typeof x === "string" && x.length > 0)
        .join(" · ");
      return [{ title, detail: detail || undefined, url: typeof o.url === "string" ? o.url : undefined }];
    }
    return Object.entries(o).flatMap(([k, v]) =>
      typeof v === "string" ? [{ title: k, detail: v }] : parseCredits(v).map((it) => ({ ...it, title: it.title || k })),
    );
  }
  return [];
}

function CreditsTab() {
  const [credits, setCredits] = useState<CreditItem[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(assetUrl("/data/manifest.json"))
      .then((r) => (r.ok ? r.json() : null))
      .then((m: { credits?: unknown } | null) => {
        if (!alive) return;
        const list = parseCredits(m?.credits);
        setCredits(list.length ? list : FALLBACK_CREDITS);
      })
      .catch(() => alive && setCredits(FALLBACK_CREDITS));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <div className={styles.colophon}>
        <span className={styles.colophonTitle}>TopKings</span>
        <span className={styles.colophonSub}>A Era do Lume · protótipo Terra Bela</span>
      </div>
      <Heading>Dados da Terra</Heading>
      <ul className={styles.credits}>
        {(credits ?? []).map((c, i) => (
          <li key={`${c.title}-${i}`}>
            {c.url ? (
              <a href={c.url} target="_blank" rel="noopener noreferrer">
                {c.title}
              </a>
            ) : (
              <strong>{c.title}</strong>
            )}
            {c.detail && <span> · {c.detail}</span>}
          </li>
        ))}
        {!credits && <li className={styles.loading}>Desenrolando os pergaminhos…</li>}
      </ul>
      <Heading>Letras</Heading>
      <ul className={styles.credits}>
        <li>
          <strong>Cinzel</strong> · Natanael Gama · SIL Open Font License
        </li>
        <li>
          <strong>Cormorant Garamond</strong> · Christian Thalmann · SIL Open Font License
        </li>
        <li>
          <strong>IM Fell English</strong> · Igino Marini · SIL Open Font License
        </li>
      </ul>
      <Heading>Som</Heading>
      <ul className={styles.credits}>
        <li>Música, ambiente e efeitos gerados em tempo real (Web Audio).</li>
      </ul>
      <p className={styles.fine}>Todos os nomes do mundo são inventados. Nenhuma nação, crença ou símbolo real.</p>
    </>
  );
}
