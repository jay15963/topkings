/**
 * Every tunable number of sim-society in one place (tuned with the headless harness so 4000 years give
 * ≥ 30 civ births and a lively but not chaotic map). Pure constants.
 */

// ---- World start (GDD §4 "Mundo inicial") ----
export const SEED_BANDS = 215;
export const SEED_CULTURES = 56;
/** Minimum spacing of the seed bands (weighted Poisson-disk). */
export const SEED_SPACING_KM = 250;
/** Minimum spacing of culture hearths (cradles). */
export const CULTURE_SPACING_KM = 650;
/**
 * Old World cluster (GDD §4 "Aglomerado do Velho Mundo", society/density.ts): in the dense core
 * (density 1) seed bands sit only DENSE_SPACING_KM apart, the darts land DENSE_SEED_WEIGHT× more
 * often and culture hearths are spaced by CULTURE_SPACING_KM × (1 − DENSE_CULTURE_SHRINK).
 */
export const DENSE_SPACING_KM = 155;
export const DENSE_SEED_WEIGHT = 5;
export const DENSE_CULTURE_SHRINK = 0.5;
/**
 * Alive-polity budgets: crowns whose capital has density ≥ DENSE_CLASS share DENSE_MAX_ALIVE, the
 * rest of the world MAX_ALIVE − DENSE_MAX_ALIVE (births are gated per class, so the cluster never
 * starves the other continents of new civs).
 */
export const DENSE_CLASS = 0.45;
export const DENSE_MAX_ALIVE = 165;
/**
 * Geographic fragmentation (frag 0..1 per crown, from the density and ruggedness — peninsulas,
 * islands, ragged coasts, mountains — of its land): span of control × (1 − FRAG_CAPACITY·frag),
 * reach in days × (1 − FRAG_REACH·frag), secession odds × (1 + FRAG_SECESSION·frag), conquest
 * and vassalage range × (1 − FRAG_RANGE·frag). Beyond FRAG_SPAN_KM from the capital, towns of a
 * fragmented realm lose loyalty (no crown holds the whole cluster together for long).
 */
export const FRAG_CAPACITY = 0.5;
export const FRAG_REACH = 0.3;
export const FRAG_SECESSION = 2.2;
export const FRAG_RANGE = 0.45;
export const FRAG_SPAN_KM = 650;
export const FRAG_SPAN_LOYALTY = 2.2;
/**
 * Turnover of the fragmented mosaic (the cluster keeps its density but its crowns come and go every
 * few centuries): succession-crisis odds × (1 + FRAG_CRISIS·frag); the stagnation breaker starts
 * after STAGNANT_YEARS × (1 − FRAG_STAGNANT·frag) at × (1 + FRAG_CRISIS·frag) its odds; collapse
 * needs only COLLAPSE_MIN_SETTLEMENTS × (1 − FRAG_COLLAPSE_SIZE·frag) towns and legitimacy below
 * COLLAPSE_LEGIT + FRAG_COLLAPSE_LEGIT·frag (odds × (1 + FRAG_COLLAPSE_CHANCE·frag)); chiefdoms of the dense class may conquer too (frag ≥ FRAG_WAR_MIN), at
 * × (1 + FRAG_WAR·frag) the odds, and may swallow up to capacity × (1 + FRAG_WAR_SLACK) towns, so
 * the winner overreaches and later breaks apart under new names.
 */
