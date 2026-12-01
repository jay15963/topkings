/**
 * Polity palette → tSimPalette (RGBA8 256×256 NEAREST, texel (id % 256, id / 256) = sRGB; A = 0 dead,
 * 255 alive and at peace, 1..254 = the polity's WAR INDEX while it is a belligerent (M2a, see setWar)).
 * Rows WAR_ROW0..254 hold the war matrix (texel WAR_ROW0·256 + i·8 + (j >> 5), byte (j >> 3) & 3, bit j & 7
 * set = war index i is at war with war index j) and, in the unused index-0 slot, texel WAR_ROW0·256 = the
 * player's polity id (R + 256·G, A = 255; 0 = spectator) and texel WAR_ROW0·256 + 1 = the latest war to
 * break out: R + 256·G = uAnimTime·16 mod 65536 when it did, B, A = its two war indices (the front ignites
 * there). Row 255 = minority culture colours (Culturas).
 * Colours ease toward their targets (a polity that changes colour, or a map-mode switch, crossfades
 * instead of popping). Map modes: reinos = civ colour, culturas = culture colour, lume = gold heat ramp of
 * the polity's Lume stock.
 *
 * Neighbour contrast (dense Old World mosaic): the wash keeps the terrain's luminance and only turns its
 * HUE toward the realm's (./glsl.ts plWash), so two bordering realms read apart only by hue. When two
 * neighbours (from setAdjacency) sit closer than MIN_HUE_GAP, the younger one (higher id) is drawn with
 * its hue turned just far enough away — the smallest turn that clears every older neighbour — and keeps
 * that turn while it still works (no flicker). Display only: the simulation's colours are untouched.
 */
import * as THREE from "three";
import type { CultureInfo } from "../../sim/types";
import type { PolityLite } from "./input";

/** OKLCH → sRGB 0..255; chroma is reduced until the colour fits the gamut (the hue is kept). */
export function oklchToSrgb(l: number, c: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  let lin = [0, 0, 0];
  for (let i = 0; i < 20; i++, c *= 0.92) {
    const a = c * Math.cos(h);
    const b = c * Math.sin(h);
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.291485548 * b;
    const L = l_ * l_ * l_;
    const M = m_ * m_ * m_;
    const S = s_ * s_ * s_;
    lin = [
      4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
      -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
      -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
    ];
    if (lin.every((v) => v >= -0.002 && v <= 1.002)) break;
  }
  return lin.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    const g = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
    return Math.round(g * 255);
  }) as [number, number, number];
}

/** Hue gap (deg) two bordering realms must keep in the "reinos" wash. */
const MIN_HUE_GAP = 55;
/**
 * Warm earth band (OKLCH hue, deg): ochres, olives, rose-browns. At the wash's moderate chroma every hue in
 * here reads "brown" on the maquete, so two neighbours both inside it need a much wider gap.
 */
const EARTH_LO = 15;
const EARTH_HI = 115;
const EARTH_GAP = 85;
/**
 * Water band (OKLCH hue, deg): the maquete's seas and lakes. A realm washed in it reads as a lake (above
 * all at close zoom, where only the pigment band along its border remains): display hues stay out of it.
 */
const WATER_LO = 212;
const WATER_HI = 256;
/**
 * Desert sand (OKLCH hue, deg) of the maquete's arid land, and the gap a realm lying mostly on desert keeps
 * from it: an ochre realm on the Sahara would otherwise vanish into the open sand around it.
 */
const SAND_HUE = 76;
const SAND_GAP = 46;
/** Share of a realm's land on desert / steppe above which the sand rule applies (scaled in between). */
const ARID_LO = 0.25;
const ARID_HI = 0.6;
/** Below this OKLCH chroma a colour has no usable hue (greys/parchments): left alone. */
const MIN_CHROMA = 0.035;

type Lch = [number, number, number];

