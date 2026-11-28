/**
 * M0 demo events so the auto-pause, the wax seal and the notice queue can be felt (GDD §2, §8).
 *
 * Deterministic (seeded): the same seed always yields the same omens on the same days.
 * - A welcome notice in the first weeks (teaches tap-to-fly).
 * - First omen 15–30 game years after start, then every 60–150 years: category 'omen'
 *   (pauses with the wax seal under the default Leis do Tempo), at a real Nascente location.
 * - 'distant' flavour (notify only) every 6–18 years.
 * Every notice carries lon/lat so tapping its card flies the camera there.
 * Omens only fire on dayTick, i.e. while time runs.
 */
import type { Bus } from "../core/bus";
import type { Nascente, NascenteType, NoticeInput } from "../core/types";
import { createRng, landName, mixSeed, nascenteName, rascunhoName, seaName, type Rng } from "../core/names";
import { isNorthernWinter, seasonAt } from "../time/calendar";
import type { TimeController } from "../time/TimeController";
import { FALLBACK_NASCENTES, SEA_POINTS, STEPPE_POINTS } from "./sites";

const YEAR = 365;

type OmenKind = "fornalha" | "veu" | "rascunhoMar" | "colosso" | "vurme" | "fenda" | "cicatriz";
type DistantKind = "grous" | "cheia" | "neve" | "estrela" | "seca" | "lobos" | "fumaca";

const OMEN_WEIGHTS: Array<[OmenKind, number]> = [
  ["fornalha", 3],
  ["veu", 2.5],
  ["rascunhoMar", 2.5],
  ["fenda", 1.5],
  ["cicatriz", 1.5],
  ["colosso", 1],
  ["vurme", 1],
];

const DISTANT_WEIGHTS: Array<[DistantKind, number]> = [
  ["grous", 2],
  ["cheia", 2],
  ["neve", 1.5],
  ["estrela", 1.5],
  ["seca", 1.5],
  ["lobos", 1],
  ["fumaca", 1.5],
];

export class OmenScheduler {
  private rng: Rng;
  private sites: Record<NascenteType, Nascente[]>;
  private nextOmen: number;
  private nextDistant: number;
  private welcomeDay: number;
  private welcomed = false;
  private omenCount = 0;
  private off: () => void;

  constructor(
    private bus: Bus,
    private time: TimeController,
    private nascentes: Nascente[],
    private seed = 1,
  ) {
    this.rng = createRng(mixSeed(seed, "omens"));
    this.sites = groupSites(nascentes);
    const start = Math.floor(time.state.day);
    this.welcomeDay = start + 40;
    this.nextOmen = start + Math.round(this.rng.range(15, 30) * YEAR);
    this.nextDistant = start + Math.round(this.rng.range(3, 8) * YEAR);
    this.off = bus.on("dayTick", ({ day, dayOfYear }) => this.onDay(day, dayOfYear));
  }

  private onDay(day: number, dayOfYear: number): void {
    if (!this.welcomed && day >= this.welcomeDay) {
      this.welcomed = true;
      this.report(this.welcome());
    }
    if (day >= this.nextOmen) {
      this.nextOmen += Math.round(this.rng.range(60, 150) * YEAR);
      this.report(this.omen(dayOfYear));
      this.omenCount++;
      // Keep flavour notices from piling onto an omen.
      if (this.nextDistant - day < YEAR) this.nextDistant = day + YEAR;
    } else if (day >= this.nextDistant) {
      this.nextDistant += Math.round(this.rng.range(6, 18) * YEAR);
      this.report(this.distant(dayOfYear));
    }
  }

  private report(input: NoticeInput | null): void {
    if (!input) return;
    this.time.report(input);
  }

  private pickSite(type: NascenteType, rng = this.rng): Nascente {
    const list = this.sites[type];
    return rng.weighted(
      list,
      list.map((s) => 0.35 + s.power),
    );
  }

  private name(n: Nascente) {
    return nascenteName(n, this.seed);
  }

  private welcome(): NoticeInput {
    const all = Object.values(this.sites).flat();
    const strongest = all.reduce((a, b) => (b.power > a.power ? b : a), all[0]);
    const nm = this.name(strongest);
    return {
      category: "distant",
      title: "As Nascentes despertam",
      body: `O Lume corre pelos Veios. ${nm.article} ${nm.full} pulsa mais forte que todas: toque para voar até lá, deslize para dispensar.`,
      lon: strongest.lon,
      lat: strongest.lat,
      sourceKey: "welcome",
    };
  }

