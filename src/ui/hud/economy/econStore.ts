/**
 * HUD-side memory of the economy (ui-econ): the last EconSnapshot from `SimSnapshot.economy`, with the
 * "null = unchanged" parts (cities, deposits, history, map) kept from earlier snapshots; the view state
 * of the Livro de Contas (open, tab, selected good / city / Feira); the order path (through CrownStore
 * so rejections get the ink note) and the econ sounds. One store per Bus.
 *
 * With `?econfake=1`, or while the sim sends no economy at all, a local FakeEcon feeds the UI.
 */
import { useSyncExternalStore } from "react";
import type { Bus } from "@/game/core/bus";
import type { SfxName } from "@/game/core/types";
import type { CityEconView, CrownRouteView, DepositView, EconHistory, EconMapScalars, EconOrder, EconSnapshot, TeiaView } from "@/game/sim/economy/types";
import { ORDER_REJECT_TEXT, type Order } from "@/game/sim/types";
import type { CrownStore } from "../crown/crownStore";
import { FakeEcon } from "./fake";
import { BUILDINGS_UI, GOODS_UI } from "./meta";

export type LedgerTab = "geral" | "estoque" | "producao" | "mercado" | "impostos" | "populacao" | "orcamento" | "tratados" | "rotas";
export const LEDGER_TABS: { key: LedgerTab; label: string }[] = [
  { key: "geral", label: "Visão geral" },
  { key: "estoque", label: "Estoque" },
  { key: "producao", label: "Produção" },
  { key: "mercado", label: "Mercado" },
  { key: "impostos", label: "Impostos" },
  { key: "populacao", label: "População" },
  { key: "orcamento", label: "Orçamento" },
  { key: "tratados", label: "Tratados" },
  // M5 Teia (docs/M5-TEIA-SPEC.md §13): Rotas da Coroa between our own Feiras
  { key: "rotas", label: "Rotas" },
];

export type EconSfx = "ledger" | "coins" | "buildDone" | "treatySeal" | "famine" | "letter" | "folio";

/** Detail windows (Paradox-style): a good, a building type (with its method table) or a Feira. */
export type EconWindow =
  | { kind: "good"; id: number }
  | { kind: "building"; id: number; settlementId?: number; lot?: number }
  /** `view`: which page of the Feira card opens first (the map region tap opens its stock). */
  | { kind: "feira"; id: number; view?: FeiraPage };
/** Pages of the Feira card: its stock (same table as the national stock) or its market prices. */
export type FeiraPage = "estoque" | "mercado";
/** Most monthly stock samples the HUD keeps per Feira (10 years, like the realm history). */
const FEIRA_HIST_MAX = 120;
/** History ranges in months for every chart. */
export const HISTORY_RANGES: readonly number[] = [10, 50, 120];

export function econSfx(bus: Bus, name: EconSfx | SfxName): void {
  bus.emit("sfx", { name: name as SfxName });
}

export function econFakeRequested(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("econfake");
}

export class EconStore {
  snap: EconSnapshot | null = null;
  cities: CityEconView[] = [];
  deposits: DepositView[] = [];
  history: EconHistory | null = null;
  /** M5 Teia: the last non-null web of Feiras (the snapshot sends null while unchanged). */
  teia: TeiaView | null = null;
  /** The last non-null per-settlement map scalars (Feira of every visible town; null while unchanged). */
  map: EconMapScalars | null = null;
  /**
   * Stock of each own Feira (sum of its towns' celeiros), one sample per economic month while the game
   * runs: the sim sends only the realm's series, so the Feira card's trend is gathered here.
   */
  feiraHist = new Map<number, Float32Array[]>();
  private feiraHistMonth = -1;
  /** Camera width in km (the Teia medallion tap needs km per pixel). */
  viewKm = 40000;
  fake: FakeEcon | null = null;
  /** View state. */
  open = false;
  tab: LedgerTab = "geral";
  good = 0;
  feira = 0;
  cityId = 0;
  /** Open detail windows, newest last (max 3 stacked); chart range in months. */
  windows: EconWindow[] = [];
  range = 50;
  /** Propose-treaty dialog (opened from letters, the Good window or the Tratados tab). */
  proposeOpen = false;
  proposeGood = -1;
  /** Toasts (method unlocked, building done…). */
  toasts: { id: number; text: string; tone: "gold" | "ink" | "vermilion" }[] = [];
  private toastSeq = 1;
  private version = 0;
  private listeners = new Set<() => void>();
  private dataTimer = 0;
  private crown: CrownStore | null = null;
  private lastReal = 0;
  private fakeTimer = 0;
  private offs: (() => void)[] = [];

