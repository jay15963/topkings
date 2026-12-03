/**
 * Cards and modals stop the clock (user request 2026-12-02): while any HUD dialog is open the world is
 * paused and the player cannot resume it (space, the astrolabe, the speed keys); closing the last one
 * resumes the clock only if this module paused it. Side panels and the opening screens opt out with
 * `data-nopause`.
 */
import type { TimeController } from "@/game/time/TimeController";

const OPEN_SELECTOR = '[role="dialog"]:not([data-nopause])';
const POLL_MS = 200;
const SAY_EVERY_MS = 2500;

export function openDialogs(): number {
  return typeof document === "undefined" ? 0 : document.querySelectorAll(OPEN_SELECTOR).length;
}

export function installModalPause(time: TimeController, say: (text: string) => void): () => void {
  let ours = false;
  let lastSay = -1e9;
  time.resumeGuard = () => {
    if (openDialogs() === 0) return false;
    const now = performance.now();
    if (now - lastSay > SAY_EVERY_MS) {
      lastSay = now;
      say("Feche o cartão aberto para o tempo voltar a correr");
    }
    return true;
  };
  const id = window.setInterval(() => {
    const n = openDialogs();
    if (n > 0 && !time.state.paused) {
      time.pause("menu");
      ours = true;
    } else if (n === 0 && ours) {
      ours = false;
      if (time.pauseReason === "menu") time.resume("menu");
    } else if (n > 0 && time.pauseReason !== "menu") ours = false;
  }, POLL_MS);
  return () => {
    window.clearInterval(id);
    time.resumeGuard = null;
  };
}
