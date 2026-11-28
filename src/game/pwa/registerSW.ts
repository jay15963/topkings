/**
 * Service-worker registration for the installed PWA.
 *
 * The worker itself (`sw.js` + `sw-data.<hash>.js`) is generated after `next build` by
 * scripts/build-sw.mjs over the static export, so it only exists in production builds.
 * Call `registerServiceWorker()` once on the client (e.g. from a GameRoot effect); it is safe to
 * call more than once and does nothing during SSR or in browsers without service workers.
 */
import { assetUrl, BASE_PATH } from "@/game/core/paths";

/** Message understood by sw-data.<hash>.js: copy the baked data into the versioned offline cache. */
const WARM_MESSAGE = { type: "topkings:warm-data" } as const;
/**
 * Delay before warming the data cache. By then the game has normally finished downloading the data,
 * so the worker copies it from the HTTP cache instead of downloading it a second time.
 */
const WARM_DELAY_MS = 15_000;
/** Installed PWAs can stay open for days: look for a new deploy when brought back, at most this often. */
const UPDATE_INTERVAL_MS = 30 * 60_000;

let started = false;

export function registerServiceWorker(): void {
  if (started || typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  started = true;

  if (process.env.NODE_ENV !== "production") {
    // No worker in development. A worker left behind by a local production preview on the same origin
    // (e.g. `npx serve out` on :3000) would keep serving the old shell and data over the dev server.
    void navigator.serviceWorker
      .getRegistrations()
      .then((regs) =>
        regs
          .filter((r) => (r.active ?? r.waiting ?? r.installing)?.scriptURL.endsWith("/sw.js"))
          .forEach((r) => void r.unregister()),
      )
      .catch(() => {});
    return;
  }

  const register = async () => {
    try {
      const reg = await navigator.serviceWorker.register(assetUrl("/sw.js"), {
        scope: `${BASE_PATH}/`,
        // Always revalidate sw.js and its imported companion script against the server.
        updateViaCache: "none",
      });

      let lastCheck = Date.now();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible" || Date.now() - lastCheck < UPDATE_INTERVAL_MS) return;
        lastCheck = Date.now();
        reg.update().catch(() => {});
      });

      const ready = await navigator.serviceWorker.ready;
      window.setTimeout(() => {
        (ready.active ?? navigator.serviceWorker.controller)?.postMessage(WARM_MESSAGE);
      }, WARM_DELAY_MS);
    } catch (err) {
      // Insecure origin, private mode or blocked by the browser: the game still runs online.
      console.warn("[pwa] service worker registration failed", err);
    }
  };

  // Register after the page finished loading so the worker's precache never competes with first paint.
  if (document.readyState === "complete") void register();
  else window.addEventListener("load", () => void register(), { once: true });
}
