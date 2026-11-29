/** Device quality tier + dynamic resolution controller (render-core). */
import type { Quality } from "./contract";

export function detectQuality(): Quality {
  if (typeof navigator === "undefined") return "mid";
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency || 4;
  const mem = nav.deviceMemory ?? 8;
  const ua = nav.userAgent || "";
  const mobile = /Mobi|Android|iPhone|iPad|iPod/i.test(ua) || (nav.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 820);
  if (mem <= 3 || cores <= 3) return "low";
  if (mobile) return cores >= 8 && mem >= 6 ? "mid" : "low";
  return cores >= 8 ? "high" : "mid";
}

/** Base pixel-ratio cap per tier (× dynamic scale 0.6–1.0). */
export const DPR_CAP: Record<Quality, number> = { low: 1.5, mid: 2, high: 2 };

/**
 * Adapts a resolution scale (0.6–1.0) from rendered-frame intervals. Drops fast when frames are
 * slow for ~1.2 s, recovers slowly after ~3 s of headroom.
 */
export class DynamicResolution {
  scale = 1;
  enabled = true;
  private avg = 1 / 60;
  private slowFor = 0;
  private fastFor = 0;

  /** Returns true when the scale changed. */
  sample(frameSeconds: number, capped: boolean): boolean {
    if (!this.enabled || capped || frameSeconds <= 0 || frameSeconds > 0.25) return false;
    this.avg += (frameSeconds - this.avg) * 0.08;
    if (this.avg > 1 / 48) {
      this.slowFor += frameSeconds;
      this.fastFor = 0;
    } else if (this.avg < 1 / 57) {
      this.fastFor += frameSeconds;
      this.slowFor = 0;
    } else {
      this.slowFor = this.fastFor = 0;
    }
    if (this.slowFor > 1.2 && this.scale > 0.6) {
      this.scale = Math.max(0.6, this.scale - 0.1);
      this.slowFor = 0;
      return true;
    }
    if (this.fastFor > 3 && this.scale < 1) {
      this.scale = Math.min(1, this.scale + 0.05);
      this.fastFor = 0;
      return true;
    }
    return false;
  }
}
