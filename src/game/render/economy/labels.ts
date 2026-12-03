/**
 * Feira name plates: one painted canvas atlas row per Feira ("Feira de Toti" on a parchment pennant
 * with the Feira's pigment), drawn as screen-sized instanced quads above the hub (UI, not a
 * structure). The atlas is rebuilt only when the set of names changes; positions are static per build.
 */
import * as THREE from "three";
import { WORLD_GLSL } from "../core/contract";

const ROW_H = 44;
const COL_W = 512;
const COLS = 4;
const ATLAS_W = COL_W * COLS;
const MAX_ROWS = 256;

const LABEL_VERT =
  WORLD_GLSL +
  /* glsl */ `
attribute vec4 iL; // x, z, slot (row·4 + column), width px
attribute float iT; // zoom tier: 2 any zoom, 1 regional zoom, 0 zoomed in only
uniform float uLift;
uniform float uK;
uniform float uRows;
uniform vec2 uViewport;
varying vec2 vUv;
varying float vA;
void main() {
  vec2 xz = iL.xy;
  vec2 ll = xzToLonLat(xz);
  vec3 w = vec3(xz.x, max(groundY(xz), 0.0), xz.y);
  float kmpp = kmPerPixelAt(w);
  w.y += kmpp * 30.0;
  vec4 clip = projectionMatrix * viewMatrix * vec4(w, 1.0);
  float fog = 1.0 - smoothstep(0.3, 0.6, gessoAt(ll));
  // fade when zoomed far out (they would pile up) and when very close (the tent speaks for itself)
  float zoomK = iT > 1.5 ? 1.0 - smoothstep(40.0, 70.0, kmpp) : iT > 0.5 ? 1.0 - smoothstep(9.0, 16.0, kmpp) : 1.0 - smoothstep(2.2, 3.6, kmpp);
  vA = uK * fog * zoomK;
  float wpx = iL.w;
  vec2 off = vec2(position.x * wpx, position.y * ${ROW_H.toFixed(1)}) * 0.62 * uPixelRatio;
  off.y += uLift * uPixelRatio;
  clip.xy += off / uViewport * 2.0 * clip.w;
  float col = mod(iL.z, ${COLS.toFixed(1)});
  float row = floor(iL.z / ${COLS.toFixed(1)} + 0.01);
  vUv = vec2((col * ${COL_W.toFixed(1)} + (position.x + 0.5) * wpx) / ${ATLAS_W.toFixed(1)}, 1.0 - (row + 0.5 - position.y) / uRows);
  gl_Position = vA < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : clip;
}
`;

const LABEL_FRAG = /* glsl */ `
uniform sampler2D tLabels;
varying vec2 vUv;
varying float vA;
void main() {
  vec4 c = texture2D(tLabels, vUv);
  float a = c.a * vA;
  if (a < 0.01) discard;
  gl_FragColor = vec4(pow(c.rgb, vec3(2.2)) * a, a);
}
`;

export interface LabelItem {
  name: string;
  color: number;
  x: number;
  z: number;
  /** Zoom tier (default 1): 2 shows at any zoom, 1 at regional zoom, 0 only zoomed in. */
  tier?: number;
}

export class FeiraLabels {
  readonly mesh: THREE.Mesh;
  private canvas: HTMLCanvasElement;
  private tex: THREE.CanvasTexture;
  private geo = new THREE.InstancedBufferGeometry();
  private mat: THREE.ShaderMaterial;
  private attr: THREE.InstancedBufferAttribute;
  private tierAttr: THREE.InstancedBufferAttribute;
  private key = "";

