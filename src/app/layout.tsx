import type { Metadata, Viewport } from "next";
import { Cinzel, Cormorant_Garamond, IM_Fell_English } from "next/font/google";
import "./globals.css";

const display = Cinzel({
  variable: "--font-display",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "600", "700", "900"],
});

const text = Cormorant_Garamond({
  variable: "--font-text",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
});

const ink = IM_Fell_English({
  variable: "--font-ink",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
});

const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const metadata: Metadata = {
  title: "TopKings — A Era do Lume",
  description:
    "Grand strategy em tempo real no mapa real da Terra. Civilizações nascem, deuses despertam, e o Silêncio se aproxima.",
  manifest: `${base}/manifest.webmanifest`,
  applicationName: "TopKings",
  appleWebApp: {
    capable: true,
    title: "TopKings",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: `${base}/icons/favicon.ico`, sizes: "16x16 32x32 48x48" },
      { url: `${base}/icons/favicon-32.png`, sizes: "32x32", type: "image/png" },
      { url: `${base}/icons/icon-192.png`, sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: `${base}/icons/apple-touch-icon.png`, sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#1b1410",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="pt-BR" className={`${display.variable} ${text.variable} ${ink.variable}`}>
      <body>{children}</body>
    </html>
  );
}
