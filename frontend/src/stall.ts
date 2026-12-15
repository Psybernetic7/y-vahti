// What a market stall looks like, after photos of the Tampere Christmas Market: a small wooden hut with
// a snowy gable roof along the row, a lit serving window with its flap up, a sign and a fir garland.
// Anything wider than a hut becomes a market tent. Every piece goes into one mesh, coloured per corner.
import * as THREE from 'three';

const TENT_FROM_M = 10;
const WALLS = [0x521b15, 0x521b15, 0x5a2117, 0x451814, 0x665020, 0x514c45, 0x6b675f]; // mostly red, some ochre, grey and white
const GOODS = [0xc23b2e, 0xe8d9b8, 0x3f6f4a, 0xd8962f, 0x7c4a2a, 0xf2e6cf, 0x39567e];
const SNOW = 0x818da8;
const FIR = 0x16281d;
const BULB = 0xffd79a;
const WARM = 0xffb765;
const TRIM = 0x98958f;

type P = [x: number, y: number, z: number];

/** Same numbers every time for the same stall, so it does not change when it is redrawn. */
function dice(seed: string): () => number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

class Builder {
  private readonly pos: number[] = [];
  private readonly col: number[] = [];
  private readonly c = new THREE.Color();

  /** Four corners in order; `to` colours the last two corners, for a gradient. */
  quad(a: P, b: P, c: P, d: P, colour: number, shade = 1, to = colour, toShade = shade): void {
    this.corner(a, colour, shade);
    this.corner(b, colour, shade);
    this.corner(c, to, toShade);
    this.corner(a, colour, shade);
    this.corner(c, to, toShade);
    this.corner(d, to, toShade);
  }

  tri(a: P, b: P, c: P, colour: number, shade = 1): void {
    for (const p of [a, b, c]) this.corner(p, colour, shade);
  }

  box([x0, y0, z0]: P, [x1, y1, z1]: P, colour: number, shade = 1): void {
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], colour, shade); // front
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], colour, shade * 0.6);
    this.quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], colour, shade * 0.75);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], colour, shade * 0.75);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], colour, shade * 1.1);
  }

  /** A small eight-sided lump: a tuft of fir or a light bulb. */
  lump([x, y, z]: P, r: number, colour: number, shade = 1): void {
    const ring: P[] = [[x + r, y, z], [x, y + r, z], [x - r, y, z], [x, y - r, z]];
    for (let i = 0; i < 4; i++) {
      this.tri(ring[i], ring[(i + 1) % 4], [x, y, z + r], colour, shade);
      this.tri(ring[i], ring[(i + 1) % 4], [x, y, z - r], colour, shade * 0.7);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }

  private corner(p: P, colour: number, shade: number): void {
    this.pos.push(...p);
    this.c.setHex(colour);
    this.col.push(this.c.r * shade, this.c.g * shade, this.c.b * shade);
  }
}

/** Snowy gable roof with its ridge along x. */
function roof(b: Builder, w: number, d: number, wall: number, top: number, over: number): void {
  const x = w / 2 + over;
  const drop = ((top - wall) / (d / 2)) * over;
  for (const s of [1, -1]) {
    const eave = (s * d) / 2 + s * over;
    b.quad([-x, eave, wall - drop], [x, eave, wall - drop], [x, 0, top], [-x, 0, top], SNOW, s > 0 ? 0.62 : 0.5, SNOW, s > 0 ? 0.8 : 0.62);
    b.quad([-x, eave, wall - drop - 0.14], [x, eave, wall - drop - 0.14], [x, eave, wall - drop], [-x, eave, wall - drop], SNOW, 0.75);
    for (const e of [-x, x]) b.quad([e, eave, wall - drop - 0.14], [e, 0, top - 0.14], [e, 0, top], [e, eave, wall - drop], SNOW, 0.7);
  }
}

