# M1 — Atlas Vivo: technical spec

Read `docs/GDD.md` first: §0 (M1 row + **"M1 sem dinastia"**), §2 (cadence, throttle), §3 (**Fronteiras de tinta viva**), §4 (all), §6 (settlements, Legado), §8 (Lume, Numes, Rascunhos, calendar, Silêncio), §9 (cidades, névoa de gesso), §10, §11. `docs/M0-SPEC.md` still governs the renderer (contract, shared uniforms, layer registry, **fixed-size placement**). This file fixes scope, architecture, contracts and ownership so five builders work in parallel.

## Rules that never bend
- Text in **pt-BR**, code/comments in English. Only canonical lore names (GDD §8). No real nations, ideologies, religions or symbols; nothing copied from other games/franchises.
- **Fixed world size in km** for cities, camps, Rascunhos, monuments (contract `fixedPlacement` / GLSL `fixedSizeWorldPos`). Only vegetation scales with zoom. Stars/clouds/Lacuna only at Atlas zoom (`uSkyFade`). Speeds 4–5: always day, no clouds (`uDayLock`, `uCloudAmount`).
- **Magnificent**: every new thing on screen is animated, every new event has a sound. No ugly placeholder ever reaches the screen (stubs render nothing).
- **Determinism**: the sim uses only the seeded xoshiro128** (`createRng`/`mixSeed` from `src/game/core/names.ts`). No `Math.random`, no `Date`, no wall time in sim logic, no `Math.sin/cos/exp/log/pow/atan2` in state-affecting code (use tables or `+ − × ÷ sqrt floor` polynomials: cross-engine V8/JSC identical). Fixed iteration order (cell index, then id). Typed arrays. Same TS runs in the Worker and headless in Node.
- Sim code (`src/game/sim/**`) imports only `src/game/sim/**`, `src/game/core/{types,names}.ts` (and `src/ui/hud/flags/filter.ts`, pure) with **relative** paths, and uses only erasable TS (no enums, no namespaces, no parameter properties in sim/world and sim/society) so `node --experimental-strip-types` also works.
- No `window`/three at module top level; assets via `assetUrl()` (main thread) or `basePath` from the init message (worker). Static export: no server features, no SharedArrayBuffer.
- One heavy command at a time per agent; never start a dev server or `next build`. `npx tsc --noEmit` + eslint on your paths before handing back. Keep the app compiling at every step.

## 1. Scope

