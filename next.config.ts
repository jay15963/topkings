import type { NextConfig } from "next";

// Static export: GitHub Pages now, Vercel later (same build).
// NEXT_PUBLIC_BASE_PATH is "" with a custom domain, or "/<repo>" on a project page.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  basePath: basePath || undefined,
  assetPrefix: basePath || undefined,
  reactStrictMode: true,
  // The game is fullscreen; the dev badge would sit on top of the HUD and in every screenshot.
  devIndicators: false,
};

export default nextConfig;
