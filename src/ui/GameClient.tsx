"use client";

import dynamic from "next/dynamic";

// The whole game is client-only: three.js, Web Audio and window access never run at build time.
const GameRoot = dynamic(() => import("./GameRoot"), { ssr: false });

export default function GameClient() {
  return <GameRoot />;
}