### Must (exit criterion of M1)
1. **World start (4000 a.S.)**: fertility map (climate × river proximity × coast × (1 − slope)); weighted Poisson-disk ~250 km → **~40 cradle cultures, ~150 bands**. Seeds shareable (`mundo#A7F3`, `?seed=A7F3`).
2. **Influence field "tinta viva"** in a Worker: GDD §3 emitters, terrain costs, rivers, Veios, hysteresis (challenger P > ctrl × 1.25 for 30 ticks), contested ±20 %, frontier/core, authority = travel days vs reach (6/10/18/35 days).
3. **Polity stages** band → tribe → chiefdom → kingdom → empire with GDD §4 thresholds (simplified "writing" = kingdom needs a town ≥ 5k and age ≥ 200 years; "leader prestige" = legitimacy ≥ 40).
4. **Births**: exodus (overpopulated band, 150–600 km), tribal union (stamp), secession (crack) incl. **collapse** into 3–8 successors, **AI colonization** of empty fertile land. Instant basin transfer + animation, then the CA settles.
5. **Loyalty** per settlement monthly, GDD formula simplified to: `+0.04·legitimacy − 1.5·max(0, days/reach − 1) − 0.8·culturalDistance − 0.5·overextension + 1·riverOrVeioLinked`; < 25 for 5 years → flood-fill group → secession with probability `(popGroup/popPolity) × (1 − cohesion/100)`; min. 30 years of life per polity; **prenúncio** (unrest flag/glow) 5–20 years before.
6. **Identity**: procedural languages with 2–4 sound changes on cultural split; civ names = invented root + **pt-BR descriptor** ("Reino de Toruma", "Liga Livre de Vessa", "Nova Karum", "Segundo Império de Oru"), profanity/real-name filter (`isAcceptableName`); hereditary **flags** (division + 2–3 tinctures + 1 of 40 glyphs; rebel inverts, union quarters, colony canton, totemic before ~1500 a.S.) + hate-symbol filter; **OKLCH colours** with lineage (daughters ±20–40° hue, neighbours ΔE_OK ≥ 0.10, colour-blind check); **curved labels** at Atlas/Campanha.
7. **Lume**: polities whose territory holds a Nascente capture its Lume (stock + income); extraction **depletes** it (core extracts more); a depleted Nascente is dark for decades then relights. From **500 a.S. (Minguante)** Nascentes fade one by one.
8. **Numes**: a civ that holds/worships a Nascente for generations (~150 years) gets **1 Nume** (name in its language + pt-BR epithet by Nascente domain); when its language/culture splits the Nume **splits with it** (sound-changed name).
9. **Ermos** (Amazônia, Congo, taiga, Saara Verde) with **Rascunhos fixed** in them (they block colonization; no hunting/taming in M1).
10. **Terra incógnita = sea of painted clouds (USER DECISION 2026-11-29, replaces the gesso fog; GDD §9 "Desconhecido")** covering unexplored LAND AND SEA for the followed band's lineage (controlled or seen ≤ ~300 km beyond the border); colour bleeds in when revealed; "Revelar o mundo" in the menu; onboarding "Escolha um bando para acompanhar" + "Escolher por mim" (most fertile).
11. **City miniatures** growing with population in **5 stages** (acampamento → aldeia → vila → cidade → grande cidade/capital), **fixed km size**, per style (adobe, timber, stilts, stone, hide, reed) and civ palette; lights at night, smoke, growth animation; band camps.
12. **Crônica** with causes, pt-BR templates, filters and **tap-to-fly**; civ card on tap; notices for births.
13. **The Lacuna** growing in the night sky from 500 a.S. (Atlas only), eating stars and constellations.
14. **Minimal Year-0 ending**: at the Silêncio the gold fades/peels, colour drains to sepia (~30 s sweep), choir stops mid-note + quill; then **Crônica + Legado** screen (Sangue, Terra, Filhas, Memória, Fratura Resistida).
15. **Headless tuning harness** (`npm run sim -- --seed A7F3 --years 4000`; Node 24 native TS + `scripts/sim/register.mjs` resolve hook, no `tsx` dependency).

### Nice if time (in this order)
Map mode **Culturas** with the slow culture front (~1 cell / 5 years) and "fermenting" overlay; Árvore das Nações (lineage tree) in the civ card; Nume constellations from `constellationSeed` in the night veil; automatically named Eras in the Chronicle; plantation patchwork and desire-roads around cities; Saara Verde drying 3500–2500 a.S. tied to Lume; timelapse raster every 25 years.

### Not in M1
Playing as a dynasty (the followed band is only watched), armies/routes/battles/sieges/war UI, economy UI and resources other than abstract pop/food/Lume, Ideas, Prodígios, Profecia, Rei-Nume/Mandato, heroes, hunting/taming Rascunhos, federations/personal unions/succession wars/steppe/warlords (types reserved), Século Calado speed locks, Elipse, Desmandato epilogue, Livro do Silêncio timelapse export, save/load.

## 2. Simulation architecture

### 2.1 Grid
1024 × 512 equirectangular, pixel-is-area, row 0 = north, column 0 = lon −180 (`SIM_W`, `SIM_H`, `simCellOf/simLonOf/simLatOf` in `src/game/sim/types.ts`). Cell = 0.3516°: **39.09 km N–S**, E–W = 39.09·cos(lat) km (`grid.cellKmX[row]`). Rows outside 80°N–58°S are inert. 8-neighbourhood with E–W wrap.