function hut(w: number, d: number, h: number, seed: string): THREE.BufferGeometry {
  const b = new Builder();
  const roll = dice(seed);
  const colour = WALLS[Math.floor(roll() * WALLS.length)];
  const wall = h * 0.7;
  const [x, y] = [w / 2, d / 2];

  // Horizontal boards; the front is lit by its own window
  const boards = Math.round(wall / 0.19);
  for (let i = 0; i < boards; i++) {
    const [z0, z1] = [(i / boards) * wall, ((i + 1) / boards) * wall];
    const s = 0.85 + 0.15 * roll();
    b.quad([-x, y, z0], [x, y, z0], [x, y, z1], [-x, y, z1], colour, 0.75 * s, colour, 1.05 * s);
    b.quad([-x, -y, z0], [x, -y, z0], [x, -y, z1], [-x, -y, z1], colour, 0.4 * s, colour, 0.55 * s);
    for (const e of [-x, x]) b.quad([e, -y, z0], [e, y, z0], [e, y, z1], [e, -y, z1], colour, 0.48 * s, colour, 0.66 * s);
  }
  for (const e of [-x, x]) b.tri([e, -y, wall], [e, y, wall], [e, 0, h - 0.06], colour, 0.6);
  for (const e of [-x, x]) for (const f of [-y, y]) b.box([e - 0.06, f - 0.06, 0], [e + 0.06, f + 0.06, wall], TRIM, f > 0 ? 0.7 : 0.4);
  b.quad([-x - 0.02, -0.4, 0.05], [-x - 0.02, 0.4, 0.05], [-x - 0.02, 0.4, 1.9], [-x - 0.02, -0.4, 1.9], TRIM, 0.55); // door

  // Serving window: warm inside, goods on two shelves, counter below, flap above
  const half = w * 0.42;
  const [sill, head] = [0.98, wall - 0.12];
  const f = y + 0.02;
  b.quad([-half, f, sill], [half, f, sill], [half, f, head], [-half, f, head], 0xb06a2c, 1, WARM, 1);
  for (const [z, size] of [[sill, 0.2], [(sill + head) / 2, 0.15]] as const) {
    b.box([-half, f, z - 0.03], [half, f + 0.04, z], 0x5b3a1e);
    for (let gx = -half + 0.12; gx < half - 0.12; gx += size * (1.1 + roll() * 0.7)) {
      const tall = size * (0.6 + roll());
      b.box([gx - size * 0.4, f, z], [gx + size * 0.4, f + 0.05, z + tall], GOODS[Math.floor(roll() * GOODS.length)], 0.8);
    }
  }
  b.box([-half - 0.06, f, sill - 0.08], [half + 0.06, y + 0.38, sill - 0.02], 0xa87a4a, 0.9);
  const out = y + 0.95;
  b.quad([-half, f, head], [half, f, head], [half, out, head + 0.2], [-half, out, head + 0.2], 0xc98f4e, 1, 0xc98f4e, 0.6); // lit from below
  b.quad([-half, f, head + 0.05], [half, f, head + 0.05], [half, out, head + 0.25], [-half, out, head + 0.25], SNOW, 0.7);
  b.quad([-half, out, head + 0.2], [half, out, head + 0.2], [half, out, head + 0.25], [-half, out, head + 0.25], TRIM, 0.8);

  roof(b, w, d, wall, h, 0.22);
  b.box([-0.62, y + 0.2, wall + 0.16], [0.62, y + 0.27, wall + 0.62], TRIM, 0.6);
  b.box([-0.56, y + 0.27, wall + 0.22], [0.56, y + 0.29, wall + 0.56], 0x1a2550);

  // Garland with lights: along the eave and down both front corners
  const garland = (from: P, to: P): void => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const n = Math.round(length / 0.13);
    for (let i = 0; i <= n; i++) {
      const at = (k: 0 | 1 | 2, spread: number) => from[k] + ((to[k] - from[k]) * i) / n + (roll() - 0.5) * spread;
      b.lump([at(0, 0.1), at(1, 0.1), at(2, 0.1)], 0.09 + roll() * 0.06, FIR, 0.7 + roll() * 0.6);
      if (i % 2) b.lump([at(0, 0.14), at(1, 0.06) + 0.12, at(2, 0.14)], 0.035, BULB);
    }
  };
  const eave = wall - 0.1;
  garland([-x - 0.15, y + 0.24, eave], [x + 0.15, y + 0.24, eave]);
  for (const e of [-x - 0.02, x + 0.02]) garland([e, y + 0.12, eave], [e, y + 0.12, 0.3]);
  return b.build();
}

function tent(w: number, d: number, h: number): THREE.BufferGeometry {
  const b = new Builder();
  const wall = h * 0.6;
  const [x, y] = [w / 2, d / 2];
  const cloth = 0x9a927f;
  b.quad([-x, -y, 0], [x, -y, 0], [x, -y, wall], [-x, -y, wall], cloth, 0.45, cloth, 0.6);
  for (const e of [-x, x]) {
    b.quad([e, -y, 0], [e, y, 0], [e, y, wall], [e, -y, wall], cloth, 0.55, cloth, 0.75);
    b.tri([e, -y, wall], [e, y, wall], [e, 0, h - 0.06], cloth, 0.75);
  }
  // The front is lit from inside, with a post every 3 m or so
  b.quad([-x, y, 0], [x, y, 0], [x, y, wall], [-x, y, wall], 0x8a5a2c, 1, WARM, 0.95);
  const bays = Math.round(w / 3);
  for (let i = 0; i <= bays; i++) {
    const e = -x + (i / bays) * w;
    b.box([e - 0.07, y, 0], [e + 0.07, y + 0.08, wall], TRIM, 0.7);
  }
  b.box([-x, y, 0], [x, y + 0.05, 0.9], 0x5b3a1e, 0.8);
  roof(b, w, d, wall, h, 0.15);
  for (let e = -x; e <= x; e += 0.4) b.lump([e, y + 0.25, wall - 0.15], 0.04, BULB);
  return b.build();
}

const shapes = new Map<string, THREE.BufferGeometry>(); // kept, because the editor redraws often
const body = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
const glow = new THREE.MeshBasicMaterial({ color: WARM, transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending });
const pool = new THREE.PlaneGeometry(1, 1);

/** Soft light on the ground in front of the window: bright at the hut, gone at the far edge. */
function poolTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 58, 2, 32, 58, 32);
  r.addColorStop(0, '#fff');
  r.addColorStop(1, '#000');
  g.setTransform(1, 0, 0, 1.75, 0, -43.5);
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/** A stall standing at the origin with its front towards +y. Its geometry is shared: do not dispose it. */
export function stallModel(id: string, w: number, d: number, h: number): THREE.Group {
  const key = `${id}|${w}|${d}|${h}`;
  let shape = shapes.get(key);
  if (!shape) shapes.set(key, (shape = w > TENT_FROM_M ? tent(w, d, h) : hut(w, d, h, id)));
  glow.map ??= poolTexture();
  const light = new THREE.Mesh(pool, glow);
  const model = new THREE.Mesh(shape, body);
  light.userData.shared = model.userData.shared = true;
  light.scale.set(w * 1.5, 3.4, 1);
  light.position.set(0, d / 2 + 1.6, 0.12);
  light.renderOrder = 7;
  const g = new THREE.Group();
  g.add(model, light);
  return g;
}