export const FRAG_CRISIS = 4;
export const FRAG_STAGNANT = 0.55;
export const FRAG_COLLAPSE_SIZE = 0.55;
export const FRAG_COLLAPSE_LEGIT = 18;
export const FRAG_COLLAPSE_CHANCE = 2;
/** A fragmented crown breaks into more, smaller successors: towns per successor × (1 − this·frag). */
export const FRAG_COLLAPSE_SPLIT = 0.4;
export const FRAG_WAR_MIN = 0.3;
export const FRAG_WAR = 1;
export const FRAG_WAR_SLACK = 0.35;
export const SEED_MIN_FERTILITY = 0.18;
export const SEED_POP: readonly [number, number] = [320, 820];
/**
 * Cradles of the great valleys: before the fertility-weighted darts, up to this many bands are seeded
 * on great-river flood plains (river level ≥ CRADLE_RIVER, fertility ≥ CRADLE_FERT; or one level
 * lower when the valley is an oasis CRADLE_OASIS more fertile than the land beside it). First one per
 * flood plain of ≥ CRADLE_MIN_PLAIN cells (Nile, Tigris–Euphrates, Indus, Ganges, Huang He,
 * Yangtze…), then Poisson-spaced along the long ones.
 */
export const CRADLE_BANDS = 56;
export const CRADLE_RIVER = 9;
export const CRADLE_FERT = 0.5;
export const CRADLE_OASIS = 0.15;
export const CRADLE_MIN_PLAIN = 10;
export const CRADLE_SPACING_KM = 250;

// ---- Demography (GDD §6) ----
/** People fed by one fully fertile cell (3×3 food sum × this = carrying capacity before stage/era). */
export const FOOD_PEOPLE = 1500;
/** Carrying capacity multiplier per settlement stage (√level, GDD "raio ≈ 30 km × √nível"). */
export const STAGE_SQRT: readonly number[] = [1, 1.41421356, 1.73205081, 2, 2.23606798];
export const CAPITAL_CAP_MULT = 1.9;
/** Capital capacity × (1 + min(TRIBUTE_MAX, settlements / TRIBUTE_PER)). */
export const TRIBUTE_PER = 26;
export const TRIBUTE_MAX = 0.5;
/**
 * Capital primacy (GDD §6, Grande Cidade 80k): the seat of an empire draws the trade of the whole
 * realm on top of the tribute, and a capital at a river mouth on the coast is a port of both worlds.
 * Without it the late-era capitals level off just under 80k and no Grande Cidade ever appears.
 */
export const EMPIRE_SEAT_BONUS = 0.3;
export const PORT_RIVER_MIN = 6;
export const PORT_COAST_KM = 40;
export const PORT_CAPITAL_MULT = 1.08;
/** Ordinary settlements share their land with neighbours (only capitals draw tribute). */
export const TOWN_CAP_MULT = 0.32;
/** Bands (hunter-gatherers) live on far less. */
export const BAND_CAP_BASE = 320;
export const BAND_CAP_FOOD = 260;
/** Logistic growth per year. */
export const GROWTH_R = 0.008;
export const BAND_GROWTH_R = 0.009;
/** Famine shrink per year when above capacity. */
export const FAMINE_SHRINK = 0.025;
/** Era multiplier of capacity: farming, irrigation, cities improve with time (4000 → 0 a.S.). */
export function eraFactor(yearAS: number): number {
  const t = (4000 - yearAS) / 3000;
  return 0.32 + 0.78 * (t < 0 ? 0 : t > 1 ? 1 : t) + (yearAS < 1000 ? 0.0002 * (1000 - yearAS) : 0);
}
/** Rural people per owned cell per unit fertility (part of polity pop, not of settlements). */
export const RURAL_PEOPLE = 14000;
/** Settlement stage thresholds with downgrade hysteresis. */
export const STAGE_DOWN_FACTOR = 0.8;

// ---- Settlement founding ----
export const FOUND_CHANCE = 0.016;
/** Crowding (pop / capacity) at which budding reaches full rate. */
export const FOUND_PRESSURE = 0.7;
export const FOUND_POP = 220;
/** Share of the source's people that leave with the new village. */
export const FOUND_SHARE = 0.12;
export const FOUND_MIN_SOURCE_POP = 1200;
/** Distance of a daughter village from its mother, km. */
export const FOUND_KM: readonly [number, number] = [105, 175];
/** Population at which a settlement buds at the base rate. */
export const FOUND_POP_REF = 3000;
export const FOUND_MIN_FERT = 0.14;
export const MAX_SETTLEMENTS = 4500;
/** Near the cap, the smallest hamlets of crowded realms fade into the countryside (slot turnover). */
export const SETTLEMENT_TURNOVER_AT = 0.92;
export const HAMLET_FADE_CHANCE = 0.02;