### 2.2 Static data — decision: **bake a compact sim pack** (owner: sim-world)
Decoding the 4096² WebPs in a phone worker costs ~200 MB and seconds, and Node cannot decode WebP without sharp. So sim-world adds a bake step `scripts/bake/steps/simgrid.mjs` (sharp, reading the already-baked `public/data/*` rasters — no raw downloads needed) that writes **`public/data/sim/grid.bin`** and a `manifest.json` entry:
- Header (little-endian): magic `"TKSG"`, u16 version 1, u16 W, u16 H, u16 channelCount, then `channelCount` × {u8[8] name, u8 type (0 u8, 1 i8, 2 i16)} then the planes, row-major. The whole file is **gzip**-compressed (decompress with `DecompressionStream("gzip")` in the worker and in Node ≥ 18 — the same code path). Target ≤ 1.5 MB.
- Channels: `land` u8 (dry-land fraction; lakes are water), `elev` i16 (m), `slope` u8 (deg × 4), `koppen` u8, `temp` i8 (°C annual mean), `moist` u8, `river` u8 (0 none, 1..12 = 12 − rank of the largest river crossing the cell, rasterized from `rivers.json`), `coast` i16 (signed km to the ocean coast, + inland, ±150), `ice` u8.
- Derived at worker start (cheap, < 150 ms desktop): `terrain` class, `cost` (GDD table + river ×0.6 + Veio ×0.7), `veio` (rasterize `veios.json`), `nascenteCell` (`nascentes.json`), `ermo` regions, `fertility`, `playable`. Fertility weights are constants exported by sim-world for tuning.

### 2.3 Tick, cadence, order (fixed)
1 tick = 1 day. Per day `d` (Simulation, sim-world):
1. `society.daily(d)` — band migration, exodus movement, transfers queued.
2. if `d % 5 == 0`: `society.fillEmitters(sink)` → `field.step(d)` → `society.afterInfluence(d)` (flips, area, captures, contacts, fog).
3. month boundary (`MONTH_START_DAY` of `src/game/time/calendar.ts`): `society.monthly(d)` — loyalty, food, Lume extraction.
4. `dayOfYear == 0`: `society.yearly(d)` — demography (logistic growth, cap = food in radius 30 km × √stage), stage changes, births, culture drift, languages/Numes, Lacuna/Minguante timeline, Chronicle; then **yearly checksum** (FNV-1a over field owner/ctrl quantized + society.checksum) → `checksum` message.
5. Day `SILENCE_DAY` (= 4000 × 365): the worker stops and posts `ended`.

### 2.4 Influence field (sparse CA, sim-world)
- State: `owner` Uint16, `ctrl` Float32 (GDD units; core ≥ 100, frontier < 25), challenger id Uint16 + counter Uint8 per cell, `flags` Uint8 (`FIELD_FLAG`).
- Emitters (society): camp 25, village 45, town 80, city 130, capital +30. A cell's support = max over neighbours of `ctrl_n − cost(n→cell)` for the neighbour's owner (cost per 39-km cell, scaled by `cellKmX/cellKmY` E–W); ctrl relaxes toward support at a rate so that **plains advance ~1 cell / 1–3 years, mountains ~1 cell / 10–30 years, deserts stall**; with no support ctrl decays and the cell becomes unowned. Core +1/year while authority > 0.5.
- Hysteresis: a challenger with P > ctrl × 1.25 for 30 influence ticks flips the cell (`flipped`), contested within ±20 % (`contested`).
- **Sparse**: only cells in the active set (frontier, changed last tick, or near an emitter that changed) are visited; a stable interior is never touched. Bitset + compact index list, no per-tick allocation.
- `assign()` = instant basin transfer (secession/union/colony); `basin()` / `travelDays()` = bounded Dijkstra (binary heap on typed arrays) at 15 km/day × cost/10, Veios faster.

### 2.5 Performance budget
4000 years at speed 5 = 1,460,000 days in ~4000 s → **365 days/s**. The worker owns one core; target ≤ 50 % of it on a mid phone (~4× slower than a desktop). Desktop Node budgets (harness):
- **≤ 0.35 ms per simulated day on average** over the whole run (full 4000 years ≤ ~8.5 min); influence tick ≤ 1.2 ms p95; yearly step ≤ 15 ms p95; snapshot build ≤ 3 ms.
- No allocation per tick (pools, typed arrays, reusable heaps). Events/objects only on rare events.
- If the worker lags, the clock throttles (never skips days): `SimClient.throttle` lets the clock lead the worker by at most `MAX_LEAD_DAYS` (20); the Astrolábio already shows `effectiveDaysPerSecond`.

