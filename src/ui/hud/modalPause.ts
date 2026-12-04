/**
 * Surprise windows stop the clock (user request 2026-12-04, replacing "every card pauses" of 12-02):
 * only dialogs that open by themselves because of an event (a trade letter, a decision, a Lume card,
 * the Silêncio) carry `data-autopause`; while one is open the world is paused and the player cannot
 * resume it; closing the last one resumes the clock only if this module paused it. Windows the player
 * opens (city, diplomacy, Livro, research, fleet...) never pause.
 */
import type { TimeController } from "@/game/time/TimeController";

const OPEN_SELECTOR = "[data-autopause]";
const POLL_MS = 200;
const SAY_EVERY_MS = 2500;

export function openDialogs(): number {
  return typeof document === "undefined" ? 0 : document.querySelectorAll(OPEN_SELECTOR).length;
}

export function installModalPause(time: TimeController, say: (text: string) => void): () => void {
  let ours = false;
  let pending: Parameters<TimeController["resume"]>[0] | null = null;
  let lastSay = -1e9;
  time.resumeGuard = (reason) => {
    if (openDialogs() === 0) return false;
    // Any resume (an event closing, a ceremony ending) waits while a card is still open, and happens
    // when the last one closes.
    if (reason !== "user") {
      pending = reason;
      return true;
    }
    const now = performance.now();
    if (reason === "user" && now - lastSay > SAY_EVERY_MS) {
      lastSay = now;
      say("Responda a janela aberta para o tempo voltar a correr");
    }
    return true;
  };
  const id = window.setInterval(() => {
    const n = openDialogs();
    if (n > 0 && !time.state.paused) {
      time.pause("menu");
      ours = true;
    } else if (n === 0 && (ours || pending)) {
      const p = pending;
      pending = null;
      if (ours && time.pauseReason === "menu") time.resume("menu");
      else if (p && time.state.paused) time.resume(p);
      ours = false;
    } else if (n > 0 && time.pauseReason !== "menu") ours = false;
    // A player's own pause while nothing is pending stays a pause.
    if (time.pauseReason === "user") pending = null;
  }, POLL_MS);
  return () => {
    window.clearInterval(id);
    time.resumeGuard = null;
  };
}
