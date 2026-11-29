/**
 * Unit kits for the city miniatures (non-indexed, flat-shaded in the fragment via derivatives).
 * Every building is ONE of two shared kits; the vertex shader shapes it per instance:
 *  - BOX kit: walls (role 0) x,z ∈ [−0.5, 0.5], y ∈ [0, 1]; gable roof (eaves role 1, ridge role 2)
 *    that collapses to a flat roof when roofH = 0; four stilt legs (role 3, y ∈ [−1, 0]) that vanish
 *    when stilt = 0.
 *  - ROUND kit: 10-sided walls (role 0); roof rings (eave 1, ring1 4, ring2 5, apex 2) whose radius and
 *    height the shader picks by shape (cone tent / dome / flat crenel).
 * aUv: (u = metres-ish along the face in unit space, v = 0 bottom … 1 top of the face).
 */
import * as THREE from "three";

export const ROLE = { wall: 0, eave: 1, apex: 2, leg: 3, ring1: 4, ring2: 5 } as const;

class Builder {
  pos: number[] = [];
  role: number[] = [];
  uv: number[] = [];
  v(x: number, y: number, z: number, role: number, u: number, vv: number) {
    this.pos.push(x, y, z);
    this.role.push(role);
    this.uv.push(u, vv);
  }
  quad(a: number[], b: number[], c: number[], d: number[]) {
    // each: [x, y, z, role, u, v]; a-b-c-d counter-clockwise seen from outside
    for (const p of [a, b, c, a, c, d]) this.v(p[0], p[1], p[2], p[3], p[4], p[5]);
  }
  tri(a: number[], b: number[], c: number[]) {
    for (const p of [a, b, c]) this.v(p[0], p[1], p[2], p[3], p[4], p[5]);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("aRole", new THREE.Float32BufferAttribute(this.role, 1));
    g.setAttribute("aUv", new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }
}

export function buildBoxKit(): THREE.BufferGeometry {
  const b = new Builder();
  const h = 0.5;
  // walls: south (+z), east (+x), north (−z), west (−x); u runs along the face (unit length 1)
  const W = 0;
  b.quad([-h, 0, h, W, 0, 0], [h, 0, h, W, 1, 0], [h, 1, h, W, 1, 1], [-h, 1, h, W, 0, 1]);
  b.quad([h, 0, h, W, 0, 0], [h, 0, -h, W, 1, 0], [h, 1, -h, W, 1, 1], [h, 1, h, W, 0, 1]);
  b.quad([h, 0, -h, W, 0, 0], [-h, 0, -h, W, 1, 0], [-h, 1, -h, W, 1, 1], [h, 1, -h, W, 0, 1]);
  b.quad([-h, 0, -h, W, 0, 0], [-h, 0, h, W, 1, 0], [-h, 1, h, W, 1, 1], [-h, 1, -h, W, 0, 1]);
  // gable roof along x, eaves overhang slightly; ridge (role 2) at z = 0 raised by roofH in the shader
  const e = 0.56;
  const E = ROLE.eave;
  const R = ROLE.apex;
  b.quad([-e, 1, e, E, 0, 0], [e, 1, e, E, 1, 0], [e, 1, 0, R, 1, 1], [-e, 1, 0, R, 0, 1]);
  b.quad([e, 1, -e, E, 0, 0], [-e, 1, -e, E, 1, 0], [-e, 1, 0, R, 1, 1], [e, 1, 0, R, 0, 1]);
  // eave undersides (seen from low angles) — a thin flat slab closing the overhang
  b.quad([-e, 1, -e, E, 0, 0], [e, 1, -e, E, 1, 0], [e, 1, e, E, 1, 1], [-e, 1, e, E, 0, 1]);
  // gable ends
  b.tri([h, 1, h, E, 0, 0], [h, 1, -h, E, 1, 0], [h, 1, 0, R, 0.5, 1]);
  b.tri([-h, 1, -h, E, 0, 0], [-h, 1, h, E, 1, 0], [-h, 1, 0, R, 0.5, 1]);
  // stilt legs (role 3): thin posts under the corners, y ∈ [−1, 0]
  const L = ROLE.leg;
  const s = 0.05;
  for (const [cx, cz] of [
    [-0.4, -0.4],
    [0.4, -0.4],
    [0.4, 0.4],
    [-0.4, 0.4],
    [0, 0.42],
    [0, -0.42],
  ]) {
    const x0 = cx - s;
    const x1 = cx + s;
    const z0 = cz - s;
    const z1 = cz + s;
    b.quad([x0, -1, z1, L, 0, 0], [x1, -1, z1, L, 1, 0], [x1, 0, z1, L, 1, 1], [x0, 0, z1, L, 0, 1]);
    b.quad([x1, -1, z1, L, 0, 0], [x1, -1, z0, L, 1, 0], [x1, 0, z0, L, 1, 1], [x1, 0, z1, L, 0, 1]);
    b.quad([x1, -1, z0, L, 0, 0], [x0, -1, z0, L, 1, 0], [x0, 0, z0, L, 1, 1], [x1, 0, z0, L, 0, 1]);
    b.quad([x0, -1, z0, L, 0, 0], [x0, -1, z1, L, 1, 0], [x0, 0, z1, L, 1, 1], [x0, 0, z0, L, 0, 1]);
  }
  return b.build();
}

export function buildRoundKit(sides = 10): THREE.BufferGeometry {
  const b = new Builder();
  const ring = (i: number) => {
    const a = (i / sides) * Math.PI * 2;
    return [Math.cos(a), Math.sin(a)];
  };
  // unit directions are stored in position.xz; the shader scales them per role/shape
  for (let i = 0; i < sides; i++) {
    const [c0, s0] = ring(i);
    const [c1, s1] = ring(i + 1);
    const u0 = i / sides;
    const u1 = (i + 1) / sides;
    // wall (radius 0.5) — outward winding
    b.quad([c0 * 0.5, 0, s0 * 0.5, 0, u0, 0], [c0 * 0.5, 1, s0 * 0.5, 0, u0, 1], [c1 * 0.5, 1, s1 * 0.5, 0, u1, 1], [c1 * 0.5, 0, s1 * 0.5, 0, u1, 0]);
    // roof: eave → ring1 → ring2 → apex (y = 1 placeholder; shader lifts each ring)
    const rings = [ROLE.eave, ROLE.ring1, ROLE.ring2];
    for (let k = 0; k < rings.length; k++) {
      const ra = rings[k];
      const rb = k + 1 < rings.length ? rings[k + 1] : ROLE.apex;
      const va = k / 3;
      const vb = (k + 1) / 3;
      if (rb === ROLE.apex) {
        b.tri([c0, 1, s0, ra, u0, va], [0, 1, 0, rb, (u0 + u1) * 0.5, 1], [c1, 1, s1, ra, u1, va]);
      } else {
        b.quad([c0, 1, s0, ra, u0, va], [c0, 1, s0, rb, u0, vb], [c1, 1, s1, rb, u1, vb], [c1, 1, s1, ra, u1, va]);
      }
    }
  }
  return b.build();
}

/** Field patch: a subdivided unit quad (x,z ∈ [−0.5, 0.5]) so it drapes on the relief per vertex. */
export function buildFieldKit(n = 4): THREE.BufferGeometry {
  const pos: number[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x0 = i / n - 0.5;
      const x1 = (i + 1) / n - 0.5;
      const z0 = j / n - 0.5;
      const z1 = (j + 1) / n - 0.5;
      pos.push(x0, 0, z0, x0, 0, z1, x1, 0, z1, x0, 0, z0, x1, 0, z1, x1, 0, z0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/** Billboard quad for smoke / fire / dust / glow (corner in position.xy ∈ [−1, 1]). */
export function buildPuffKit(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  return g;
}