### 2.6 Determinism and ownership inside the worker
Contracts in `src/game/sim/types.ts` ("Worker-internal contracts"): `SimGrid`, `InfluenceField`, `EmitterSink`, `SimWorldApi` (sim-world implements) and `SocietyApi` (sim-society implements). The **fog of the followed lineage** and "Revelar" are view state: they never feed back into the sim (same seed ⇒ same history whoever you follow). Determinism test: harness runs the same seed twice with different slice sizes and compares every yearly checksum.

## 3. Worker protocol (`src/game/sim/protocol.ts`)
- main → worker: `init {protocol, seed, basePath, startDay?}`, `advance {toDay}` (simulate through floor(toDay); idempotent; never backwards), `setFollow {polityId}`, `setReveal {reveal}`, `setView {wantCulture}`, `query {qid, query}`, `release {buffers}`.
- worker → main: `ready {static, snapshot}`, `progress {simDay}` (after every slice, ≤ 60 Hz), `snapshot {snapshot}`, `queryResult {qid, result}`, `checksum {yearAS, checksum}` (yearly), `ended {day, followLineage, stats}`, `error`.
- Slices: the worker simulates for ≤ `WORKER_SLICE_MS` (12 ms) then yields (MessageChannel/`setTimeout(0)`) so messages are handled.
- **Snapshot cadence**: at most every 100 ms of wall time and only if ≥ 1 influence tick happened since the last; immediately (≥ 50 ms apart) after a birth/transfer; once after `advance` completes when the clock is paused.
- **Size budget per snapshot**: `field` RGBA8 1024×512 = 2 MB (pooled, `SNAPSHOT_POOL` = 3, transferred); `fog` 0.5 MB only when changed (≤ 2 Hz); `culture` 1 MB only when changed and at most yearly (every snapshot if `wantCulture`, still only when changed); settlements SoA ≤ 150 KB; polity table (≤ ~400 alive) ≤ 150 KB structured clone. The main thread returns buffers with `release` (WorldRenderer → `onSnapshotRelease` → `SimClient.release`). If the pool is empty the worker waits for a release (never allocates beyond the pool).
- Field encoding: R,G = owner (R + 256·G), B = ctrl saturating 0..255, A = `FIELD_FLAG` (contested 1, core 2, frontier 4, flipped 8, transfer 16, occupied 32, unrest 64). `flipped`/`transfer` are one-shot per snapshot; `dirty` = changed rect since the previous snapshot.

## 4. Types (`src/game/sim/types.ts`)
`PolityInfo` (id, parent, lineage, culture, language, nume, stage, birth kind, born day, root/name/shortName, colour sRGB + OKLCH, `FlagSpec`, capital, pop, area, settlements, lume, legitimacy, cohesion, unrest, `LabelSpec`), `SettlementBlock` (SoA: id, lon, lat, stage 0–4, pop, polityId, cultureId, style, flags, foundedDay) + `SettlementName` deltas, `CultureInfo`, `LanguageInfo`, `FlagSpec` (15 divisions, 10 tinctures, 40 glyphs, canton, quarters, totemic), `NumeInfo`, `NascenteLive`, `ErmoInfo`, `RascunhoInfo`, `ChronicleEvent {id, day, yearAS, type, actors[], actorNames[], lineages[], place{lon,lat,name}, causes[{kind,text,weight}], title, text (pt-BR), importance 0–3, category}`, `TransferFx`, `LegacyScore`, `WorldClock {lacuna, lumeTotal, silenced}`, `SimSnapshot`, `SimStatic`, `SimQuery`/`SimQueryResult` (`at`, `polity`, `lineage`, `legacy`, `stats`). Constants: `TERRAIN_COST`, stage labels/reach, `SETTLEMENT_STAGE_POP`, `CIV_BIRTH_KINDS`, `BIRTH_EVENT_TYPES`, `MAP_MODES`.