// ---- Bands ----
export const BAND_SETTLE_POP = 650;
export const BAND_SETTLE_FERT = 0.3;
export const BAND_SETTLE_MIN_YEARS = 12;
export const BAND_ROAM_KM = 90;
export const BAND_SPEED_KM_DAY = 4;
export const TREK_SPEED_KM_DAY = 12;

// ---- Polity stages (GDD §4 "Estágios") ----
export const TRIBE_POP = 2000;
/**
 * GDD §6g (2026-12-04): chiefdom and kingdom are reached by the people's TOTAL population (towns +
 * countryside, the "Gente" figure), not by a count of towns (the 100 km rule made 10 towns rare).
 */
export const CHIEFDOM_POP = 30000;
export const CHIEFDOM_LEGITIMACY = 40;
export const KINGDOM_TOWN_POP = 5000;
export const KINGDOM_POP = 110000;
/** A stage falls back only after this many years in a row below DEMOTE_FRAC of its threshold. */
export const DEMOTE_FRAC = 0.7;
export const KINGDOM_WRITING_YEARS = 200;
export const EMPIRE_POP = 1_000_000;
export const EMPIRE_CULTURES = 2;
/** …or this many subject settlements (GDD "3+ reinos súditos" proxy). */
export const EMPIRE_SUBJECT_SETTLEMENTS = 30;
/** Share of not-yet-assimilated land that counts as a second people. */
export const FOREIGN_LAND_SHARE = 0.08;
/**
 * Settlements a stage can govern before overextension (×(0.6 + legitimacy/125)); GDD: tribe 1–4
 * aldeias, chiefdom 3+, kingdom 8+. Overextension = settlements / capacity − 1.
 */
export const CAPACITY_SETTLEMENTS: readonly number[] = [1, 4, 10, 34, 120];
export const KINGDOM_MIN_AGE_YEARS = 100;
export const KINGDOM_LEGITIMACY = 45;