function srgbToOklch(c: readonly number[]): Lch {
  const lin = c.slice(0, 3).map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  const l = Math.cbrt(0.4122214708 * lin[0] + 0.5363325363 * lin[1] + 0.0514459929 * lin[2]);
  const m = Math.cbrt(0.2119034982 * lin[0] + 0.6806995451 * lin[1] + 0.1073969566 * lin[2]);
  const s = Math.cbrt(0.0883024619 * lin[0] + 0.2817188376 * lin[1] + 0.6299787005 * lin[2]);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

const norm360 = (h: number) => ((h % 360) + 360) % 360;
const inEarth = (h: number) => {
  const x = norm360(h);
  return x >= EARTH_LO && x <= EARTH_HI;
};
const inWater = (h: number) => {
  const x = norm360(h);
  return x > WATER_LO && x < WATER_HI;
};
/** Gap two neighbouring display hues must keep (wider when both sit in the earth band). */
const needGap = (a: number, b: number) => (inEarth(a) && inEarth(b) ? EARTH_GAP : MIN_HUE_GAP);

/** First palette row of the war matrix (polity ids must stay below WAR_ROW0 · 256 = 63232). */
export const WAR_ROW0 = 247;
export const MAX_PALETTE_ID = WAR_ROW0 * 256 - 1;
/** Belligerents that can carry a war index (alpha 1..254). */
const MAX_WAR_IDX = 254;

interface Entry {
  /** War index 1..254 while at war (palette alpha), 0 at peace. */
  war: number;
  cur: [number, number, number];
  /** Display civ colour (after the neighbour-contrast turn). */
  civ: [number, number, number];
  /** The simulation's colour. */
  raw: [number, number, number];
  /** Hue turn (deg) applied for neighbour contrast. */
  turn: number;
  culture: number;
  lume: number;
  alive: boolean;
}

/** Heat ramp for the Lume mode (sRGB 0..255): pale parchment → amber → bright gold leaf. */
function lumeHeat(t: number): [number, number, number] {
  const a: [number, number, number] = [168, 160, 146];
  const b: [number, number, number] = [214, 150, 58];
  const c: [number, number, number] = [255, 214, 96];
  const lerp = (x: number[], y: number[], k: number) => x.map((v, i) => v + (y[i] - v) * k) as [number, number, number];
  return t < 0.5 ? lerp(a, b, t * 2) : lerp(b, c, (t - 0.5) * 2);
}

export class Palette {
  readonly data = new Uint8Array(256 * 256 * 4);
  readonly texture: THREE.DataTexture;
  private entries = new Map<number, Entry>();
  private cultureColor = new Map<number, [number, number, number]>();
  private maxLume = 1;
  /** Eased weights of the map modes (reinos, culturas, lume). */
  readonly modeW: [number, number, number] = [1, 0, 0];
  private settling = true;
  /** Bordering pairs (min id · 65536 + max id). */
  private adjacency = new Map<number, number[]>();
  /** Share of each realm's land that is desert / steppe (0..1), from setAdjacency. */
  private arid = new Map<number, number>();
  /** Polity id → war index (1..254) of every belligerent, and the key of the war state last written. */
  private warIdx = new Map<number, number>();
  private warKey = "";
  private warPairs = new Set<number>();
  /** Latest war to break out: [uAnimTime·16 mod 65536, war index a, war index b]. */
  private ignite: [number, number, number] | null = null;

  constructor() {
    this.texture = new THREE.DataTexture(this.data, 256, 256, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  setPolities(list: PolityLite[], cultures: CultureInfo[] | null): void {
    if (cultures) for (const c of cultures) this.cultureColor.set(c.id, [c.color[0], c.color[1], c.color[2]]);
    for (const e of this.entries.values()) e.alive = false;
    let maxL = 1;
    for (const p of list) {
      maxL = Math.max(maxL, p.lume);
      const e = this.entries.get(p.id);
      const civ: [number, number, number] = [p.color[0], p.color[1], p.color[2]];
      if (e) {
        e.raw = civ;
        e.culture = p.cultureId;
        e.lume = p.lume;
        e.alive = true;
      } else {
        // a newborn starts at its own colour (the transfer animation does the bleeding)
        this.entries.set(p.id, { war: this.warIdx.get(p.id) ?? 0, cur: civ.slice() as [number, number, number], civ, raw: civ, turn: 0, culture: p.cultureId, lume: p.lume, alive: true });
      }
    }
    this.resolveContrast(true);
    this.maxLume = this.maxLume * 0.8 + maxL * 0.2;
    if (this.maxLume < maxL * 0.5) this.maxLume = maxL;
    // forget long-dead entries (keep their texel so a cell still owned for a frame never turns black)
    for (const [id, e] of this.entries) {
      if (!e.alive && this.entries.size > 2048) this.entries.delete(id);
    }
    this.settling = true;
  }

  /** Bordering polity pairs (from the ownership field); re-runs the neighbour-contrast pass. */
  setAdjacency(pairs: Iterable<number>, arid?: Map<number, number>): void {
    if (arid) this.arid = arid;
    this.adjacency.clear();
    const add = (a: number, b: number) => {
      const l = this.adjacency.get(a);
      if (l) l.push(b);
      else this.adjacency.set(a, [b]);
    };
    for (const k of pairs) {
      const a = Math.floor(k / 65536);
      const b = k % 65536;
      add(a, b);
      add(b, a);
    }
    this.resolveContrast(false);
  }

  /** Debug: adjacency size and the realms drawn with a contrast turn. */
  debugInfo(): Record<string, unknown> {
    const turned: [number, number][] = [];
    for (const [id, e] of this.entries) if (e.alive && e.turn) turned.push([id, e.turn]);
    let arid = 0;
    for (const v of this.arid.values()) if (v > ARID_LO) arid++;
    return { pairs: [...this.adjacency.values()].reduce((s, l) => s + l.length, 0) / 2, turned: turned.length, arid, sample: turned.slice(0, 12) };
  }

  /** Display colour (sRGB 0..255) of a polity in the "reinos" mode, or null when unknown. */
  displayColor(id: number): [number, number, number] | null {
    const e = this.entries.get(id);
    return e ? e.civ : null;
  }

  /**
   * Greedy by age (lower id first keeps its colour): each realm takes the smallest hue turn that keeps
   * the required gap (MIN_HUE_GAP, EARTH_GAP between two earth hues) from its already-settled neighbours
   * (its current turn first, with a little slack) and stays out of the water band.
   */
  private resolveContrast(rawChanged: boolean): void {
    const ids = [...this.entries.keys()].filter((id) => this.entries.get(id)!.alive).sort((a, b) => a - b);
    const hue = new Map<number, number>();
    let changed = false;
    for (const id of ids) {
      const e = this.entries.get(id)!;
      const [L, C, H] = srgbToOklch(e.raw);
      const nb = this.adjacency.get(id);
      let turn = 0;
      if (C >= MIN_CHROMA) {
        const others: number[] = [];
        if (nb) {
          for (const o of nb) {
            const h = hue.get(o);
            if (h !== undefined && o < id) others.push(h);
          }
        }
        // a realm lying on desert keeps clear of the sand's hue (the more of it is desert, the wider)
        const ar = this.arid.get(id) ?? 0;
        const sandK = Math.min(1, Math.max(0, (ar - ARID_LO) / (ARID_HI - ARID_LO)));
        const sandGap = SAND_GAP * (0.6 + 0.4 * sandK);
        // slack (0..1] of the turn t: min over the older neighbours of gap / required gap; 0 in the water band
        const slackAt = (t: number) => {
          const h = H + t;
          if (inWater(h)) return 0;
          let g = 2;
          for (const o of others) g = Math.min(g, hueGap(h, o) / needGap(h, o));
          if (sandK > 0) g = Math.min(g, hueGap(h, SAND_HUE) / sandGap);
          return g;
        };
        if (others.length || inWater(H) || sandK > 0) {
          const s0 = slackAt(0);
          if (e.turn !== 0 && slackAt(e.turn) >= 0.8 && s0 < 1) turn = e.turn;
          else if (s0 >= (e.turn === 0 ? 0.85 : 1) && !inWater(H)) turn = 0;
          else {
            let best = 0;
            let bestG = -1;
            for (let st = 4; st <= 180; st += 4) {
              for (const t of [st, -st]) {
                const g = slackAt(t);
                if (g >= 1) {
                  best = t;
                  bestG = 999;
                  break;
                }
                if (g > bestG + 0.02) {
                  bestG = g;
                  best = t;
                }
              }
              if (bestG === 999) break;
            }
            turn = best;
          }
        }
      }
      if (C >= MIN_CHROMA) hue.set(id, (H + turn + 360) % 360);
      if (turn !== e.turn || rawChanged) {
        if (turn !== e.turn) changed = true;
        e.turn = turn;
        e.civ = turn === 0 ? e.raw : oklchToSrgb(L, C, H + turn);
      }
    }
    if (changed) this.settling = true;
  }

  /** Ease colours; returns true when the texture changed. */
  update(dt: number, mode: number): boolean {
    const target: [number, number, number] = [mode === 0 ? 1 : 0, mode === 1 ? 1 : 0, mode === 2 ? 1 : 0];
    const km = 1 - Math.exp(-dt * 3.5);
    let modeMoving = false;
    for (let i = 0; i < 3; i++) {
      const d = target[i] - this.modeW[i];
      if (Math.abs(d) > 0.002) {
        this.modeW[i] += d * km;
        modeMoving = true;
      } else this.modeW[i] = target[i];
    }
    if (!this.settling && !modeMoving) return false;
    const k = 1 - Math.exp(-dt * 2.5);
    const [wr, wc, wl] = this.modeW;
    let moving = false;
    const d = this.data;
    for (const [id, e] of this.entries) {
      if (id <= 0 || id > MAX_PALETTE_ID) continue;
      const cc = this.cultureColor.get(e.culture) ?? e.civ;
      const heat = lumeHeat(Math.min(1, Math.sqrt(e.lume / Math.max(1, this.maxLume))));
      const i = id * 4;
      for (let c = 0; c < 3; c++) {
        const t = e.civ[c] * wr + cc[c] * wc + heat[c] * wl;
        const diff = t - e.cur[c];
        if (Math.abs(diff) > 0.6) {
          e.cur[c] += diff * k;
          moving = true;
        } else e.cur[c] = t;
        d[i + c] = Math.round(e.cur[c]);
      }
      d[i + 3] = e.alive ? (e.war || 255) : 0;
    }
    this.settling = moving;
    this.texture.needsUpdate = true;
    return true;
  }

  /**
   * M2a war state (render-political §7.3): the player's realm (gold inner border) and the pairs of
   * polities at war (vermilion front on their shared borders). Cheap when nothing changed. Belligerents
   * get a war index (palette alpha) in id order; past MAX_WAR_IDX the rest are left out (never in
   * practice: MAX_CONCURRENT_WARS keeps the world far below it).
   */
  setWar(player: number, pairs: readonly (readonly [number, number])[], now = 0): void {
    const norm = pairs
      .filter(([a, b]) => a > 0 && b > 0 && a !== b && a <= MAX_PALETTE_ID && b <= MAX_PALETTE_ID)
      .map(([a, b]) => (a < b ? [a, b] : [b, a]) as [number, number])
      .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const key = `${player}|${norm.map((q) => q.join(",")).join(";")}`;
    if (key === this.warKey) return;
    const first = this.warKey === "";
    this.warKey = key;
    const prevPairs = this.warPairs;
    this.warPairs = new Set(norm.map(([a, b]) => a * 65536 + b));
    const ids = [...new Set(norm.flat())].sort((a, b) => a - b).slice(0, MAX_WAR_IDX);
    const prevIdx = new Map(this.warIdx);
    this.warIdx.clear();
    ids.forEach((id, k) => this.warIdx.set(id, k + 1));
    const d = this.data;
    const base = WAR_ROW0 * 256 * 4;
    d.fill(0, base, 255 * 256 * 4);
    const pl = player > 0 && player <= MAX_PALETTE_ID ? player : 0;
    d[base] = pl & 255;
    d[base + 1] = pl >> 8;
    d[base + 3] = 255;
    const setBit = (i: number, j: number) => {
      const o = base + (i * 8 + (j >> 5)) * 4 + ((j >> 3) & 3);
      d[o] |= 1 << (j & 7);
    };
    let ignite: [number, number] | null = null;
    for (const [a, b] of norm) {
      const ia = this.warIdx.get(a);
      const ib = this.warIdx.get(b);
      if (!ia || !ib) continue;
      setBit(ia, ib);
      setBit(ib, ia);
      // a war that just broke out (not on the first state seen: a resumed game's old wars stay quiet)
      if (!first && !prevPairs.has(a * 65536 + b)) ignite = [ia, ib];
    }
    if (ignite) this.ignite = [Math.round(now * 16) & 65535, ignite[0], ignite[1]];
    else if (this.ignite) {
      // keep the latest ignition while that pair is still at war (indices may have been renumbered)
      const [t16, ia0, ib0] = this.ignite;
      const a = this.idOfIdx(ia0, prevIdx);
      const b = this.idOfIdx(ib0, prevIdx);
      const na = a ? this.warIdx.get(a) : 0;
      const nb = b ? this.warIdx.get(b) : 0;
      this.ignite = na && nb ? [t16, na, nb] : null;
    }
    if (this.ignite) {
      const o = base + 4;
      d[o] = this.ignite[0] & 255;
      d[o + 1] = this.ignite[0] >> 8;
      d[o + 2] = this.ignite[1];
      d[o + 3] = this.ignite[2];
    }
    for (const [id, e] of this.entries) {
      e.war = this.warIdx.get(id) ?? 0;
      if (id > 0 && id <= MAX_PALETTE_ID) d[id * 4 + 3] = e.alive ? (e.war || 255) : 0;
    }
    this.texture.needsUpdate = true;
  }

  private idOfIdx(idx: number, m: Map<number, number>): number {
    for (const [id, k] of m) if (k === idx) return id;
    return 0;
  }

  /** Debug: player + belligerent count written by setWar. */
  warInfo(): { key: string; belligerents: number } {
    return { key: this.warKey, belligerents: this.warIdx.size };
  }

  /** sRGB colour of a culture (from the snapshot's CultureInfo list), if known. */
  cultureRgb(id: number): [number, number, number] | null {
    return this.cultureColor.get(id) ?? null;
  }

  /** Culture id a polity is painted with in the Culturas mode (0 unknown). */
  polityCulture(id: number): number {
    return this.entries.get(id)?.culture ?? 0;
  }

  /**
   * Minority culture colours for the Culturas mode: texel 65280 + k (row 255) = colour of index k (1..255).
   * Polity ids never reach that row in M1 (they are a few thousand at most).
   */
  setMinorityColors(cols: ([number, number, number] | null)[]): void {
    const d = this.data;
    for (let k = 1; k < 256; k++) {
      const c = cols[k];
      const i = (65280 + k) * 4;
      d[i] = c ? c[0] : 0;
      d[i + 1] = c ? c[1] : 0;
      d[i + 2] = c ? c[2] : 0;
      d[i + 3] = c ? 255 : 0;
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
