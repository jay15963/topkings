import type { Metadata } from "next";
import AudioLab from "@/game/audio/lab/AudioLab";

export const metadata: Metadata = {
  title: "Laboratório de áudio — TopKings",
  robots: { index: false, follow: false },
};

/** Dev-only tool for the audio module: trigger, drive and measure every sound. */
export default function AudioLabPage() {
  if (process.env.NODE_ENV === "production") {
    return <main style={{ padding: 32 }}>Laboratório disponível apenas em desenvolvimento.</main>;
  }
  return <AudioLab />;
}