// ---- Loyalty (GDD §4 "Lealdade") ----
export const LOYALTY_LOW = 25;
export const LOYALTY_LOW_MONTHS = 60;
export const LOYALTY_EQ_BASE = 75; // 60 → 75 (2026-12-04): a calm town sits near 25–35% revolt, not ~48% (green = calm)
export const LOYALTY_EQ_GAIN = 12;
export const LOYALTY_RATE = 0.05;
export const CULTURE_LOYALTY_WEIGHT = 2;
export const SECESSION_GROUP_KM = 320;
export const MIN_POLITY_YEARS = 30;
/** Travel days to the capital are recomputed every N years (or when the realm changes). */
export const TRAVEL_EVERY = 4;
/** A polity this small is absorbed whole when a higher-stage crown's influence takes its capital. */
export const ABSORB_MAX_SETTLEMENTS = 2;
/** Vassalage: polities with ≤ this many settlements may fall under a stronger neighbour. */
export const ABSORB_SMALL = 7;
export const ABSORB_KM = 320;
export const ABSORB_RATIO = 3;
export const ABSORB_CHANCE = 0.007;
/** Years between stage changes (no flapping). */
export const STAGE_MIN_YEARS = 25;
export const UNREST_REANNOUNCE_YEARS = 40;
/** Months of low loyalty before the prenúncio (fermenting) is announced. */
export const UNREST_NOTICE_MONTHS = 24;
// ---- Revolta (GDD §6f): per-city revolt %, the deterministic uprising and the administration tools ----
/** Revolt % (= 100 − loyalty) of the yellow "risco" plate icon / of the red "levante iminente" one. */
export const REVOLT_RISK = 55;
export const REVOLT_CRIT = 100 - LOYALTY_LOW;
/** Months a town stays critical (loyalty < LOYALTY_LOW, lowMonths) before it rises. */
export const RISE_MONTHS = 60;
/** Neighbours join a rising at this revolt % or more (same culture as the rebels: JOIN_REVOLT_KIN). */
export const JOIN_REVOLT = 60;
export const JOIN_REVOLT_KIN = 50;
/** …within this many km of a risen town, and with no own garrison standing in them. */
export const JOIN_KM = 160;
/** Rebel host: this share of the risen towns' people (5 % at the critical line → 20 % at full revolt). */
export const RISING_HOST_MIN = 0.05;
export const RISING_HOST_MAX = 0.2;
export const RISING_HOST_MIN_MEN = 150;
export const RISING_HOST_MAX_MEN = 24000;
/** A failed rising leaves its towns calm (loyalty ≥ CALM_LOYALTY, no critical months) this long. */
export const CALM_YEARS = 20;
export const CALM_LOYALTY = 65;
/** Abstract (far) war of independence: monthly chance base of the crown crushing the rising. */
export const RISING_CRUSH_CHANCE = 0.035;
/** Orçamento da Corte → crown reach multiplier: level 0 (red) … BUDGET_DEFAULT (1.0) … 1 (generous). */
export const COURT_REACH_MIN = 0.7;
export const COURT_REACH_MAX = 1.3;
/** Casa do Governador: towns within this many km measure their distance from it. */
export const GOVERNOR_KM = 200;
/** Garrison: own soldier host standing (no route, no battle) within this many km of the town. */
export const GARRISON_KM = 22;
/** Garrison term (loyalty equation units): + GARRISON_BASE + men/1000 × GARRISON_PER_1000, capped. */
export const GARRISON_BASE = 0.4;
export const GARRISON_PER_1000 = 0.4;
export const GARRISON_MAX = 2;
/** Alívio de imposto: loyalty equation bonus (× LOYALTY_EQ_GAIN points); the tax share is economy/types TAX_RELIEF_MUL. */
export const RELIEF_LOYALTY = 1;
/** AI: relief on at this revolt %, off again at or below RELIEF_AI_OFF. */
export const RELIEF_AI_ON = 66;
export const RELIEF_AI_OFF = 40;
/** Crown route linking the town's Feira to the capital's: counts as a river/Veio link. */
export const ROUTE_LINK_LOYALTY = 1;
/** Founding stops at capacity × this. */
export const FOUND_CAPACITY_SLACK = 1.15;

// ---- Legitimacy / cohesion ----
export const LEGIT_FATIGUE_START = 110;
export const LEGIT_FATIGUE_PER_YEARS = 10;
export const LEGIT_FATIGUE_MAX = 34;
export const COLLAPSE_LEGIT = 20;
export const COLLAPSE_SIZE = 1.5;
export const COLLAPSE_CHANCE = 0.03;
export const COLLAPSE_MIN_SETTLEMENTS = 12;
export const COLLAPSE_SETTLEMENTS_PER_SUCCESSOR = 7;
/** Chance the main heir of a collapse keeps the old name ("Segundo Reino de X"); otherwise a new house names it. */
export const COLLAPSE_KEEP_NAME = 0.35;
/** A people holding ≥ this share of the fallen realm's towns becomes its own successor. */
export const COLLAPSE_CULTURE_SHARE = 0.12;
/** Dynastic renewal: a new house takes over a delegitimised crown. */
export const RENEWAL_LEGIT = 14;
export const RENEWAL_CHANCE = 0.12;
export const RENEWAL_TO = 46;
/** Sudden crises (succession, harvest, a weak heir). */
export const CRISIS_CHANCE = 0.004;
export const CRISIS_HIT = 24;

