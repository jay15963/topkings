/**
 * Camera framing for the crown HUD (critic M2a-1): keep the action in the free part of the map — not
 * under the centre-right sheet, the Astrolábio (bottom-right), the thumb zone (bottom-left) or the
 * notices (top-left). Pure math over the rig's own model (render/core/camera.ts `apply()`: a
 * perspective camera of CAMERA_FOV_DEG looking at the ground centre with tiltForWidth(width), north
 * up), so the HUD can predict where a lon/lat lands on screen and ask for a `flyTo` centre that puts it
 * at a chosen screen point. Terrain height is ignored (a few px at most at these zooms).
 */
import type { Bus } from "@/game/core/bus";
import type { CameraState } from "@/game/core/types";
import { CAMERA_FOV_DEG, tiltForWidth } from "@/game/render/core/contract";
import { W, project, unproject, wrapX } from "@/game/render/core/projection";

export interface ScreenPt {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const TAN_V = Math.tan((CAMERA_FOV_DEG * Math.PI) / 360);

function viewport(): { w: number; h: number } {
  return { w: Math.max(1, window.innerWidth), h: Math.max(1, window.innerHeight) };
}

/** Where (CSS px) the ground point lon/lat lands with the camera `cam`; null behind the camera. */
export function screenOfApprox(cam: CameraState, lon: number, lat: number): ScreenPt | null {
  const { w, h } = viewport();
  const aspect = w / h;
  const tilt = tiltForWidth(cam.widthKm);
  const st = Math.sin(tilt);
  const ct = Math.cos(tilt);
  const D = cam.widthKm / 2 / (TAN_V * aspect);
  const c = project(cam.lon, cam.lat);
  const p = project(lon, lat);
  const dx = wrapX(p.x - c.x);
  const dz = p.z - c.z;
  const depth = D - dz * st;
  if (depth <= 1e-3) return null;
  const ndcX = dx / (depth * TAN_V * aspect);
  const ndcY = (-dz * ct) / (depth * TAN_V);
  return { x: ((ndcX + 1) / 2) * w, y: ((1 - ndcY) / 2) * h };
}

/** The camera centre (lon/lat) that puts lon/lat at screen point `at` with the view `widthKm` wide. */
export function centreFor(lon: number, lat: number, at: ScreenPt, widthKm: number): { lon: number; lat: number } {
  const { w, h } = viewport();
  const aspect = w / h;
  const tilt = tiltForWidth(widthKm);
  const st = Math.sin(tilt);
  const ct = Math.cos(tilt);
  const D = widthKm / 2 / (TAN_V * aspect);
  const ndcX = (at.x / w) * 2 - 1;
  const ndcY = 1 - (at.y / h) * 2;
  // ndcY = -dz·ct / ((D − dz·st)·tanV)  →  dz = ndcY·D·tanV / (ndcY·st·tanV − ct)
  const dz = (ndcY * D * TAN_V) / (ndcY * st * TAN_V - ct);
  const dx = ndcX * (D - dz * st) * TAN_V * aspect;
  const p = project(lon, lat);
  let cx = p.x - dx;
  if (cx >= W / 2) cx -= W;
  if (cx < -W / 2) cx += W;
  const ll = unproject(cx, p.z - dz);
  return { lon: ll.lon, lat: ll.lat };
}

/** Fly so that lon/lat lands at screen point `at` (keeps the current zoom unless `widthKm` is given). */
export function frameAt(bus: Bus, cam: CameraState, lon: number, lat: number, at: ScreenPt, widthKm = cam.widthKm): void {
  const c = centreFor(lon, lat, at, widthKm);
  bus.emit("flyTo", { lon: c.lon, lat: c.lat, widthKm });
}

/**
 * The map area free of HUD on this screen while a route preview is drawn: below the realm line and
 * notices, above the thumb zone / ETA chip, left of the Astrolábio. Phone landscape is ≤ 500 px tall.
 */
export function freeRectForPreview(): Rect {
  const { w, h } = viewport();
  const phone = h <= 500;
  return phone
    ? { left: 40, top: 86, right: w - 200, bottom: h - 140 }
    : { left: 60, top: 120, right: w - 250, bottom: h - 210 };
}

/** The nearest point of `r` to `p` (clamp), and whether p was already inside. */
export function clampInto(p: ScreenPt, r: Rect): { pt: ScreenPt; inside: boolean } {
  const x = Math.min(r.right, Math.max(r.left, p.x));
  const y = Math.min(r.bottom, Math.max(r.top, p.y));
  return { pt: { x, y }, inside: x === p.x && y === p.y };
}

/**
 * Where a battle should sit while the battle card (a centre-right sheet at `card`) is open: in the
 * middle of the free band left of the card, between the notices and the army strip.
 */
export function battleSpot(card: DOMRect | null): ScreenPt {
  const { w, h } = viewport();
  const phone = h <= 500;
  const left = card ? card.left : w * 0.55;
  return { x: Math.max(70, left * (phone ? 0.5 : 0.52)), y: h * (phone ? 0.5 : 0.42) };
}

const cams = new WeakMap<Bus, { cam: CameraState | null }>();

/** The latest camera state on this bus (one listener per bus; null until the renderer speaks). */
export function cameraOf(bus: Bus): { cam: CameraState | null } {
  let t = cams.get(bus);
  if (!t) {
    const box: { cam: CameraState | null } = { cam: null };
    bus.on("camera", (c) => {
      if (box.cam) Object.assign(box.cam, c);
      else box.cam = { ...c };
    });
    cams.set(bus, box);
    t = box;
  }
  return t;
}
