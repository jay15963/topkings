"use client";

import dynamic from "next/dynamic";

// The whole game is client-only: three.js, Web Audio and window access never run at build time.
// Dev builds also serve the flag gallery at ?flaggallery=1 (M5; dead code in production).
const GameRoot = dynamic(
  async () => {
    if (process.env.NODE_ENV !== "production" && new URLSearchParams(window.location.search).get("flaggallery") === "1") {
      return (await import("./hud/flags/FlagGallery")).default;
    }
    return (await import("./GameRoot")).default;
  },
  { ssr: false },
);

export default function GameClient() {
  return <GameRoot />;
}
