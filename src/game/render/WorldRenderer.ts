// STUB — replaced by the renderer module. Keep the public API.
import type { CameraState, SceneStats, TimeState, ZoomBand } from "../core/types";
import type { WorldData } from "../world/WorldData";

export interface WorldRendererOptions {
  onTwoFingerTap?: () => void;
  onBandChange?: (band: ZoomBand, previous: ZoomBand) => void;
  onCamera?: (camera: CameraState) => void;
  reducedMotion?: boolean;
}

export class WorldRenderer {
  private camera: CameraState = { lon: 30, lat: 25, widthKm: 12000, band: "campanha", bandBlend: 0 };

  constructor(private canvas: HTMLCanvasElement, private world: WorldData, private opts: WorldRendererOptions = {}) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#d9c193";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }

  /** Advance animations and draw one frame. */
  update(_dt: number, _time: TimeState): void {}

  flyTo(lon: number, lat: number, widthKm?: number): void {
    this.camera = { ...this.camera, lon, lat, widthKm: widthKm ?? this.camera.widthKm };
  }

  getSceneStats(): SceneStats {
    return { camera: this.camera, seaFraction: 0.6, nightFraction: 0, mountainFraction: 0.1, fps: 60 };
  }

  resize(): void {}
  dispose(): void {}
}
