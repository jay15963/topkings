# M0 — Terra Bela: technical spec

Read `docs/GDD.md` §0, §2, §3, §8, §9, §10, §11 first. Art direction: **Maquete Iluminada** (GDD §9). This file fixes the module boundaries so modules can be built in parallel.

## Quality bar
Magnificent. Every element is beautiful, animated, and has sound. Target: a person opening the page says "uau" in the first second. 60 fps desktop, ≥45 fps mid-range phone (landscape). Respect `prefers-reduced-motion` (reduce motion, never remove beauty).

## Ownership (one owner per path — never edit another module's files)
| Module | Owns | Notes |
|---|---|---|
| core (lead) | `src/game/core/*`, `scripts/dev/**`, `src/ui/GameRoot.tsx`, `src/ui/GameClient.tsx`, `src/app/*`, `next.config.ts`, `CLAUDE.md`, `docs/GDD.md` | Contracts. If you need a contract change, write it in your final report; don't edit. |
| bake | `scripts/bake/**`, `data/**` (raw is gitignored), `public/data/**` | Real-Earth data pipeline. |
| render | `src/game/render/**`, `src/game/world/**`, `src/app/lab/render/**` | Map renderer, split into sub-modules (see Renderer). |
| time + HUD | `src/game/time/**`, `src/game/demo/**`, `src/game/core/names.ts` (new), `src/ui/TitleScreen.tsx`, `src/ui/TitleScreen.module.css`, `src/ui/hud/**` | Clock, Leis do Tempo, Astrolábio, date/season/era, notices, menu, title screen. |
| audio | `src/game/audio/**` | Procedural Web Audio: music, ambience, SFX. |
| pwa | `public/manifest.webmanifest`, `public/icons/**`, `public/.nojekyll`, `scripts/build-sw.mjs`, `scripts/icons.mjs`, `.github/workflows/**`, `package.json` scripts only | Installable PWA + GitHub Pages deploy. |

## Contracts (already in the repo)
- `src/game/core/types.ts` — TimeState, Speed (+ `SPEED_DAYS_PER_SECOND`), CameraState, SceneStats, ZoomBand, Notice/NoticeInput/NoticeCategory, TimeLaws, PauseReason, SfxName, Nascente/NascenteType.
- `src/game/core/bus.ts` — typed `Bus` with `GameEvents`.
- `src/game/core/paths.ts` — `assetUrl(path)`; **every fetch of `/data/...` or other public asset uses it.**
- Stubs with the public API each module must keep (signatures may gain optional params, never lose them):
  - `src/game/time/TimeController.ts` — `TimeController(bus, laws?)`, `.state`, `.laws`, `setSpeed`, `pause(reason)`, `resume`, `togglePause`, `report(NoticeInput)`, `update(dt)`, `dispose`; `DEFAULT_TIME_LAWS`.
  - `src/game/demo/omens.ts` — `OmenScheduler(bus, time, nascentes, seed?)`, `dispose`.
  - `src/game/audio/AudioEngine.ts` — `AudioEngine` with `unlock()`, `play(name, {speed})`, `setScene(AudioScene)`, `setVolumes`, `setMuted`, `suspend`, `resume`, `dispose`, fields `volumes`, `muted`.
  - `src/game/world/WorldData.ts` — `loadWorld(onProgress) → Promise<WorldData>`; `WorldData.nascentes: Nascente[]` is required (used by omens).
  - `src/game/render/WorldRenderer.ts` — `WorldRenderer(canvas, world, {onTwoFingerTap, onBandChange, onCamera, reducedMotion})`, `update(dt, time)`, `flyTo(lon, lat, widthKm?)`, `getSceneStats()`, `resize()`, `dispose()`.
  - UI: `TitleScreen({progress, ready, leaving, onStart})`, `Astrolabe({bus, time, leftHanded?})`, `TopBar({bus, time, audio})` (date/season/era on the top; menu button top-right with volumes, mute, Leis do Tempo editor, fullscreen, credits, left-hand toggle), `NoticeStack({bus, time})`.