Chronicle text rules (sim-society): every event has `title` (notice, ≤ 40 chars, e.g. "Nasce o Reino de Toruma") and `text` (one sentence in the GDD §4 style, with the year "Em 2311 a.S., …", the actors' names at the time and the top 1–2 causes). Importance: 3 = kingdom/empire birth or collapse, Lacuna, Silêncio; 2 = any civ birth, Nume born/split, Nascente captured/depleted by a kingdom+; 1 = stage up, city grows to cidade+; 0 = trivia.

## 5. Bus and core types (additive)
`src/game/core/bus.ts` adds: `simReady`, `simSnapshot` (hot path, cheap handlers only, never keep buffers), `chronicleEvent`, `civBorn`, `transfer`, `followBand` (UI → GameRoot; `polityId` 0 = "Escolher por mim"), `followChanged`, `revealWorld`, `mapMode`, `mapTap` (renderer single tap), `civSelect`, `chronicleToggle`, `silence {phase begin|sweep|end, t}`, `simLag`.
`src/game/core/types.ts` adds `NoticeInput.eventId/kind/polityId` and `SfxName`s `stamp, crack, colony, cityGrow, reveal, lumeGain, lumeFade, numeBorn, follow, lacuna, silence` (placeholder routing to existing voices in `audio/engine/sfx.ts` until ui-audio delivers).
**Event routing (GameRoot, lead)**: snapshot → `renderer.pushSimSnapshot` → bus `simSnapshot`; each event → `chronicleEvent` (+ `civBorn`), `sfxForEvent` and `noticeForEvent` (`src/game/demo/simEvents.ts`: followed lineage → its category through the Leis do Tempo; elsewhere only importance ≥ 2 births or 3 → "civBirth"/"distant"); transfers → `transfer`. Worker `ended` → auto pause, `silence` begin → 30 s sweep (`renderer.setSimView({silence})`) → `silence` end (Year-0 screen).
**Integration decisions (lead, 2026-11-29)**:
- Notice categories (GDD §2 Leis do Tempo): followed lineage → the event's own category; a civ birth whose place is ≤ `NEAR_BIRTH_KM` (700 km ≈ 30 travel days + realm radius) from a capital of the followed lineage → `civBirth` (Frear); every other shown event → `distant` (Avisar), so distant news never slows speed 5. Event sounds pass an `SfxGate` (≥ 1.2 s between non-followed, non-importance-3 voices).
- M0 demo omens run only with `?sim=0`; with the worker every notice is a real Chronicle event.
- Clock: waits (throttle 0) until the worker's first snapshot (so `?day=N` fast-forwards history before the clock runs; 10 min safety cap), then `SimClient.throttle`; `TimeController.setEndDay(SILENCE_DAY)` stops it at Year 0. `SimClient.onLag` → bus `simLag`.
- `attachSimHud(bus)` is called in `useCore` (events behind the title screen are kept); `audio.setScene` gets `lacuna` (snapshot clock) and `silence` (sweep 0..1, 1 after the end); the ending's auto pause skips the wax-seal sound.
- Lume monuments, medallions and particles read `tNascenteLive` by **array index** of `nascentes.json` (GLSL `nascenteLive(idx)` in WORLD_DATA_GLSL): drained Nascentes go dark/tarnished, dying ones gutter.

## 6. Render hooks (architect wrote them; owners only set values / replace the stub chunks)
- `LayerContext.sim: SimFeed` (contract.ts): `snapshot`, `version`, `static`, `mapMode`, `reveal`, `followPolity`, `followLineage`, `selectedPolity`, `silence`, `sinceSnapshot`. Poll `version` in `update()`; **copy/upload** what you need during that update (buffers are released to the pool when the next snapshot arrives). If two snapshots arrive between frames, WorldRenderer merges one-shot data (transfers, events, flipped/transfer bits) into the newer one.
- New shared uniforms (defaults = no-op): `tSimField`, `tSimPalette`, `tPoliticalA/B`, `uPolitical`, `uMapMode`, `uPoliticalParams` (render-political); `tGesso`, `uGesso` (fog); `uLacuna` (sky; stars eaten in atmosphere's veil via GLSL `lacunaMask(sky)`); `uSepia`, `uSepiaFront`, `uSilence` (sky; post composite calls `year0Post`); `tNascenteLive`, `uNascenteLiveCount` (sky fills; lead wires lume monuments to read it).
- GLSL in `WORLD_DATA_GLSL`: `simUv`, `simCell(ll)`, `simOwnerAt(ivec2)`, `simPolityColor(id)`, `gessoAt(ll)`, `lacunaMask(sky)`.
- **Builder-owned chunks compiled into M0 shaders** (keep the signatures):
  - `src/game/render/political/glsl.ts` `POLITICAL_TERRAIN_GLSL`: `vec3 politicalAlbedo(col, ll, xz, kmpp, land)` (before lighting: watercolour fill with pigment pooled in the 0–8 px border band, ink line 1.5–2.5 px, contested hatch, dimmed by `1 − gessoAt`) and `vec3 politicalLit(lit, ll, xz, kmpp, land, day)` (after lighting: wet-edge glow 5 s on new land, unrest glow). Terrain calls them.
  - `src/game/render/fog/glsl.ts` `GESSO_GLSL`: `vec3 gessoAlbedo(col, ll, xz, land)` — no derivatives (also runs in the tree vertex shader). Terrain and trees call it.
  - `src/game/render/sky/glsl.ts` `YEAR0_POST_GLSL`: `vec3 year0Post(c, uv)` — post composite calls it after the pause look.
- `RENDER_ORDER` adds `political 18, cities 25, rascunhos 26, politicalFx 48, labels 55, lacuna 72, silence 85`; `SKY_VEIL_ALT_FACTOR`, `skySpaceX()` for anything drawn in the night veil's sky space.
- `WorldRenderer` options `onTap` (single tap → bus `mapTap`) and `onSnapshotRelease`; methods `setSimStatic`, `pushSimSnapshot`, `setSimView`, getter `sim`.
- Layer registry (`layers.ts`): `political`, `cities`, `fog`, `rascunhos`, `sky` (stubs return null; `?layers=` filters them by these names).

### Look requirements
- **Political**: watercolour wash in the civ colour pooled at the border (never flat fill), crisp ink line that wobbles slightly (world-anchored noise), soft contour from bilinear owner weights + low-frequency noise; jump-flood distance to border (`tPoliticalA`); contested hatch; **stamp** (union: wax seal pressing down, ink spreading outward over the basin, ~1.2 s) and **crack** (secession: a crack races along the new border, the piece's colour bleeds into the new hue, ~1.5 s); wet edge glows 5 s on gained land; curved labels in world space (letters fixed km height along `LabelSpec` spine, serif small caps, ink with gold outline for kingdoms/empires; Atlas/Campanha only, fade in Campo); palette eased when colours change; mode Culturas/Lume crossfade (Lume: gold heat on captured Nascentes and Lume stock).
- **Cities**: per stage a recognizable silhouette (camp: hide tents + fire; aldeia: 5–9 huts + field; vila: palisade, 15–30 houses, temple; cidade: stone walls, towers, 40–80 houses; grande cidade/capital: double walls, palace, temple of the Nume with gold roof); style per biome; roofs tinted by civ colour; sizes in km (camp ~3 km, aldeia ~5, vila ~8, cidade ~12, grande ~18 footprint), instanced, ≤ 6 draw calls; scaffolding + dust when a stage is gained, buildings rising one by one; chimney smoke; window lights at night (bloom); band camps follow migrations smoothly.
- **Fog**: unexplored land = white plaster with the relief visible (lit), faint pencil contour lines; revealed edges bleed pigment in like wet paint (~1.5 s); trees in fog are plaster too; sea stays painted.
- **Sky**: the Lacuna a slowly widening void with a thin violet-ink rim, stars near the edge drawn inward and swallowed; Atlas-only, night-only, frozen on pause; Rascunhos as half-painted sculptures with pencil lines, slow breathing idle; Year-0: a white line of light sweeps the globe in 30 s, gold leaf peels up as particles, colour drains to sepia/iron-gall behind the front.

## 7. Ownership (one owner per path — never edit another's files; ask in your report)
| Role | Owns | Delivers |
|---|---|---|
| **sim-world** | `src/game/sim/world/**`, `src/game/sim/Simulation.ts`, `src/game/sim/worker.ts`, `src/game/sim/SimClient.ts`, `scripts/sim/**`, `scripts/bake/**` (new `steps/simgrid.mjs` + registration), `public/data/sim/**` + its `manifest.json` entry, `package.json` devDependency `tsx` + script `"sim": "tsx scripts/sim/run.ts"` | grid pack + loader (`loadSimGrid`, `fetchDataSource`, Node `fsDataSource`), influence CA (`createInfluenceField`), Simulation loop/checksums/snapshots (labels via cell moments/PCA per polity, fog = lineage controlled ∪ 300 km), worker slices + pool, SimClient, harness |
| **sim-society** | `src/game/sim/society/**` | `createSociety(world)` implementing `SocietyApi`: bands/cultures seeding, settlements + demography, stages, births, loyalty, identity (languages, names, flags via `isFlagAcceptable`, OKLCH lineage colours), Lume capture/depletion, Numes, Ermos + Rascunhos placement, Chronicle templates (pt-BR), Lacuna/Minguante/Year-0 timeline, Legado |
| **render-political** | `src/game/render/political/**` | `createPoliticalLayer(ctx)` + `POLITICAL_TERRAIN_GLSL` |
| **render-world2** | `src/game/render/cities/**`, `src/game/render/fog/**`, `src/game/render/sky/**` | `createCitiesLayer`, `createFogLayer` + `GESSO_GLSL`, `createSkyLayer`, `createRascunhosLayer` + `YEAR0_POST_GLSL` |
| **ui-audio** | `src/ui/hud/**` (new files + additions to TopBar/MenuPanel/NoticeStack), `src/game/audio/**` | `Chronicle`, `CivCard`, `MapModeToggle`, `FollowOnboarding`, `Year0Screen`, `flags/Flag` + `flags/filter` (`isFlagAcceptable`, also used by sim-society), menu "Revelar o mundo" (emit `revealWorld`), keys C/M; sounds for every new `SfxName` + `AudioScene.lacuna/silence` drone |
| **lead / architect** | `docs/**`, `src/game/sim/protocol.ts`, `src/game/sim/types.ts`, `src/game/core/**`, `src/ui/GameRoot.tsx`, `src/game/time/**`, `src/game/demo/**`, `src/game/render/WorldRenderer.ts`, `src/game/render/layers.ts`, `src/game/render/core/**`, M0 render modules (terrain, water, vegetation, lume, atmosphere, post) for hook wiring | contracts, wiring, integration, retiring M0 omens, lume reading `tNascenteLive` |

Entry points already exist as compiling stubs with their final names; replace the bodies, keep the exports. Contract changes: write them in your report — the architect applies them.

## 8. Definition of done (M1)
- **Pace**: `npm run sim -- --seed A7F3 --years 4000` on the dev desktop: ≤ 0.35 ms/day average and the per-phase p95s of §2.5; in the browser at speed 5 the Astrolábio's effective rate stays ≥ 350 days/s for the whole run on desktop with `?quality=low` and CPU ×4 throttling (Chrome DevTools) as the phone proxy — i.e. **4000 → 0 in ≤ ~70 min on a phone without losing pace**.
- **Life**: the harness prints ≥ **30 civ births** (`CIV_BIRTH_KINDS`) per seed for 3 seeds (A7F3, 0001, BEEF), every stage reached by 0 a.S., ≥ 10 Numes, ≥ 5 Nascentes depleted, kingdoms on ≥ 4 continents, no polity count explosion (alive ≤ 400).
- **Determinism**: identical yearly checksums for two runs with different slice sizes, and between Node and the browser worker (first 200 years compared via `checksum` messages).
- **Looks alive** (screenshots, desktop + mobile landscape): Atlas at 2500/1500/800/0 a.S. with ink borders, labels and cities; a stamp and a crack mid-animation; Campanha close-up of a capital at night; fog with plaster and bleeding edge; the Lacuna at 200 a.S.; the Year-0 sweep and the Legado screen. Someone from outside watches 2 minutes at speed 5 and says it looks alive.
- `npx tsc --noEmit`, eslint and `npm run build` (lead only) pass; no console errors.