// ---- Vigor: expansion pressure (×emitter power) ----
export const VIGOR_MIN = 0.55;
export const VIGOR_MAX = 1.8;
export const VIGOR_STEP = 0.16;
/** Amplitude and period range (years) of each crown's seeded ambition cycle. */
export const AMBITION_AMP = 0.32;
export const AMBITION_PERIOD: readonly [number, number] = [160, 420];
/** A young house is hungry: reigns shorter than this push harder. */
export const YOUNG_REIGN_YEARS = 70;
export const YOUNG_REIGN_BONUS = 0.14;

// ---- Stagnation breaker ----
/** A realm whose area/settlements moved less than this share is "unchanged". */
export const STAGNANT_CHANGE = 0.18;
export const STAGNANT_YEARS = 220;
/** Yearly chance per century past STAGNANT_YEARS of a great crisis (legitimacy and cohesion hit). */
export const STAGNANT_CHANCE_PER_CENTURY = 0.006;
export const STAGNANT_LEGIT_HIT = 30;
export const STAGNANT_COHESION_HIT = 18;
/** Conquest: a vigorous kingdom+ may swallow a much weaker neighbouring realm whole. */
export const CONQUEST_KM = 700;
export const CONQUEST_RATIO = 2.2;
export const CONQUEST_CHANCE = 0.018;
export const CONQUEST_MAX_SETTLEMENTS = 18;
export const CONQUEST_COOLDOWN_YEARS = 35;
export const CONQUEST_MIN_VIGOR = 1.12;

// ---- Births ----
export const MAX_ALIVE = 390;
export const SOFT_ALIVE = 260;
/** Colonies have their own gate: room left under MAX_ALIVE. */
export const COLONY_ROOM = 6;
/** Secession odds scale (GDD p = popGroup/popPolity × (1 − cohesion/100) × this). */
export const SECESSION_SCALE = 1;
export const COHESION_BASE = 66;
export const EXODUS_KM: readonly [number, number] = [150, 600];
export const EXODUS_CHANCE = 0.07;
export const EXODUS_COOLDOWN_YEARS = 45;
export const EXODUS_SHARE = 0.36;
/** Crowding above which exoduses start (chance scales up to 1 at full crowding). */
export const EXODUS_CROWD = 0.45;
export const UNION_KM = 300;
export const UNION_THREAT_KM = 750;
export const UNION_CHANCE = 0.05;
export const UNION_MIN_TRIBES = 3;
export const COLONY_KM: readonly [number, number] = [260, 950];
export const COLONY_CHANCE = 0.05;
export const COLONY_COOLDOWN_YEARS = 70;
export const COLONY_POP = 1500;
export const COLONY_MIN_FERT = 0.32;
export const COLONY_SEA_KM_COASTAL = 420;
export const LAND_SEA_KM = 90;

// ---- Identity ----
export const CULTURE_SPLIT_YEARS = 150;
export const CULTURE_SPLIT_KM = 480;
export const CULTURE_SPLIT_CHANCE = 0.04;
/** Regional dialect split: settlements this far from the capital may drift into a daughter culture. */
export const REGION_SPLIT_KM = 430;
export const REGION_SPLIT_CHANCE = 0.015;
export const CULTURE_FRONT_CHANCE = 0.2;
/** Settlement cells keep their culture far longer (old towns remember who founded them). */
export const CULTURE_TOWN_CHANCE = 0.012;
export const TOTEMIC_UNTIL_YEAR_AS = 1500;