- `GameRoot.tsx` owns the **single frame loop** (`time.update(dt)` → `renderer.update(dt, time.state)` → `audio.setScene(...)` every 100 ms) and **all sound routing**: `pauseChange` → `pause`/`seal`(auto)/`resume`; `speedChange` → `speed`; `notice` (not pausing) → `notice`; `bandChange` → `rustle`; `flyTo` → renderer.flyTo + `flyTo` sound; `sfx` event → play. UI components emit `sfx` only for `tick`, `open`, `close`. UI asks for camera moves with `bus.emit('flyTo', …)`.
- `?skip=1` in the URL skips the title screen (for screenshots/tests).

## Calendar
365-day year; day 0 of each year = northern vernal equinox. Northern seasons: 0–91 primavera, 91–183 verão, 183–274 outono, 274–365 inverno (inverted in the southern hemisphere). Sun declination = 23.44° · sin(2π · dayOfYear / 365). Starts 4000 a.S.; `yearAS = 4000 − floor(day/365)`. Season shown in the HUD = season at the camera's center latitude (M0 has no capital yet).

## Baked data contract (`public/data/`)
- All rasters are **equirectangular**, lon −180→180 left→right, lat +90→−90 top→bottom, max 4096×2048 per texture, total download for M0 ≤ ~30 MB (prefer WebP-lossless/PNG; document encodings).
- `public/data/manifest.json` documents every file: path, size, encoding (channel → meaning → value mapping), and `credits`.
- Required content: land mask (anti-aliased), elevation (land) and bathymetry (sea) with ≥ 12-bit effective precision, coast signed-distance field (km), lakes mask, glaciers/ice, climate/biome classes (or moisture + temperature proxies) for painting, months-below-freezing (snow by month), rivers as simplified polylines with rank/width (`rivers.json`), `nascentes.json` (`Nascente[]` from `types.ts`, ids stable), `veios.json` (`[{ a, b, strength, points: [[lon,lat],…] }]` least-cost paths along rivers/ridges/faults between Nascentes), and a small low-res `landmask_small` for CPU sampling (sea fraction).
- Data sources must be public domain or CC BY (Natural Earth, NOAA ETOPO, Köppen-Geiger Beck et al. or equivalent; volcano and crater coordinates as facts). Raw downloads go to `data/raw/` (gitignored). `npm run bake` is idempotent and cached.

## Renderer — "Maquete Iluminada" (GDD §3, §9, §11)

The map is a **hand-painted relief model** seen from above: saturated, chunky, readable, with oversized miniatures (trees, Nascente monuments; cities/armies come in M1/M2) and living gold Lume. The HUD keeps its illuminated-manuscript frame. Original look: no hexes, nothing copied from another game.

### Render ownership (sub-modules of `render`; one owner per path)
| Sub-module | Owns | What |
|---|---|---|
| render-core | `src/game/render/WorldRenderer.ts`, `src/game/render/core/**`, `src/game/render/terrain/**`, `src/game/world/**`, `src/app/lab/render/**` | Data loading, projection, camera rig + gestures, terrain mesh + shading, layer registry, shared uniforms, scene stats, dev hooks |
| water | `src/game/render/water/**` | Ocean/lakes surface, depth colour, waves, coast foam, sun glints, rivers |
| vegetation | `src/game/render/vegetation/**` | Procedural tree miniatures, scattering by climate, zoom-scaled levels, wind, seasons |
| lume | `src/game/render/lume/**` | Nascente monuments (6 types), Veios as flowing gold, particles, aurora (Véu) |
| atmosphere | `src/game/render/atmosphere/**`, `src/game/render/post/**` | Clouds + cloud shadows, night veil with stars and Nume constellations, Iomar edges (north/south), post-processing (bloom, tilt-shift, grade, vignette, pause look, AA) |

