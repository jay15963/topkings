import type { Metadata } from "next";
import CrownLab from "./CrownLab";

export const metadata: Metadata = {
  title: "Laboratório da Coroa — TopKings",
  robots: { index: false, follow: false },
};

/** Dev-only gallery of crown HUD pieces that live outside the map (title-screen "Continuar"). */
export default function CrownLabPage() {
  if (process.env.NODE_ENV === "production") {
    return <main style={{ padding: 32 }}>Laboratório disponível apenas em desenvolvimento.</main>;
  }
  return <CrownLab />;
}
