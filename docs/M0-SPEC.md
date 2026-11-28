# M0 — Terra Bela: technical spec

Read `docs/GDD.md` §0, §2, §3, §8, §9, §10, §11 first. This file fixes the module boundaries so modules can be built in parallel.

## Quality bar
Magnificent. Every element is beautiful, animated, and has sound. Target: a person opening the page says "uau" in the first second. 60 fps desktop, ≥45 fps mid-range phone (landscape). Respect `prefers-reduced-motion` (reduce motion, never remove beauty).

## Ownership (one owner per path — never edit another module's files)
| Module | Owns | Notes |
|---|---|---|
| core (lead) | `src/game/core/*`, `src/ui/GameRoot.tsx`, `src/ui/GameClient.tsx`, `src/app/*`, `next.config.ts`, `CLAUDE.md`, `docs/GDD.md` | Contracts. If you need a contract change, write it in your final report; don't edit. |
| bake | `scripts/bake/**`, `data/**` (raw is gitignored), `public/data/**` | Real-Earth data pipeline. |
| render | `src/game/render/**`, `src/game/world/**` | Map renderer, camera, gestures, world loading. |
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

## Renderer requirements (see GDD §3, §9)
Display projection Patterson, cropped ~80°N–58°S, seamless east–west wrap; smooth inertial pan, pinch/wheel zoom from whole world (~40 000 km) to ~150 km, three crossfading zoom bands; illuminated-atlas look: parchment, Imhof hillshade (light from NW), watercolour biome tints by season, snow by month with noise edge, engraved water-lining along coasts, animated foam, depth gradient, flowing rivers, gold-leaf Veios flowing and Nascentes glowing with sparkle particles, specular gold reacting to pointer/gyro, drifting clouds with shadows (fade when zoomed in), real day/night terminator with ultramarine night, stars and golden constellations, settlement-free M0, sea marginalia (procedural sea beasts / cartouches / compass rose) when zoomed out, paper grain, vignette, colour grade. Paused: everything animated freezes, colour −15%, darker vignette. Two-finger tap callback. `getSceneStats()` must report real sea/night/mountain fractions.

## Definition of done (M0)
`npm run build` succeeds as static export; `npm run bake` reproduces `public/data`; title screen → map with sound; Astrolábio works (pause, 5 speeds, drag-select, long-press laws, keyboard, two-finger tap); auto-pause with wax seal on an omen; notices fly the camera; seasons and day/night visibly animate; installable PWA; GitHub Pages workflow present.