  private omen(dayOfYear: number): NoticeInput {
    const rng = this.rng;
    const winter = isNorthernWinter(dayOfYear);
    const kinds = OMEN_WEIGHTS.filter(([k]) => k !== "veu" || winter);
    // The first omen is always a Fornalha or, in northern winter, the Véu: the most visual ones.
    const kind =
      this.omenCount === 0
        ? winter
          ? "veu"
          : "fornalha"
        : rng.weighted(
            kinds.map((k) => k[0]),
            kinds.map((k) => k[1]),
          );

    switch (kind) {
      case "fornalha": {
        const n = this.pickSite("fornalha");
        const nm = this.name(n);
        return {
          category: "omen",
          title: `A ${nm.full} desperta`,
          body: rng.pick([
            "O Lume ferve sob a montanha; cinzas douradas caem sobre os vales.",
            "A terra ronca e o céu da noite fica da cor da brasa.",
            "Rios de fogo dourado descem as encostas. Os ferreiros chamam isso de bênção.",
          ]),
          lon: n.lon,
          lat: n.lat,
          sourceKey: `fornalha:${n.id}`,
        };
      }
      case "veu": {
        const n = this.pickSite("veu");
        return {
          category: "omen",
          title: "O Véu arde sobre o norte",
          body: rng.pick([
            `Cortinas de Lume dançam sobre ${landName(n.lon, n.lat, this.seed)}; a neve brilha como ouro batido.`,
            "O céu de inverno se abre em dobras verdes e douradas. Ninguém dorme esta noite.",
            `Sobre o ${this.name(n).full}, a noite canta em luz.`,
          ]),
          lon: n.lon,
          lat: n.lat,
          sourceKey: `veu:${n.id}`,
        };
      }
      case "rascunhoMar": {
        const [lon, lat] = rng.pick(SEA_POINTS);
        const sea = seaName(lon, lat, this.seed);
        const ilha = rng.chance(0.35);
        const r = rascunhoName(ilha ? "ilhamar" : "serpe", `${lon}:${lat}`, lon, lat, this.seed);
        return {
          category: "omen",
          title: `Um Rascunho foi avistado nas águas de ${sea}`,
          body: ilha
            ? `Uma ilha que respira passou à deriva: ${r.personal}, a Ilhamar.`
            : `${r.full}, ergueu o dorso entre as ondas, ainda por terminar.`,
          lon,
          lat,
          sourceKey: `rascunho:${lon}:${lat}`,
        };
      }
      case "colosso": {
        const n = this.pickSite("agulha");
        return {
          category: "omen",
          title: `O Colosso de Basalto se mexe na ${this.name(n).full}`,
          body: "As encostas tremem. Pastores juram ter visto a montanha abrir um olho.",
          lon: n.lon,
          lat: n.lat,
          sourceKey: `colosso:${n.id}`,
        };
      }
      case "vurme": {
        const a = this.pickSite("fornalha");
        let b = this.pickSite("fornalha");
        for (let i = 0; i < 4 && b.id === a.id; i++) b = this.pickSite("fornalha");
        return {
          category: "omen",
          title: `O Vurme Ígneo cruza o céu de ${landName(a.lon, a.lat, this.seed)}`,
          body: `Voou da ${this.name(a).full} rumo à de ${this.name(b).root}, e as colheitas embaixo arderam.`,
          lon: a.lon,
          lat: a.lat,
          sourceKey: `vurme:${a.id}`,
        };
      }
      case "fenda": {
        const n = this.pickSite("fenda");
        return {
          category: "omen",
          title: `A ${this.name(n).full} sussurra`,
          body: rng.pick([
            "Quem dorme à beira da Fenda acorda com a mesma palavra nos lábios.",
            "Da rocha aberta sobe um vapor que mostra, a quem olha, o ano que vem.",
          ]),
          lon: n.lon,
          lat: n.lat,
          sourceKey: `fenda:${n.id}`,
        };
      }
      case "cicatriz":
      default: {
        const n = this.pickSite("cicatriz");
        return {
          category: "omen",
          title: `A ${this.name(n).full} reluz`,
          body: "Lume Forasteiro brilha na velha cratera. Ele não veio deste mundo.",
          lon: n.lon,
          lat: n.lat,
          sourceKey: `cicatriz:${n.id}`,
        };
      }
    }
  }