### Core contract (render-core writes `src/game/render/core/contract.ts` first; others only import it)
- **World units:** kilometres. Patterson projection with R = 6371 km: `x = R·λ`, `y = R·(1.0148φ + 0.23185φ⁵ − 0.14499φ⁷ + 0.02406φ⁹)`. Crop 80°N–58°S. World width `W = 2πR ≈ 40 030 km`; east–west wrap by drawing the world at x offsets ±W as needed (never a visible seam).
- **Scene axes:** ground plane is X (east) / Z (south = +Z, so north is up on screen), height is +Y in km × `uExaggeration` (a shared uniform that grows as the camera zooms in, chosen by core so relief always reads; layers must use it to sit on the ground).
- `projection.ts`: `project(lon, lat) → {x, z}`, `unproject(x, z) → {lon, lat}`, `wrapX`, GLSL chunk `PATTERSON_GLSL` (forward + inverse via a lat LUT texture or Newton), `W`, `Y_NORTH`, `Y_SOUTH`.
- `WorldAssets` (from `loadWorld`): decoded data textures (elevation, relief, masks, coast SDF, climate, ocean, snow, köppen) with correct filtering and no colour conversion (`premultiplyAlpha:'none'`, `colorSpaceConversion:'none'`), CPU samplers `heightKmAt(lon, lat)`, `isLand(lon, lat)`, `climateAt(lon, lat)`, `koppenAt`, `coastDistKm`, plus `rivers`, `riversCoarse`, `nascentes`, `veios`, `manifest`. `WorldData.nascentes` stays as the contract requires (omens use it).
- GLSL chunks exported for every layer: `WORLD_DATA_GLSL` (uniform declarations + `sampleHeightKm(lonLat)`, `groundY(worldXZ)`, `landMask`, `coastSdf`, `climate`, `snowAt(month)`), so anything placed on the terrain uses the exact same height as the terrain mesh.
- **Shared uniforms** (one object, mutated by core each frame, referenced by every material): `uAnimTime` (seconds; freezes while paused), `uRealTime`, `uPause` (0→1 eased), `uDayOfYear`, `uYearFrac`, `uSunDir` (world-space, from the real subsolar point), `uKeyLightDir` (fixed studio key from NW, for relief readability), night helpers, `uWidthKm`, `uBandBlend`, `uExaggeration`, `uCameraPos`, `uTilt`, `uWind` (direction/strength), `uCloudShadow` (texture slot atmosphere fills; core's terrain samples it), `uGyro` (tilt vector for gold specular), `uReducedMotion`.
- **Layer registry:** `interface RenderLayer { readonly name: string; readonly object: THREE.Object3D; update(f: FrameInfo): void; resize?(w, h, dpr): void; dispose(): void }`. `FrameInfo` = `{ dt, animDt (0 while paused), time: TimeState, camera: CameraState, view: { centerX, centerZ, widthKm, heightKm, tilt, visibleBoundsXZ, wrapOffsets: number[] }, uniforms, renderer, camera3: THREE.PerspectiveCamera, quality: 'low'|'mid'|'high' }`. Layers are created by factories `createWaterLayer(ctx)`, `createVegetationLayer(ctx)`, `createLumeLayer(ctx)`, `createAtmosphereLayer(ctx)`, and post by `createPost(ctx) → { render(scene, camera), resize, dispose }`; `ctx` = `{ assets, uniforms, three: { renderer, scene, camera }, quality, reducedMotion }`. WorldRenderer adds whichever factories exist (one import file `src/game/render/layers.ts`, owned by render-core, lists them) and tolerates a factory throwing (logs, keeps running).
- **Camera rig:** perspective, FOV ~30°, north always up. Tilt by zoom: 0° (top-down) for width ≥ 8000 km, easing to ~30° at 1500 km and ~45° at 150 km. Inertial pan (finger stays glued to the ground point), pinch/wheel zoom about the pointer, smooth zoom limits 40 000 → 150 km, rubber-band at the N/S crop, two-finger tap → `onTwoFingerTap`, `flyTo(lon, lat, widthKm?)` as an arc (zoom out, travel, zoom in, ~1.6–2.6 s), band changes → `onBandChange`, camera → `onCamera` (throttled ~10 Hz). Keyboard arrows/WASD pan; don't steal Space, 1–5, +/−, Tab, F, Escape (HUD keys).
- **Scene stats:** real `seaFraction`, `nightFraction`, `mountainFraction` from the view (CPU samplers), `fps` measured.
- **Quality & budget:** `quality` from device (cores/memory/DPR) and adapted at runtime by frame time (dynamic resolution 0.6–1.0 of min(DPR, 2)); phone budget ≤ ~60 draw calls, ≤ ~1.5 M triangles, GPU memory ≤ 200 MB; 60 fps desktop, ≥ 45 fps mid phone; 30 fps cap while paused/idle.
- **Dev hooks (development only):** `window.__topkingsRender = { renderer, setView(lon, lat, widthKm), setDay(day), setHour(h), step(n, dt), stats() }` and URL params read by WorldRenderer: `cam=lon,lat,widthKm`, `day=<game day>`, `hour=<0–24 local solar time at view centre>`, `paused=1`, `layers=terrain,water,…` (show only these), `quality=low|mid|high`, `freeze=<seconds>` (fixed animation time for repeatable screenshots).
- **Screenshots:** `node scripts/dev/shot.mjs <out.png> --url "/?skip=1&cam=…" [--mobile]` captures the dev server headless with real GPU WebGL (virtual time advances rAF). The in-app browser pane may be hidden, where rAF does not run; prefer the script, or drive frames with `__topkingsRender.step`.

### Look requirements per sub-module (all: beautiful, animated, saturated, readable on a 6" phone; reduced motion slows, never removes)
- **Terrain:** displaced relief mesh with seamless LOD (no cracks, no popping: morph or crossfade), bicubic height sampling + procedural detail (manifest's roughness channel) at close zoom; stylized soft-banded lighting (key light from NW for readability × real day/night from `uSunDir`, warm low sun near the terminator), rim light, cavity/ridge accents; hand-painted brush texture anchored to the world; palette by Köppen class × altitude × month (lush greens, golden savanna, warm ochre deserts, teal tundra, rock with strata on steep slopes, snow with blue shadows; seasonal snow line from `snow.png`, smoothed at speeds 4–5); forest canopy tint where vegetation will stand (so the Atlas view already reads as forest); cloud shadows from `uCloudShadow`; Ermos (Amazon, Congo, taiga) darker and richer; ice sheets sculpted white-blue.
- **Water:** sea surface at y = 0 over the bathymetry; depth colour turquoise → teal → lapis with seabed visible in shallows; animated stylized wavelets; pulsing white foam bands along coasts (coast SDF) and around islands; lakes; sun glints, and gold-tinted sparkles at night near Lume; sea ice by month; rivers as blue ribbons draped on the terrain, width by rank (coarse set at Atlas, full set closer), animated downstream flow, fading in by zoom.
- **Vegetation:** 8+ procedural species (round broadleaf, stacked conifer, palm, acacia umbrella, jungle mega-tree, birch, shrub/cactus, tundra tuft) built in code with vertex colours and faceted stylization, `InstancedMesh`; deterministic scatter from climate/Köppen/moisture/elevation/land; sizes scale with zoom (always ~12–40 px tall on screen) via multi-level placement that crossfades between levels (no popping); wind sway; seasonal colours (autumn, snow on conifers in winter); denser, darker Ermos; never on water, ice or steep rock.
- **Lume:** Nascente monuments per type (Fornalha volcano with gold lava + embers + smoke; Encontro light whirlpool/lotus; Agulha crystal-gold spire with sky beam; Fenda glowing rift with floating runes; Véu aurora curtains strongest in real northern winter; Cicatriz crater with silver-violet Forasteiro glow), scaled with zoom like miniatures, pulsing by `power`; Veios as flowing gold ribbons draped on the terrain with travelling motes; gold specular follows `uSunDir` + `uGyro`; everything freezes on pause; brighter at night.
- **Atmosphere + post:** stylized puffy clouds drifting with wind bands (trade winds E→W, westerlies W→E), big at Atlas, the camera passes through them into Campanha, writing `uCloudShadow`; night side tinted blue-violet with a translucent starry veil and gold Nume constellations above the model; north/south edges dissolve into a slow living Iomar mist; distance haze when tilted; post: bloom for Lume, tilt-shift miniature blur (strongest at Campo), saturated colour grade (warm highlights, cool shadows), vignette, pause look (−15% colour, darker vignette, eased), FXAA/SMAA; half-res where possible.


## Definition of done (M0)
`npm run build` succeeds as static export; `npm run bake` reproduces `public/data`; title screen → map with sound; Astrolábio works (pause, 5 speeds, drag-select, long-press laws, keyboard, two-finger tap); auto-pause with wax seal on an omen; notices fly the camera; seasons and day/night visibly animate; the maquete look (relief in volume, tilt with zoom, miniature forests, Nascente monuments, flowing Veios, clouds) reads as magnificent on desktop and on a phone in landscape; installable PWA; GitHub Pages workflow present.
