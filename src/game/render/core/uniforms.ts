/** Creation of the single shared uniform object (render-core). */
import * as THREE from "three";
import type { SharedUniforms } from "./contract";
import { SEABED_SCALE } from "./contract";
import type { WorldTextures } from "../../world/types";

export function createSharedUniforms(tex: WorldTextures, reducedMotion: boolean): SharedUniforms {
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  black.needsUpdate = true;
  const tex1 = (r: number, g: number, b: number, a: number) => {
    const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
    t.needsUpdate = true;
    return t;
  };
  return {
    uAnimTime: { value: 0 },
    uRealTime: { value: 0 },
    uPause: { value: 0 },
    uDayOfYear: { value: 60 },
    uSeasonDay: { value: 60 },
    uYearFrac: { value: 60 / 365 },
    uMonth: { value: (60 * 12) / 365 },
    uUtcHours: { value: 12 },
    uSubsolar: { value: new THREE.Vector2() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uKeyLightDir: { value: new THREE.Vector3(-0.55, 0.72, -0.42).normalize() },
    uNight: { value: 0 },
    uDayLock: { value: 0 },
    uCloudAmount: { value: 1 },
    uSkyFade: { value: 1 },
    uWidthKm: { value: 12000 },
    uZoom: { value: 0.2 },
    uBand: { value: 0 },
    uBandBlend: { value: 0 },
    uExaggeration: { value: 10 },
    uSeabedScale: { value: SEABED_SCALE },
    uCameraPos: { value: new THREE.Vector3() },
    uViewCenter: { value: new THREE.Vector2() },
    uTilt: { value: 0 },
    uWind: { value: new THREE.Vector3(1, 0, 0.5) },
    uCloudShadow: { value: black },
    uCloudShadowStrength: { value: 0 },
    uCloudShadowOffset: { value: new THREE.Vector2() },
    uGyro: { value: new THREE.Vector2() },
    uReducedMotion: { value: reducedMotion ? 1 : 0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uPixelRatio: { value: 1 },
    uPxAngle: { value: 0.001 },
    uKmPerPixel: { value: 10 },
    uWaterLayer: { value: 0 },
    // M2a: 24 = UNIT_CLEAR_MAX (render/armies/clearing.ts); the armies layer swaps in its own array.
    uUnitClear: { value: Array.from({ length: 24 }, () => new THREE.Vector4()) },
    uUnitClearCount: { value: 0 },
    // M1 hooks: no-op defaults (see contract.ts)
    tSimField: { value: tex1(0, 0, 0, 0) },
    tSimPalette: { value: tex1(0, 0, 0, 0) },
    tPoliticalA: { value: tex1(0, 0, 0, 0) },
    tPoliticalB: { value: tex1(0, 0, 0, 0) },
    uPolitical: { value: 0 },
    uMapMode: { value: 0 },
    uPoliticalParams: { value: new THREE.Vector4() },
    tGesso: { value: tex1(255, 255, 255, 255) },
    uGesso: { value: 0 },
    uLacuna: { value: new THREE.Vector4(0, 0, 0, 0) },
    uSepia: { value: 0 },
    uSepiaFront: { value: new THREE.Vector4(0, 0, 1, 0.05) },
    uSilence: { value: 0 },
    tNascenteLive: { value: tex1(255, 0, 0, 255) },
    uNascenteLiveCount: { value: 0 },
    tSettleClear: { value: tex1(0, 0, 0, 0) },
    uSettleClear: { value: 0 },
    // M2a hooks: no-op defaults
    tSimOccupation: { value: tex1(0, 0, 0, 0) },
    uOccupation: { value: 0 },
    tElevation: { value: tex.elevation },
    tSurface: { value: tex.surface },
    tAux: { value: tex.aux },
    tSnow: { value: tex.snow },
    tClimate: { value: tex.climate },
    tKoppen: { value: tex.koppen },
    tOcean: { value: tex.ocean },
  };
}