  /** liftPx: how far above the anchor the pennant's centre sits (CSS px). */
  constructor(uniforms: Record<string, THREE.IUniform>, renderOrder: number, liftPx = 26) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = ATLAS_W;
    this.canvas.height = ROW_H * 8;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    this.attr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ROWS * 3 * 4), 4);
    this.geo.setAttribute("iL", this.attr);
    this.tierAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ROWS * 3).fill(1), 1);
    this.geo.setAttribute("iT", this.tierAttr);
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, tLabels: { value: this.tex }, uK: { value: 0 }, uLift: { value: liftPx }, uRows: { value: 8 }, uViewport: { value: new THREE.Vector2(1600, 900) } },
      vertexShader: LABEL_VERT,
      fragmentShader: LABEL_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
  }

  /** Rebuild the atlas + instances (only when the names/positions changed). */
  set(items: LabelItem[], wrapW: number): void {
    const list = items.slice(0, MAX_ROWS);
    let key = "";
    for (const it of list) key += `${it.name}|${it.color}|${Math.round(it.x)}|${Math.round(it.z)}|${it.tier ?? 1};`;
    if (key === this.key) return;
    this.key = key;
    const rows = Math.max(8, 1 << Math.ceil(Math.log2(Math.max(1, Math.ceil(list.length / COLS)))));
    if (this.canvas.height !== rows * ROW_H) this.canvas.height = rows * ROW_H;
    const g = this.canvas.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, ATLAS_W, rows * ROW_H);
    g.font = "600 21px Georgia, 'Times New Roman', serif";
    g.textBaseline = "middle";
    g.textAlign = "center";
    const A = this.attr.array as Float32Array;
    const T = this.tierAttr.array as Float32Array;
    let n = 0;
    for (let r = 0; r < list.length; r++) {
      const it = list[r];
      const tw = Math.min(COL_W - 44, g.measureText(it.name).width);
      const wpx = Math.ceil(tw + 40);
      const y0 = Math.floor(r / COLS) * ROW_H;
      g.save();
      g.translate((r % COLS) * COL_W, 0);
      const cr = (it.color >> 16) & 255, cg = (it.color >> 8) & 255, cb = it.color & 255;
      // pennant: parchment body, pigment swallow-tails, ink rim
      g.save();
      g.beginPath();
      g.moveTo(4, y0 + 6);
      g.lineTo(wpx - 4, y0 + 6);
      g.lineTo(wpx - 14, y0 + ROW_H / 2);
      g.lineTo(wpx - 4, y0 + ROW_H - 6);
      g.lineTo(4, y0 + ROW_H - 6);
      g.lineTo(14, y0 + ROW_H / 2);
      g.closePath();
      const grd = g.createLinearGradient(0, y0 + 6, 0, y0 + ROW_H - 6);
      grd.addColorStop(0, "rgba(246,236,212,0.96)");
      grd.addColorStop(1, "rgba(226,208,170,0.96)");
      g.fillStyle = grd;
      g.shadowColor = "rgba(30,18,6,0.45)";
      g.shadowBlur = 5;
      g.shadowOffsetY = 2;
      g.fill();
      g.shadowColor = "transparent";
      g.lineWidth = 2;
      g.strokeStyle = `rgb(${cr * 0.45},${cg * 0.45},${cb * 0.45})`;
      g.stroke();
      g.fillStyle = `rgb(${cr},${cg},${cb})`;
      g.fillRect(16, y0 + 9, 5, ROW_H - 18);
      g.fillRect(wpx - 21, y0 + 9, 5, ROW_H - 18);
      g.fillStyle = "#3a2410";
      g.fillText(it.name, wpx / 2, y0 + ROW_H / 2 + 1, COL_W - 44);
      g.restore();
      g.restore();
      for (const off of [-wrapW, 0, wrapW]) {
        const o = n * 4;
        A[o] = it.x + off;
        A[o + 1] = it.z;
        A[o + 2] = r;
        A[o + 3] = wpx;
        T[n] = it.tier ?? 1;
        n++;
      }
    }
    this.mat.uniforms.uRows.value = rows;
    this.tex.needsUpdate = true;
    this.attr.needsUpdate = true;
    this.tierAttr.needsUpdate = true;
    this.geo.instanceCount = n;
  }

  update(k: number, vw: number, vh: number): void {
    this.mat.uniforms.uK.value = k;
    (this.mat.uniforms.uViewport.value as THREE.Vector2).set(vw, vh);
    this.mesh.visible = k > 0.001 && (this.geo.instanceCount ?? 0) > 0;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
    this.tex.dispose();
  }
}