// ---- Lume (GDD §8) ----
/** Monthly extraction of a held Nascente (fraction of full power), ×2 in the core, ×stage. */
export const LUME_EXTRACT = 0.000035;
export const LUME_STAGE_MULT: readonly number[] = [0.2, 0.45, 0.8, 1.3, 1.8];
export const LUME_REGEN = 0.00025;
export const LUME_DARK_AT = 0.04;
export const LUME_RELIGHT_YEARS: readonly [number, number] = [40, 120];
export const LUME_RELIGHT_LIVE = 0.55;
export const LUME_UNITS = 100;
export const NUME_HOLD_YEARS = 150;
/** Minguante: each Nascente fades over this many months once its turn comes. */
export const MINGUANTE_FADE_PER_MONTH = 0.025;

// ---- Rascunhos ----
export const RASCUNHO_BLOCK_KM = 260;
/** Banks of a river of this level or more (cell + 8 neighbours) stay outside the guard... */
export const RASCUNHO_BANK_RIVER = 6;
/** ...beyond this distance from the Rascunho (user report 2026-12-04). */
export const RASCUNHO_BANK_KM = 120;

// ---- Povos que chegam (GDD §4, decision 2026-11-29) ----
/** No new peoples arrive at or after this a.S. year (the Silêncio is Year 0). */
export const ARRIVAL_STOP_YEAR_AS = 1;
/** Per crown per year: odds × min(1, Σ fertility of the free land along its border / ARRIVAL_FRONT_REF). */
export const ARRIVAL_CHANCE = 0.0045;
export const ARRIVAL_FRONT_REF = 22;
/** Rarer arrivals in empty fertile land far from everyone (per year, world). */
export const ARRIVAL_FAR_CHANCE = 0.05;
export const ARRIVAL_FAR_FREE_CELLS = 9;
/** World caps: arrivals per year, peoples on the move at once, alive share of SOFT_ALIVE allowed. */
export const ARRIVAL_MAX_YEAR = 2;
export const ARRIVAL_MAX_ACTIVE = 8;
export const ARRIVAL_ALIVE_SHARE = 0.94;
/** Where they appear: this far beyond the free border (km). */
export const ARRIVAL_ORIGIN_KM: readonly [number, number] = [200, 480];
/** Where they found their own people outside (km from the border cell they head for). */
export const ARRIVAL_OUTSIDE_KM: readonly [number, number] = [40, 170];
/** Trek length in days (a few days to months): speed = distance / days, clamped. */
export const ARRIVAL_TREK_DAYS: readonly [number, number] = [18, 160];
export const ARRIVAL_POP: readonly [number, number] = [500, 1600];
/** Border-strip cells the minority marks when it settles inside (contiguous, edge cells only). */
export const ARRIVAL_STRIP_CELLS = 7;
/** Starting loyalty of the settled minority (the culture distance then pulls it down). */
export const ARRIVAL_LOYALTY = 42;
/** Chance the arrivals' culture derives from the host's (else a brand-new root culture). */
export const ARRIVAL_KIN_CHANCE = 0.4;

// ---- Poleis (rugged peninsulas / islands of the Old World cluster fragment into city-states) ----
/** rugged × density above which a town feels the polis pull. */
export const POLIS_MIN = 0.12;
/** Loyalty-equation penalty at full polis pull (pull = min(1, polis / POLIS_FULL)), × min(2, capKm / POLIS_KM − 1).
 *  Strong on purpose: ~120 km from the capital in a rugged dense land is enough to drift free. */
export const POLIS_LOYALTY = 5;
export const POLIS_FULL = 0.3;
/** Ruggedness of a straight coast (half sea around: density.ts gives ~0.49); the polis pull counts only what is above it. */
export const POLIS_STRAIGHT_COAST = 0.5;
export const POLIS_KM = 60;
/** Extra pull when the town and its capital are on different shores (a sea or a high range between). */
export const POLIS_SPLIT_LOYALTY = 2;
/**
 * M2 carry-over "Grécia em cidades-estado": a rising in polis land takes only its own valley — the
 * restless towns within this many km of each other — instead of every restless town of the league
 * (SECESSION_GROUP_KM), so leagues break into city-states of one to three towns.
 */
export const POLIS_GROUP_KM = 55;
