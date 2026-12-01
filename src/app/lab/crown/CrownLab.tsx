"use client";

/**
 * /lab/crown: the title-screen "Continuar" seal-button over a night-lapis backdrop like the title
 * screen's, so it can be looked at (and screenshotted) before the lead mounts it in TitleScreen.
 */
import { useState } from "react";
import ContinueButton from "@/ui/hud/crown/ContinueButton";

export default function CrownLab() {
  const [now] = useState(() => Date.now());
  const [clicked, setClicked] = useState(0);
  return (
    <main
      style={{
        position: "fixed",
        inset: 0,
        display: "grid",
        placeItems: "center",
        alignContent: "center",
        gap: 28,
        background: "radial-gradient(ellipse at 50% 40%, #1d2f6e 0%, #0b1236 55%, #04060f 100%)",
        fontFamily: "var(--font-text)",
        color: "#e9d8b0",
      }}
    >
      <p style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: 44, letterSpacing: "0.06em", color: "#f6d98a" }}>TopKings</p>
      <ContinueButton save={{ yearAS: 2731, houseName: "Casa Vessar", savedAt: now - 2 * 60 * 1000 }} now={now} onContinue={() => setClicked((c) => c + 1)} />
      <ContinueButton save={{ yearAS: 3412, houseName: "", savedAt: now - 26 * 3600 * 1000 }} now={now} onContinue={() => setClicked((c) => c + 1)} disabled />
      <p style={{ margin: 0, fontStyle: "italic", opacity: 0.7 }}>Tocar para despertar o mundo{clicked ? ` · continuar ×${clicked}` : ""}</p>
    </main>
  );
}