  private distant(dayOfYear: number): NoticeInput {
    const rng = this.rng;
    const kind = rng.weighted(
      DISTANT_WEIGHTS.map((k) => k[0]),
      DISTANT_WEIGHTS.map((k) => k[1]),
    );
    switch (kind) {
      case "grous": {
        const n = this.pickSite("encontro");
        const spring = seasonAt(dayOfYear, n.lat) === "primavera";
        return {
          category: "distant",
          title: spring ? `Os grous voltam ao ${this.name(n).full}` : `Barcos de junco descem ao ${this.name(n).full}`,
          body: "As margens fervilham de vida; o lodo fértil promete boas colheitas.",
          lon: n.lon,
          lat: n.lat,
          sourceKey: `grous:${n.id}`,
        };
      }
      case "cheia": {
        const n = this.pickSite("encontro");
        return {
          category: "distant",
          title: `As águas do ${this.name(n).full} transbordam`,
          body: "A cheia cobre as várzeas e deixa para trás um rastro dourado.",
          lon: n.lon,
          lat: n.lat,
          sourceKey: `cheia:${n.id}`,
        };
      }
      case "neve": {
        const n = this.pickSite("agulha");
        const winterish = ["outono", "inverno"].includes(seasonAt(dayOfYear, n.lat));
        return {
          category: "distant",
          title: winterish ? `Neve precoce na ${this.name(n).full}` : `O degelo desce da ${this.name(n).full}`,
          body: winterish ? "Os passos da montanha se fecham mais cedo este ano." : "Torrentes novas descem para os vales.",
          lon: n.lon,
          lat: n.lat,
          sourceKey: `neve:${n.id}`,
        };
      }
      case "estrela": {
        const all = Object.values(this.sites).flat();
        const n = rng.pick(all);
        const lon = n.lon + rng.range(-6, 6);
        const lat = Math.max(-55, Math.min(75, n.lat + rng.range(-4, 4)));
        return {
          category: "distant",
          title: `Uma estrela cadente riscou o céu de ${landName(lon, lat, this.seed)}`,
          body: "Os anciãos discutem se foi um aviso ou um presente.",
          lon,
          lat,
          sourceKey: `estrela:${Math.round(lon)}:${Math.round(lat)}`,
        };
      }
      case "seca": {
        const [lon, lat] = rng.pick(STEPPE_POINTS);
        return {
          category: "distant",
          title: `Seca nas estepes de ${landName(lon, lat, this.seed)}`,
          body: "Os rebanhos emagrecem e os bandos olham para as terras dos rios.",
          lon,
          lat,
          sourceKey: `seca:${lon}:${lat}`,
        };
      }
      case "lobos": {
        const [lon, lat] = rng.pick(STEPPE_POINTS);
        return {
          category: "distant",
          title: `Lobos-Tormenta uivam em ${landName(lon, lat, this.seed)}`,
          body: "Onde eles correm, o vento muda e a relva se deita.",
          lon,
          lat,
          sourceKey: `lobos:${lon}:${lat}`,
        };
      }
      case "fumaca":
      default: {
        const n = this.pickSite("fornalha");
        return {
          category: "distant",
          title: `Fumaça dourada sobe da ${this.name(n).full}`,
          body: "Ao longe, o horizonte tem gosto de cinza e metal.",
          lon: n.lon,
          lat: n.lat,
          sourceKey: `fumaca:${n.id}`,
        };
      }
    }
  }

  dispose(): void {
    this.off();
  }
}

/** World Nascentes by type; any type missing from the baked world falls back to the fact list. */
function groupSites(nascentes: Nascente[]): Record<NascenteType, Nascente[]> {
  const types: NascenteType[] = ["fornalha", "encontro", "agulha", "fenda", "veu", "cicatriz"];
  const out = {} as Record<NascenteType, Nascente[]>;
  for (const t of types) {
    const fromWorld = nascentes.filter((n) => n.type === t && Number.isFinite(n.lon) && Number.isFinite(n.lat));
    out[t] = fromWorld.length ? fromWorld : FALLBACK_NASCENTES.filter((n) => n.type === t);
  }
  return out;
}
