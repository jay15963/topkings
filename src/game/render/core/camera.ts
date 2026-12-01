/**
 * Camera rig + gestures (render-core). Perspective, north always up, tilt by zoom, inertial pan
 * with the finger glued to the ground, pinch/wheel zoom about the pointer, soft zoom limits,
 * rubber-band at the N/S crop, two-finger tap, keyboard pan, van Wijk–Nuij flyTo arc, seamless
 * east–west wrap (the centre is kept in [−W/2, W/2) and everything shifts with it).
 */
import * as THREE from "three";
import {
  CAMERA_FOV_DEG,
  MAX_WIDTH_KM,
  MIN_WIDTH_KM,
  bandBlendForWidth,
  bandForWidth,
  tiltForWidth,
} from "./contract";
import { HALF_W, MAP_HEIGHT, W, Z_NORTH, Z_SOUTH, project, unproject, wrapX } from "./projection";
import type { CameraState, ZoomBand } from "../../core/types";

export interface RigOptions {
  onTwoFingerTap?: () => void;
  /** M1: a single short tap/click without drag (< 8 px, < 350 ms) at a ground point. */
  onTap?: (lon: number, lat: number, clientX: number, clientY: number) => void;
  reducedMotion?: boolean;
  /**
   * M2a drag-from-unit (docs/M2-SPEC.md §9.3): asked on a single-finger press. Return true when the
   * press is on one of the player's units: the drag then draws an order (onUnitDrag) instead of
   * panning the map. A press that does not move (< 8 px) stays a normal tap.
   */
  unitPress?: (clientX: number, clientY: number) => boolean;
  /** Ground point under the finger while dragging from a unit ("move"), on release ("end"), or "cancel" (second finger). */
  onUnitDrag?: (lon: number, lat: number, clientX: number, clientY: number, phase: "move" | "end" | "cancel") => void;
  /** Ground height (scene y) at a scene xz, for the orbit target. */
  groundY?: (x: number, z: number) => number;
}

interface Pointer {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  t0: number;
}

