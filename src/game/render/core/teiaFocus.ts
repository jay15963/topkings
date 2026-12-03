/**
 * Map mode Teia focus (docs/M5-TEIA-SPEC.md §11): an eased weight 0..1 written every frame by the
 * EconomyLayer (TeiaLayer.k). Layers whose glowing markers would compete with the web of Feiras — the
 * Nascente medallions and particles, the Veios, the Véu auroras, the Semideus/Relicário beacons and
 * the city standards — put this SAME uniform object in their materials and fade under it, so in the
 * Teia mode only the Feiras and their links shine. A plain object: safe at module top (no three.js).
 */
export const uTeiaFocus: { value: number } = { value: 0 };

/** GLSL declaration to add to a shader that reads it. */
export const TEIA_FOCUS_GLSL = /* glsl */ `
uniform float uTeiaFocus;
`;
