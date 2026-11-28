// STUB — replaced by the time/HUD module. Keep the props.
"use client";

export interface TitleScreenProps {
  /** 0..1 world loading progress. */
  progress: number;
  ready: boolean;
  /** True while fading out after the player tapped start. */
  leaving: boolean;
  onStart: () => void;
}

export default function TitleScreen({ progress, ready, leaving, onStart }: TitleScreenProps) {
  return (
    <div
      style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", opacity: leaving ? 0 : 1 }}
      onClick={ready ? onStart : undefined}
    >
      <div style={{ textAlign: "center", fontFamily: "var(--font-display)" }}>
        <h1>TopKings</h1>
        <p>{ready ? "Tocar para despertar o mundo" : `${Math.round(progress * 100)}%`}</p>
      </div>
    </div>
  );
}