const KEY_DIRS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  KeyD: [1, 0],
  KeyW: [0, -1],
  KeyS: [0, 1],
};

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export class CameraRig {
  /** Displayed centre (scene km) and width. */
  cx = 0;
  cz = 0;
  width = 12000;
  /** Unconstrained values the gestures act on (rubber-band maps them to displayed ones). */
  private rawCx = 0;
  private rawCz = 0;
  private rawLogW = Math.log(12000);
  /** Orbit target height (smoothed ground). */
  targetY = 0;
  tilt = 0;
  distance = 1;
  readonly camera: THREE.PerspectiveCamera;

  private viewW = 1;
  private viewH = 1;
  private pointers = new Map<number, Pointer>();
  private dragAnchor = new THREE.Vector3();
  private dragging = false;
  private pinch: { dist: number; logW: number; anchor: THREE.Vector3 } | null = null;
  private velX = 0;
  private velZ = 0;
  private lastMoveT = 0;
  private wheelTargetLogW: number | null = null;
  private wheelScreen = new THREE.Vector2();
  private wheelAnchor = new THREE.Vector3();
  private keys = new Set<string>();
  private twoTap: { t0: number; moved: boolean; maxPointers: number } | null = null;
  /** Single-pointer tap candidate (M1 map taps). */
  private oneTap: { id: number; x: number; y: number; t0: number; clientX: number; clientY: number; ok: boolean } | null = null;
  private tapPoint = new THREE.Vector3();
  private tapLL = { lon: 0, lat: 0 };
  /** M2a: a press that started on an own unit (drag-from-unit); `active` once it moved ≥ 8 px. */
  private unitDrag: { id: number; x: number; y: number; active: boolean } | null = null;
  private fly: null | {
    t: number;
    dur: number;
    x0: number;
    z0: number;
    dx: number;
    dz: number;
    w0: number;
    w1: number;
    S: number;
    r0: number;
    rho: number;
    d: number;
    arc: boolean;
  } = null;
  /** Seconds since the last user input (for idle detection). */
  idleSeconds = 0;
  band: ZoomBand = "atlas";
  hover = new THREE.Vector2();

  // scratch (no allocations per frame)
  private ray = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private xz = { x: 0, z: 0 };
  private ll = { lon: 0, lat: 0 };
  private disposers: (() => void)[] = [];

  constructor(
    private el: HTMLElement,
    private opts: RigOptions = {},
  ) {
    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 1, 1e6);
    this.band = bandForWidth(this.width);
    this.attach();
  }

  // ------------------------------------------------------------------ public

  setViewport(cssW: number, cssH: number): void {
    this.viewW = Math.max(1, cssW);
    this.viewH = Math.max(1, cssH);
    this.camera.aspect = this.viewW / this.viewH;
  }

  /** Jump (no animation). */
  setView(lon: number, lat: number, widthKm: number): void {
    project(lon, lat, this.xz);
    this.fly = null;
    this.rawCx = this.cx = wrapX(this.xz.x);
    this.rawCz = this.cz = this.xz.z;
    this.rawLogW = Math.log(clamp(widthKm, MIN_WIDTH_KM, MAX_WIDTH_KM));
    this.width = Math.exp(this.rawLogW);
    this.velX = this.velZ = 0;
    this.wheelTargetLogW = null;
    this.constrain(true);
    this.targetY = this.opts.groundY?.(this.cx, this.cz) ?? 0;
    this.apply();
  }

  flyTo(lon: number, lat: number, widthKm?: number): void {
    project(lon, lat, this.xz);
    const w1 = clamp(widthKm ?? Math.min(this.width, 3000), MIN_WIDTH_KM, MAX_WIDTH_KM);
    const dx = wrapX(this.xz.x - this.cx);
    const zLim = this.zLimits(w1);
    const dz = clamp(this.xz.z, zLim[0], zLim[1]) - this.cz;
    const w0 = this.width;
    const d = Math.hypot(dx, dz);
    const rho = 1.35;
    const arc = !this.opts.reducedMotion;
    let S: number;
    let r0 = 0;
    if (d < 1e-3 || !arc) {
      S = Math.abs(Math.log(w1 / w0)) / rho + (arc ? 0 : d / Math.max(w0, w1));
    } else {
      const b0 = (w1 * w1 - w0 * w0 + rho ** 4 * d * d) / (2 * w0 * rho * rho * d);
      const b1 = (w1 * w1 - w0 * w0 - rho ** 4 * d * d) / (2 * w1 * rho * rho * d);
      r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
      const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
      S = (r1 - r0) / rho;
    }
    const dur = clamp(1.4 + S * 0.32, 1.6, 2.6) * (this.opts.reducedMotion ? 1.2 : 1);
    this.fly = { t: 0, dur, x0: this.cx, z0: this.cz, dx, dz, w0, w1, S, r0, rho, d, arc };
    this.velX = this.velZ = 0;
    this.wheelTargetLogW = null;
  }

  get flying(): boolean {
    return this.fly !== null;
  }

  /** Advance inertia, wheel smoothing, keyboard pan, flyTo and springs; then place the camera. */
  update(dt: number): void {
    this.idleSeconds += dt;
    if (this.fly) {
      this.stepFly(dt);
    } else {
      // keyboard pan
      if (this.keys.size) {
        let kx = 0;
        let kz = 0;
        for (const k of this.keys) {
          const d = KEY_DIRS[k];
          if (d) {
            kx += d[0];
            kz += d[1];
          }
        }
        const speed = this.width * 0.55;
        const tx = kx * speed;
        const tz = kz * speed;
        const a = 1 - Math.exp(-dt * 10);
        this.velX += (tx - this.velX) * a;
        this.velZ += (tz - this.velZ) * a;
        this.idleSeconds = 0;
      }
      // inertia
      if (!this.dragging && !this.pinch) {
        if (Math.abs(this.velX) + Math.abs(this.velZ) > 1e-3 * this.width) {
          this.rawCx += this.velX * dt;
          this.rawCz += this.velZ * dt;
          if (!this.keys.size) {
            const decay = Math.exp(-dt * (this.opts.reducedMotion ? 6 : 3.6));
            this.velX *= decay;
            this.velZ *= decay;
          }
        } else {
          this.velX = this.velZ = 0;
        }
      }
      // wheel smoothing about the pointer
      if (this.wheelTargetLogW !== null) {
        const a = 1 - Math.exp(-dt * 14);
        this.rawLogW += (this.wheelTargetLogW - this.rawLogW) * a;
        this.constrain(false);
        this.apply();
        this.glue(this.wheelScreen.x, this.wheelScreen.y, this.wheelAnchor);
        if (Math.abs(this.wheelTargetLogW - this.rawLogW) < 1e-4) this.wheelTargetLogW = null;
      }
      // springs back into limits when released
      if (!this.dragging && !this.pinch) this.spring(dt);
    }
    this.constrain(false);
    this.wrapCentre();
    // smooth orbit target height
    const gy = this.opts.groundY?.(this.cx, this.cz) ?? 0;
    this.targetY += (gy - this.targetY) * (1 - Math.exp(-dt * 6));
    this.apply();
    const nb = this.nextBand();
    if (nb !== this.band) this.band = nb;
  }

  getState(out: CameraState): CameraState {
    unproject(this.cx, this.cz, this.ll);
    out.lon = this.ll.lon;
    out.lat = this.ll.lat;
    out.widthKm = this.width;
    out.band = this.band;
    out.bandBlend = bandBlendForWidth(this.width);
    return out;
  }

  /**
   * Ground point under a CSS pixel on the horizontal plane y = planeY (default: the orbit target's
   * height); returns false if the ray misses.
   */
  screenToGround(px: number, py: number, out: THREE.Vector3, planeY = this.targetY): boolean {
    this.ndc.set((px / this.viewW) * 2 - 1, -(py / this.viewH) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    this.plane.constant = -planeY;
    return this.ray.ray.intersectPlane(this.plane, out) !== null;
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
  }

  // ------------------------------------------------------------------ camera placement

  private apply(): void {
    this.tilt = tiltForWidth(this.width);
    const halfV = (CAMERA_FOV_DEG * Math.PI) / 360;
    const tanH = Math.tan(halfV) * this.camera.aspect;
    this.distance = this.width / 2 / tanH;
    const c = this.camera;
    const st = Math.sin(this.tilt);
    const ct = Math.cos(this.tilt);
    c.position.set(this.cx, this.targetY + this.distance * ct, this.cz + this.distance * st);
    c.up.set(0, st, -ct);
    this.tmp.set(this.cx, this.targetY, this.cz);
    c.lookAt(this.tmp);
    c.near = Math.max(0.5, this.distance * 0.05);
    c.far = this.distance * 6 + 2000;
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }

  private zLimits(widthKm: number): [number, number] {
    const halfH = widthKm / this.camera.aspect / 2;
    let lo = Z_NORTH + halfH * 0.55;
    let hi = Z_SOUTH - halfH * 0.55;
    if (lo > hi) {
      const mid = (Z_NORTH + Z_SOUTH) / 2;
      lo = hi = mid;
    }
    return [lo, hi];
  }

  /** Map raw → displayed with rubber-band beyond the limits. */
  private constrain(hard: boolean): void {
    const minL = Math.log(MIN_WIDTH_KM);
    const maxL = Math.log(MAX_WIDTH_KM);
    const rubber = (v: number, lo: number, hi: number, k: number) => {
      if (v < lo) return hard ? lo : lo - k * (1 - Math.exp(-(lo - v) / k));
      if (v > hi) return hard ? hi : hi + k * (1 - Math.exp(-(v - hi) / k));
      return v;
    };
    const lw = rubber(this.rawLogW, minL, maxL, 0.18);
    if (hard) this.rawLogW = lw;
    this.width = Math.exp(lw);
    const [lo, hi] = this.zLimits(this.width);
    const k = Math.max(50, (this.width / this.camera.aspect) * 0.18);
    this.cz = rubber(this.rawCz, lo, hi, k);
    if (hard) this.rawCz = this.cz;
    this.cx = this.rawCx;
  }

  private spring(dt: number): void {
    const a = 1 - Math.exp(-dt * 9);
    const minL = Math.log(MIN_WIDTH_KM);
    const maxL = Math.log(MAX_WIDTH_KM);
    if (this.wheelTargetLogW === null) {
      if (this.rawLogW < minL) this.rawLogW += (minL - this.rawLogW) * a;
      if (this.rawLogW > maxL) this.rawLogW += (maxL - this.rawLogW) * a;
    }
    const [lo, hi] = this.zLimits(Math.exp(clamp(this.rawLogW, minL, maxL)));
    if (this.rawCz < lo) {
      this.rawCz += (lo - this.rawCz) * a;
      if (this.velZ < 0) this.velZ = 0;
    }
    if (this.rawCz > hi) {
      this.rawCz += (hi - this.rawCz) * a;
      if (this.velZ > 0) this.velZ = 0;
    }
  }

  private wrapCentre(): void {
    if (this.rawCx >= -HALF_W && this.rawCx < HALF_W) return;
    const shift = this.rawCx >= HALF_W ? -W : W;
    this.rawCx += shift;
    this.cx += shift;
    this.dragAnchor.x += shift;
    this.wheelAnchor.x += shift;
    if (this.pinch) this.pinch.anchor.x += shift;
    if (this.fly) this.fly.x0 += shift;
  }

  /** Translate the centre so the ground point under (px, py) is `anchor`. */
  private glue(px: number, py: number, anchor: THREE.Vector3): void {
    if (!this.screenToGround(px, py, this.tmp2)) return;
    this.rawCx += anchor.x - this.tmp2.x;
    this.rawCz += anchor.z - this.tmp2.z;
    this.constrain(false);
    this.apply();
  }

  private nextBand(): ZoomBand {
    // 3 % hysteresis so the band never flickers at a threshold
    const w = this.width;
    const raw = bandForWidth(w);
    if (raw === this.band) return raw;
    const h = 0.03;
    if (this.band === "atlas" && w > 8000 * (1 - h)) return "atlas";
    if (this.band === "campanha" && raw === "atlas" && w < 8000 * (1 + h)) return "campanha";
    if (this.band === "campanha" && raw === "campo" && w > 1500 * (1 - h)) return "campanha";
    if (this.band === "campo" && w < 1500 * (1 + h)) return "campo";
    return raw;
  }

  private stepFly(dt: number): void {
    const f = this.fly!;
    f.t += dt;
    const u = clamp(f.t / f.dur, 0, 1);
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    let frac: number;
    let w: number;
    if (f.d < 1e-3 || !f.arc) {
      frac = e;
      w = f.w0 * Math.pow(f.w1 / f.w0, e);
    } else {
      const s = e * f.S;
      const rho = f.rho;
      const r0 = f.r0;
      const uS = ((f.w0 / (rho * rho)) * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0))) / f.d;
      frac = uS;
      w = (f.w0 * Math.cosh(r0)) / Math.cosh(rho * s + r0);
    }
    this.rawCx = f.x0 + f.dx * frac;
    this.rawCz = f.z0 + f.dz * frac;
    this.rawLogW = Math.log(clamp(w, MIN_WIDTH_KM, MAX_WIDTH_KM));
    if (u >= 1) {
      this.rawLogW = Math.log(f.w1);
      this.fly = null;
    }
  }

  // ------------------------------------------------------------------ input

  private attach(): void {
    const el = this.el;
    el.style.touchAction = "none";
    const on = <K extends keyof HTMLElementEventMap>(t: K, h: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
      el.addEventListener(t, h as EventListener, o);
      this.disposers.push(() => el.removeEventListener(t, h as EventListener, o));
    };
    const onWin = <K extends keyof WindowEventMap>(t: K, h: (e: WindowEventMap[K]) => void) => {
      window.addEventListener(t, h as EventListener);
      this.disposers.push(() => window.removeEventListener(t, h as EventListener));
    };
    const local = (e: PointerEvent | WheelEvent) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };

    on("pointerdown", (e) => {
      const [x, y] = local(e);
      el.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { id: e.pointerId, x, y, startX: x, startY: y, t0: performance.now() });
      this.fly = null;
      this.wheelTargetLogW = null;
      this.idleSeconds = 0;
      this.oneTap =
        this.pointers.size === 1 && e.button <= 0
          ? { id: e.pointerId, x, y, t0: performance.now(), clientX: e.clientX, clientY: e.clientY, ok: true }
          : null;
      if (this.pointers.size === 1 && e.button <= 0 && this.opts.unitPress?.(e.clientX, e.clientY)) {
        this.unitDrag = { id: e.pointerId, x, y, active: false };
      } else if (this.unitDrag) {
        // A second finger: back to pan/pinch.
        if (this.unitDrag.active) this.emitUnitDrag(x, y, e.clientX, e.clientY, "cancel");
        this.unitDrag = null;
      }
      if (this.pointers.size === 2) {
        this.twoTap = { t0: performance.now(), moved: false, maxPointers: 2 };
      } else if (this.pointers.size > 2 && this.twoTap) {
        this.twoTap.maxPointers = this.pointers.size;
      }
      this.beginGesture();
    });
    on("pointermove", (e) => {
      const [x, y] = local(e);
      this.hover.set((x / this.viewW) * 2 - 1, (y / this.viewH) * 2 - 1);
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      p.x = x;
      p.y = y;
      this.idleSeconds = 0;
      if (this.twoTap && Math.hypot(x - p.startX, y - p.startY) > 12) this.twoTap.moved = true;
      if (this.oneTap && this.oneTap.id === e.pointerId && Math.hypot(x - this.oneTap.x, y - this.oneTap.y) > 8) this.oneTap.ok = false;
      const ud = this.unitDrag;
      if (ud && ud.id === e.pointerId) {
        if (!ud.active && Math.hypot(x - ud.x, y - ud.y) > 8) ud.active = true;
        if (ud.active) this.emitUnitDrag(x, y, e.clientX, e.clientY, "move");
        return;
      }
      this.moveGesture();
    });
    const up = (e: PointerEvent) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      const ud = this.unitDrag;
      if (ud && ud.id === e.pointerId) {
        this.unitDrag = null;
        if (ud.active) {
          const [x, y] = local(e);
          this.emitUnitDrag(x, y, e.clientX, e.clientY, e.type === "pointerup" ? "end" : "cancel");
        }
      }
      const tap = this.oneTap;
      if (tap && tap.id === e.pointerId) {
        this.oneTap = null;
        if (tap.ok && e.type === "pointerup" && this.pointers.size === 0 && performance.now() - tap.t0 < 350 && this.opts.onTap) {
          if (this.screenToGround(tap.x, tap.y, this.tapPoint, 0)) {
            unproject(wrapX(this.tapPoint.x), this.tapPoint.z, this.tapLL);
            this.opts.onTap(this.tapLL.lon, this.tapLL.lat, tap.clientX, tap.clientY);
          }
        }
      }
      if (this.pointers.size === 0 && this.twoTap) {
        const t = this.twoTap;
        this.twoTap = null;
        if (!t.moved && t.maxPointers === 2 && performance.now() - t.t0 < 320) {
          this.velX = this.velZ = 0;
          this.opts.onTwoFingerTap?.();
        }
      }
      if (performance.now() - this.lastMoveT > 90) {
        this.velX = this.velZ = 0;
      }
      this.beginGesture();
    };
    on("pointerup", up);
    on("pointercancel", up);
    on("lostpointercapture", up);
    on(
      "wheel",
      (e) => {
        e.preventDefault();
        const [x, y] = local(e);
        this.fly = null;
        this.idleSeconds = 0;
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 32;
        else if (e.deltaMode === 2) dy *= 400;
        const k = e.ctrlKey ? 0.012 : 0.0016; // trackpad pinch arrives as ctrl+wheel
        const base = this.wheelTargetLogW ?? this.rawLogW;
        this.wheelTargetLogW = clamp(base + dy * k, Math.log(MIN_WIDTH_KM) - 0.25, Math.log(MAX_WIDTH_KM) + 0.25);
        this.wheelScreen.set(x, y);
        this.screenToGround(x, y, this.wheelAnchor);
        this.velX = this.velZ = 0;
      },
      { passive: false },
    );
    onWin("keydown", (e) => {
      if (!(e.code in KEY_DIRS) || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      this.keys.add(e.code);
      this.fly = null;
      if (e.code.startsWith("Arrow")) e.preventDefault();
    });
    onWin("keyup", (e) => {
      this.keys.delete(e.code);
    });
    onWin("blur", () => this.keys.clear());
  }

  /** (Re)start the gesture for the current pointer set (keeps glue continuous when fingers change). */
  private beginGesture(): void {
    const ps = [...this.pointers.values()];
    this.pinch = null;
    this.dragging = false;
    if (ps.length === 1 && this.unitDrag) {
      // Dragging an order from a unit: the map stays still.
      this.velX = this.velZ = 0;
    } else if (ps.length === 1) {
      this.dragging = this.screenToGround(ps[0].x, ps[0].y, this.dragAnchor);
      this.lastMoveT = performance.now();
    } else if (ps.length >= 2) {
      const [a, b] = ps;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const anchor = new THREE.Vector3();
      if (this.screenToGround(mx, my, anchor)) {
        this.pinch = { dist: Math.max(8, Math.hypot(a.x - b.x, a.y - b.y)), logW: this.rawLogW, anchor };
      }
      this.velX = this.velZ = 0;
    }
  }

  private moveGesture(): void {
    const ps = [...this.pointers.values()];
    const now = performance.now();
    const dtm = Math.max(1, now - this.lastMoveT) / 1000;
    const pcx = this.cx;
    const pcz = this.cz;
    if (this.pinch && ps.length >= 2) {
      const [a, b] = ps;
      const d = Math.max(8, Math.hypot(a.x - b.x, a.y - b.y));
      this.rawLogW = this.pinch.logW + Math.log(this.pinch.dist / d);
      this.constrain(false);
      this.apply();
      this.glue((a.x + b.x) / 2, (a.y + b.y) / 2, this.pinch.anchor);
    } else if (this.dragging && ps.length === 1) {
      this.glue(ps[0].x, ps[0].y, this.dragAnchor);
      // velocity (smoothed) for inertia
      const vx = (this.cx - pcx) / dtm;
      const vz = (this.cz - pcz) / dtm;
      const a = Math.min(1, dtm * 18);
      this.velX += (vx - this.velX) * a;
      this.velZ += (vz - this.velZ) * a;
      const maxV = this.width * 4;
      const v = Math.hypot(this.velX, this.velZ);
      if (v > maxV) {
        this.velX *= maxV / v;
        this.velZ *= maxV / v;
      }
    }
    this.lastMoveT = now;
  }

  private emitUnitDrag(x: number, y: number, clientX: number, clientY: number, phase: "move" | "end" | "cancel"): void {
    const cb = this.opts.onUnitDrag;
    if (!cb) return;
    if (this.screenToGround(x, y, this.tapPoint, 0)) {
      unproject(wrapX(this.tapPoint.x), this.tapPoint.z, this.tapLL);
      cb(this.tapLL.lon, this.tapLL.lat, clientX, clientY, phase);
    } else if (phase !== "move") cb(NaN, NaN, clientX, clientY, "cancel");
  }

  /** For stats: world height visible at the centre. */
  get heightKm(): number {
    return this.width / this.camera.aspect;
  }
}

export { MAP_HEIGHT };
