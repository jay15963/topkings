"use client";
/**
 * ui-silence (M3, GDD §0 "Livro do Silêncio com timelapse exportável"): a book over the sepia world.
 * Left page: the 4000 years in numbers; right page: the borders replayed century by century from the
 * worker's stored frames (sim.query "timelapse"), drawn on a canvas that can be exported as WebM
 * (MediaRecorder on canvas.captureStream) or, without MediaRecorder, as a PNG of the current century.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Bus } from "@/game/core/bus";
import type { SimClient } from "@/game/sim/SimClient";
import { fmtYear } from "../simHud";
import { TL_H, TL_W, type TimelapseFrame } from "./timelapse";
import styles from "./Silence.module.css";

const CW = 768;
const MAP_Y = 40;
const MAP_H = CW / 2;
/** Caption band under the map (title band above): the canvas is tall enough to hold both whole. */
const CAP_H = 40;
const CH = MAP_Y + MAP_H + CAP_H;
const FRAME_MS = 650;

export interface SilenceBookProps {
  bus: Bus;
  sim: SimClient;
  houseName: string;
  onClose: () => void;
}

function drawFrame(ctx: CanvasRenderingContext2D, f: TimelapseFrame, prev: TimelapseFrame | null, k: number, house: string): void {
  ctx.fillStyle = "#2a1f12";
  ctx.fillRect(0, 0, CW, CH);
  const img = ctx.createImageData(TL_W, TL_H);
  const pal = new Map<number, number>();
  for (let i = 0; i < f.palette.length; i += 2) pal.set(f.palette[i], f.palette[i + 1]);
  const ppal = new Map<number, number>();
  if (prev) for (let i = 0; i < prev.palette.length; i += 2) ppal.set(prev.palette[i], prev.palette[i + 1]);
  const d = img.data;
  for (let c = 0; c < TL_W * TL_H; c++) {
    const id = f.owner[c];
    let rgb = id ? (pal.get(id) ?? 0x968264) : -1;
    if (prev && k < 1) {
      const pid = prev.owner[c];
      const prgb = pid ? (ppal.get(pid) ?? 0x968264) : -1;
      if (prgb !== rgb) {
        // Cross-fade the changed cells (new ink soaking in).
        const a = prgb < 0 ? [214, 196, 158] : [(prgb >> 16) & 255, (prgb >> 8) & 255, prgb & 255];
        const b = rgb < 0 ? [214, 196, 158] : [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
        const o = c * 4;
        d[o] = a[0] + (b[0] - a[0]) * k;
        d[o + 1] = a[1] + (b[1] - a[1]) * k;
        d[o + 2] = a[2] + (b[2] - a[2]) * k;
        d[o + 3] = 255;
        continue;
      }
    }
    const o = c * 4;
    if (rgb < 0) rgb = 0xd6c49e;
    d[o] = (rgb >> 16) & 255;
    d[o + 1] = (rgb >> 8) & 255;
    d[o + 2] = rgb & 255;
    d[o + 3] = 255;
  }
  const off = document.createElement("canvas");
  off.width = TL_W;
  off.height = TL_H;
  off.getContext("2d")!.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.filter = "sepia(0.35) saturate(0.9)";
  ctx.drawImage(off, 0, MAP_Y, CW, MAP_H);
  ctx.restore();
  // Vignette + gold frame.
  const g = ctx.createRadialGradient(CW / 2, MAP_Y + MAP_H / 2, MAP_H * 0.3, CW / 2, MAP_Y + MAP_H / 2, CW * 0.62);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(40,24,8,0.55)");
  ctx.fillStyle = g;
  ctx.fillRect(0, MAP_Y, CW, MAP_H);
  ctx.strokeStyle = "#c9a04a";
  ctx.lineWidth = 2;
  ctx.strokeRect(3, MAP_Y + 1, CW - 6, MAP_H - 2);
  ctx.fillStyle = "#f6d98a";
  ctx.font = "600 22px Georgia, serif";
  ctx.textBaseline = "middle";
  ctx.fillText("Livro do Silêncio", 14, MAP_Y / 2);
  ctx.textAlign = "right";
  ctx.fillText(fmtYear(f.yearAS), CW - 14, MAP_Y / 2);
  ctx.textAlign = "left";
  // Caption band: a gold rule, the line centred in its own band (never clipped by the canvas edge).
  const capY = MAP_Y + MAP_H + CAP_H / 2;
  const rule = ctx.createLinearGradient(0, 0, CW, 0);
  rule.addColorStop(0, "rgba(201,160,74,0)");
  rule.addColorStop(0.5, "rgba(201,160,74,0.9)");
  rule.addColorStop(1, "rgba(201,160,74,0)");
  ctx.fillStyle = rule;
  ctx.fillRect(40, MAP_Y + MAP_H + 5, CW - 80, 1);
  ctx.font = "italic 16px Georgia, serif";
  ctx.fillStyle = "#e8d3a0";
  ctx.textAlign = "center";
  ctx.fillText(house ? `${house} · 4000 anos de fronteiras` : "4000 anos de fronteiras", CW / 2, capY + 2);
  ctx.textAlign = "left";
}

export default function SilenceBook({ bus, sim, houseName, onClose }: SilenceBookProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [frames, setFrames] = useState<TimelapseFrame[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [recording, setRecording] = useState(false);
  const recRef = useRef<{ onEnd: () => void } | null>(null);

  useEffect(() => {
    bus.emit("sfx", { name: "rustle" });
    void sim.query({ kind: "timelapse" }).then((r) => {
      if (r.kind === "timelapse") setFrames(r.frames);
    });
  }, [bus, sim]);

  // Playback: each century cross-fades into the next, then holds.
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !frames || frames.length === 0) return;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    let i = Math.min(idx, frames.length - 1);
    let t0 = performance.now();
    drawFrame(ctx, frames[i], null, 1, houseName);
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / (FRAME_MS * 0.6));
      drawFrame(ctx, frames[i], i > 0 ? frames[i - 1] : null, k, houseName);
      if (now - t0 >= FRAME_MS) {
        if (i + 1 >= frames.length) {
          setPlaying(false);
          recRef.current?.onEnd();
          return;
        }
        i++;
        t0 = now;
        setIdx(i);
        if (i % 5 === 0) bus.emit("sfx", { name: "tick" });
      }
      raf = requestAnimationFrame(step);
    };
    if (playing) raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames, playing, houseName]);

  const exportVideo = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv || !frames?.length) return;
    bus.emit("sfx", { name: "seal" });
    const download = (blob: Blob, name: string) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    };
    const canRecord = typeof MediaRecorder !== "undefined" && typeof cv.captureStream === "function";
    if (!canRecord) {
      cv.toBlob((b) => b && download(b, `livro-do-silencio-${frames[Math.min(idx, frames.length - 1)].yearAS}.png`), "image/png");
      return;
    }
    const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const rec = new MediaRecorder(cv.captureStream(30), mime ? { mimeType: mime, videoBitsPerSecond: 4_000_000 } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      setRecording(false);
      recRef.current = null;
      download(new Blob(chunks, { type: "video/webm" }), "livro-do-silencio.webm");
    };
    recRef.current = { onEnd: () => window.setTimeout(() => rec.state !== "inactive" && rec.stop(), 900) };
    setRecording(true);
    rec.start(250);
    setIdx(0);
    setPlaying(false);
    window.setTimeout(() => setPlaying(true), 30);
  }, [bus, frames, idx]);

  const first = frames?.[0]?.yearAS;
  const last = frames?.[frames.length - 1]?.yearAS;
  return (
    <div className={styles.bookRoot} role="dialog" data-autopause aria-modal="true" aria-label="Livro do Silêncio" style={{ pointerEvents: "auto" }}>
      <span className={styles.sepia} aria-hidden />
      <div className={styles.book}>
        <span className={styles.spine} aria-hidden />
        <section className={styles.pageL}>
          <p className={styles.kicker}>Livro do Silêncio</p>
          <h2 className={styles.bookTitle}>{houseName || "O mundo"}</h2>
          <p className={styles.bookText}>
            Antes de calar, o mundo escreveu suas fronteiras a cada século. Este livro as guarda: de{" "}
            {first !== undefined ? fmtYear(first) : "4000 a.S."} a {last !== undefined ? fmtYear(last).replace(/\.$/, "") : "Ano 0"}.
          </p>
          <p className={styles.bookText}>{frames ? `${frames.length} séculos registrados.` : "Abrindo o livro…"}</p>
          <div className={styles.bookActions}>
            <button
              type="button"
              className={styles.secondary}
              disabled={!frames?.length || recording}
              onClick={() => {
                bus.emit("sfx", { name: "tick" });
                setIdx(0);
                setPlaying(false);
                window.setTimeout(() => setPlaying(true), 30);
              }}
            >
              Rever
            </button>
            <button type="button" className={styles.primary} disabled={!frames?.length || recording} onClick={exportVideo}>
              {recording ? "Gravando…" : "Exportar vídeo"}
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                bus.emit("sfx", { name: "close" });
                onClose();
              }}
            >
              Fechar
            </button>
          </div>
        </section>
        <section className={styles.pageR}>
          {frames && frames.length === 0 ? (
            <p className={styles.bookText}>Nenhum século foi registrado neste mundo (o livro só guarda os séculos jogados nesta versão).</p>
          ) : (
            <canvas ref={canvasRef} width={CW} height={CH} className={styles.tlCanvas} />
          )}
          {frames && frames.length > 1 && (
            <input
              type="range"
              className={styles.scrub}
              min={0}
              max={frames.length - 1}
              value={idx}
              aria-label="Século"
              onChange={(e) => {
                const i = Number(e.target.value);
                setPlaying(false);
                setIdx(i);
                const ctx = canvasRef.current?.getContext("2d");
                if (ctx) drawFrame(ctx, frames[i], null, 1, houseName);
                bus.emit("sfx", { name: "tick" });
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}
