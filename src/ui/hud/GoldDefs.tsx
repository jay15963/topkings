/** Shared gold-leaf / lapis / parchment paint servers for HUD SVGs (ids are prefixed per SVG). */
export function GoldDefs({ id }: { id: string }) {
  return (
    <>
      <linearGradient id={`${id}-gold`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff3c4" />
        <stop offset="0.18" stopColor="#f6d98a" />
        <stop offset="0.42" stopColor="#d4a94a" />
        <stop offset="0.6" stopColor="#8a6421" />
        <stop offset="0.78" stopColor="#d6ab4e" />
        <stop offset="1" stopColor="#f8e2a0" />
      </linearGradient>
      <linearGradient id={`${id}-goldV`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#fff1c0" />
        <stop offset="0.3" stopColor="#f0cf7a" />
        <stop offset="0.55" stopColor="#c39337" />
        <stop offset="0.8" stopColor="#7d5719" />
        <stop offset="1" stopColor="#b98a35" />
      </linearGradient>
      <radialGradient id={`${id}-lapis`} cx="0.38" cy="0.32" r="0.8">
        <stop offset="0" stopColor="#3a5fc4" />
        <stop offset="0.45" stopColor="#21409a" />
        <stop offset="0.8" stopColor="#152a6e" />
        <stop offset="1" stopColor="#0c1844" />
      </radialGradient>
      <radialGradient id={`${id}-parch`} cx="0.45" cy="0.4" r="0.7">
        <stop offset="0" stopColor="#f6ead0" />
        <stop offset="0.7" stopColor="#e9d6ad" />
        <stop offset="1" stopColor="#d3b986" />
      </radialGradient>
    </>
  );
}