  constructor(readonly bus: Bus) {
    this.offs.push(
      bus.on("camera", (c) => {
        this.viewKm = c.widthKm;
      }),
      bus.on("simSnapshot", (s) => {
        const e = s.economy;
        if (!e) return;
        this.lastReal = performance.now();
        if (this.fake && !econFakeRequested()) this.stopFake();
        if (!this.fake) this.ingest(e);
      }),
    );
    // The fake feed runs only when asked for (?econfake): a slow or failed world must never show
    // invented feiras, routes and letters as if they were real (GameRoot shows the failure instead).
    if (typeof window !== "undefined" && econFakeRequested()) window.setTimeout(() => this.startFake(), 0);
  }

  attachCrown(c: CrownStore): void {
    this.crown = c;
  }

  private startFake(): void {
    if (this.fake) return;
    this.fake = new FakeEcon();
    this.ingest(this.fake.snapshot());
    this.fakeTimer = window.setInterval(() => {
      if (!this.fake) return;
      this.fake.step();
      this.ingest(this.fake.snapshot());
    }, 2500);
  }

  private stopFake(): void {
    window.clearInterval(this.fakeTimer);
    this.fake = null;
  }

  private ingest(e: EconSnapshot): void {
    const prev = this.snap;
    this.snap = e;
    if (e.cities) this.cities = e.cities;
    if (e.deposits) this.deposits = e.deposits;
    if (e.history) this.history = e.history;
    if (e.teia) this.teia = e.teia;
    if (e.map) this.map = e.map;
    if (e.month !== this.feiraHistMonth && this.cities.length) this.sampleFeiras(e.month);
    // A Rota da Coroa that stopped moving: a soft ink note (the Chronicle tells the reason too).
    if (prev?.crownRoutes && e.crownRoutes) {
      for (const r of e.crownRoutes) {
        const pr = prev.crownRoutes.find((x) => x.id === r.id);
        if (pr && pr.status === "ok" && r.status !== "ok" && r.status !== "paused") econSfx(this.bus, "crack");
        else if (pr && pr.status !== "ok" && r.status === "ok") econSfx(this.bus, "coins");
      }
    }
    for (const u of e.unlocked) this.toast(`Novo método desbloqueado: ${methodName(u.building, u.method)}`, "gold");
    // Sounds: a coin purse once a month when the Tesouro grew; a letter seal when the AI writes.
    if (prev && e.month !== prev.month && e.treasury > prev.treasury + 1) econSfx(this.bus, "coins");
    const waiting = e.treaties.filter((t) => t.awaitingPlayer).length;
    const waitingBefore = prev ? prev.treaties.filter((t) => t.awaitingPlayer).length : 0;
    if (waiting > waitingBefore) econSfx(this.bus, "letter");
    if (prev && prev.cities && e.cities) {
      for (const c of e.cities) {
        const pc = prev.cities.find((x) => x.settlementId === c.settlementId);
        if (!pc) continue;
        for (const l of c.lots) {
          const pl = pc.lots[l.lot];
          if (pl && pl.progress < 1 && l.progress >= 1 && l.building >= 0) {
            econSfx(this.bus, "buildDone");
            this.toast(`${c.name}: obra concluída`, "gold");
          }
        }
      }
    }
    this.scheduleData();
  }

  /** One monthly stock sample per own Feira (towns' celeiros summed), for the Feira card's trend. */
  private sampleFeiras(month: number): void {
    if (this.snap && this.prevViewer !== this.snap.polityId) {
      this.feiraHist.clear();
      this.prevViewer = this.snap.polityId;
    }
    this.feiraHistMonth = month;
    const sums = new Map<number, Float32Array>();
    for (const c of this.cities) {
      const id = cityFeira(c);
      let a = sums.get(id);
      if (!a) sums.set(id, (a = new Float32Array(GOODS_UI.length)));
      for (let g = 0; g < a.length; g++) a[g] += c.stock[g] ?? 0;
    }
    for (const [id, a] of sums) {
      const h = this.feiraHist.get(id) ?? [];
      h.push(a);
      if (h.length > FEIRA_HIST_MAX) h.splice(0, h.length - FEIRA_HIST_MAX);
      this.feiraHist.set(id, h);
    }
  }
  private prevViewer = -1;

  /** Our towns that trade in Feira `id` (the Feira card's stock is their celeiros summed). */
  feiraTowns(id: number): CityEconView[] {
    return this.cities.filter((c) => cityFeira(c) === id);
  }

  /** Chronicle hooks (famine) call this. */
  famine(where: string): void {
    econSfx(this.bus, "famine");
    this.toast(`Fome em ${where}`, "vermilion");
  }

  toast(text: string, tone: "gold" | "ink" | "vermilion" = "ink"): void {
    const id = this.toastSeq++;
    this.toasts = [...this.toasts.slice(-3), { id, text, tone }];
    this.notify();
    window.setTimeout(() => {
      this.toasts = this.toasts.filter((t) => t.id !== id);
      this.notify();
    }, 5200);
  }

  setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    econSfx(this.bus, open ? "ledger" : "close");
    this.notify();
  }
  setTab(t: LedgerTab): void {
    if (t === this.tab) return;
    this.tab = t;
    econSfx(this.bus, "rustle");
    this.notify();
  }
  setGood(g: number): void {
    this.good = g;
    this.notify();
  }
  setFeira(f: number): void {
    this.feira = f;
    this.notify();
  }
  setCity(id: number): void {
    if (id && id !== this.cityId) econSfx(this.bus, "open");
    else if (!id && this.cityId) econSfx(this.bus, "close");
    this.cityId = id;
    this.notify();
  }

  openWindow(w: EconWindow): void {
    const same = (x: EconWindow) => x.kind === w.kind && x.id === w.id;
    const rest = this.windows.filter((x) => !same(x));
    this.windows = [...rest.slice(-2), w];
    econSfx(this.bus, "folio");
    this.notify();
  }
  closeWindow(w?: EconWindow): void {
    if (!this.windows.length) return;
    this.windows = w ? this.windows.filter((x) => x !== w) : this.windows.slice(0, -1);
    econSfx(this.bus, "close");
    this.notify();
  }
  setRange(m: number): void {
    if (m === this.range) return;
    this.range = m;
    econSfx(this.bus, "tick");
    this.notify();
  }
  setPropose(open: boolean, good = -1): void {
    this.proposeOpen = open;
    // Guard: an out-of-range good would crash ProposeForm (GOODS_UI[good] undefined).
    this.proposeGood = Number.isInteger(good) && good >= 0 && good < GOODS_UI.length ? good : -1;
    econSfx(this.bus, open ? "open" : "close");
    this.notify();
  }
  /** Esc: the topmost economic surface closes (window → propose → city card → ledger). */
  escape(): boolean {
    if (this.windows.length) this.closeWindow();
    else if (this.proposeOpen) this.setPropose(false);
    else if (this.cityId) this.setCity(0);
    else if (this.open) this.setOpen(false);
    else return false;
    return true;
  }

  async order(o: EconOrder, okSfx: EconSfx | SfxName | "letter" | null = "orderGiven"): Promise<boolean> {
    if (this.fake) {
      const r = this.fake.apply(o);
      if (r) {
        econSfx(this.bus, "orderRejected");
        this.crown?.say(ORDER_REJECT_TEXT[r] ?? ORDER_REJECT_TEXT.invalid, "vermilion");
        return false;
      }
      if (okSfx) econSfx(this.bus, okSfx as SfxName);
      this.ingest(this.fake.snapshot());
      return true;
    }
    if (!this.crown) return false;
    const r = await this.crown.submit(o as Order, (okSfx as SfxName) ?? null);
    return r.ok;
  }

  get player(): number {
    return this.snap?.polityId ?? 0;
  }

  /** M5 Teia: the viewer's Rotas da Coroa (empty before the sim sends them). */
  get crownRoutes(): CrownRouteView[] {
    return this.snap?.crownRoutes ?? [];
  }

  /** M5 Teia: switch the map to the Teia mode and fly to a Feira ("Ver na Teia"). */
  showOnTeia(lon: number, lat: number): void {
    this.bus.emit("mapMode", { mode: "teia" });
    this.bus.emit("sfx", { name: "rustle" });
    this.bus.emit("flyTo", { lon, lat, widthKm: 2600 });
  }

  // ---------------------------------------------------------------- subscription
  private scheduleData(): void {
    if (this.dataTimer) return;
    this.dataTimer = window.setTimeout(() => {
      this.dataTimer = 0;
      this.notify();
    }, 200);
  }
  notify(): void {
    this.version++;
    for (const l of this.listeners) l();
  }
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = (): number => this.version;

  dispose(): void {
    this.offs.forEach((o) => o());
    this.stopFake();
  }
}

/** The Feira a town trades in: its Teia node (M5), else the market slot the sim reports. */
export function cityFeira(c: CityEconView): number {
  return c.feiraNode ?? c.feira;
}

function methodName(b: number, m: number): string {
  const bd = BUILDINGS_UI[b];
  const md = bd?.methods[m];
  return md ? `${md.name} (${bd.name})` : "método";
}

const stores = new WeakMap<Bus, EconStore>();
export function attachEcon(bus: Bus): EconStore {
  let s = stores.get(bus);
  if (!s) {
    s = new EconStore(bus);
    stores.set(bus, s);
  }
  return s;
}

export function useEcon(store: EconStore): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}
