// What a market stall looks like, after photos of the Tampere Christmas Market: a small wooden hut with
// a snowy gable roof along the row, a lit serving window with its flap up, a sign and a fir garland.
// Anything wider than a hut becomes a market tent. Every piece goes into one mesh, coloured per corner,
// and the boards, snow and tent cloth get a painted texture from hut-textures.ts that the colour tints.
import * as THREE from 'three';
import { BOARDS, PANELS, cloth, snow, weatherboard } from './hut-textures';

const TENT_FROM_M = 10;
const WALLS = [0x521b15, 0x521b15, 0x5a2117, 0x451814, 0x665020, 0x514c45, 0x6b675f]; // mostly red, some ochre, grey and white
// Seen in videos of the 2026 market; every other hut gets a colour from the mix above
const KNOWN: Record<string, number> = { HUT_14: 0x521b15, HUT_17: 0x665020, HUT_24: 0x521b15, HUT_25: 0x521b15, HUT_40: 0x6a1c14 };
const SHOPS = new Set(['HUT_10', 'HUT_11', 'HUT_12', 'HUT_13']); // the craft quarter: glass fronts instead of a hatch
const GOODS = [0xc23b2e, 0xe8d9b8, 0x3f6f4a, 0xd8962f, 0x7c4a2a, 0xf2e6cf, 0x39567e];
const SNOW = 0x818da8;
const LIT_SNOW = 0xa0919a; // snow on the front eave, in the warm light of the garland
const ICE = 0xc4d4ea;
const BOARD_M = 0.19; // weatherboard height
const SNOW_M = 2.5; // how far the snow texture runs before it repeats
const TIMBER = 0x9a7a56; // unpainted pine: counters, shelves, the flap
const FIR = 0x16281d;
const BULB = 0xffd79a;
const WARM = 0xffb765;
const TRIM = 0x98958f;

export type P = [x: number, y: number, z: number];

/** Same numbers every time for the same stall, so it does not change when it is redrawn. */
export function dice(seed: string): () => number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

// Which of the stall's materials a piece is drawn with: see `body` below
const PLAIN = 0;
const WOOD = 1;
const SNOWY = 2;
const CLOTH = 3;

type Bucket = { pos: number[]; col: number[]; uv: number[] };

export class Builder {
  private readonly buckets: Bucket[] = [];
  private at!: Bucket;
  private su = 1;
  private sv = 1;
  private readonly c = new THREE.Color();

  constructor() {
    this.use(PLAIN);
  }

  /** Draw what follows with material `mat` of the mesh's list, its texture repeating every `su` by `sv`
   * metres, laid flat on the face from the side it faces most. Pieces end up grouped by material. */
  use(mat: number, su = 1, sv = su): void {
    this.at = this.buckets[mat] ??= { pos: [], col: [], uv: [] };
    [this.su, this.sv] = [su, sv];
  }

  /** Four corners in order; `to` colours the last two corners, for a gradient. */
  quad(a: P, b: P, c: P, d: P, colour: number, shade = 1, to = colour, toShade = shade): void {
    const ax = this.axes(a, b, c, d);
    this.corner(a, colour, shade, ax);
    this.corner(b, colour, shade, ax);
    this.corner(c, to, toShade, ax);
    this.corner(a, colour, shade, ax);
    this.corner(c, to, toShade, ax);
    this.corner(d, to, toShade, ax);
  }

  tri(a: P, b: P, c: P, colour: number, shade = 1): void {
    const ax = this.axes(a, b, c, c);
    for (const p of [a, b, c]) this.corner(p, colour, shade, ax);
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
    let [pos, col, uv]: number[][] = [[], [], []];
    const g = new THREE.BufferGeometry();
    this.buckets.forEach((k, mat) => {
      if (k.pos.length && this.buckets.length > 1) g.addGroup(pos.length / 3, k.pos.length / 3, mat);
      [pos, col, uv] = [pos.concat(k.pos), col.concat(k.col), uv.concat(k.uv)];
    });
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return g;
  }

  /** The two coordinates a face's texture runs along: the ones it does not face. */
  private axes(a: P, b: P, c: P, d: P): [number, number] {
    let n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]));
    if (n.lengthSq() < 1e-12) n = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]).cross(new THREE.Vector3(d[0] - a[0], d[1] - a[1], d[2] - a[2]));
    const [x, y, z] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
    return x >= y && x >= z ? [1, 2] : y >= z ? [0, 2] : [0, 1];
  }

  private corner(p: P, colour: number, shade: number, [u, v]: [number, number]): void {
    this.at.pos.push(...p);
    this.at.uv.push(p[u] / this.su, p[v] / this.sv);
    this.c.setHex(colour);
    this.at.col.push(this.c.r * shade, this.c.g * shade, this.c.b * shade);
  }
}

/** Fir garland with a light at every other tuft. */
export function garland(b: Builder, roll: () => number, from: P, to: P): void {
  const n = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / 0.13));
  for (let i = 0; i <= n; i++) {
    const at = (k: 0 | 1 | 2, spread: number) => from[k] + ((to[k] - from[k]) * i) / n + (roll() - 0.5) * spread;
    b.lump([at(0, 0.1), at(1, 0.1), at(2, 0.1)], 0.09 + roll() * 0.06, FIR, 0.7 + roll() * 0.6);
    if (i % 2) b.lump([at(0, 0.14), at(1, 0.06) + 0.12, at(2, 0.14)], 0.035, BULB);
  }
}

/** Snowy gable roof with its ridge along x: a thick layer with a rounded edge, warm from the garland
 * on the front eave, and icicles along the back where no lights warm it. */
function roof(b: Builder, roll: () => number, w: number, d: number, wall: number, top: number, over: number): void {
  const x = w / 2 + over;
  const drop = ((top - wall) / (d / 2)) * over;
  const [z, lip] = [wall - drop, 0.16];
  for (const s of [1, -1]) {
    const front = s > 0;
    const tone = front ? LIT_SNOW : SNOW;
    const eave = (s * d) / 2 + s * over;
    const out = eave + s * 0.04; // the snow hangs a little past the roof
    b.use(SNOWY, SNOW_M);
    b.quad([-x, eave, z], [x, eave, z], [x, 0, top], [-x, 0, top], tone, front ? 0.8 : 0.52, SNOW, front ? 0.9 : 0.68);
    b.quad([-x, out, z - 0.05], [x, out, z - 0.05], [x, eave, z], [-x, eave, z], tone, front ? 0.84 : 0.56);
    b.quad([-x, out, z - lip], [x, out, z - lip], [x, out, z - 0.05], [-x, out, z - 0.05], tone, front ? 0.66 : 0.42, tone, front ? 0.78 : 0.5);
    for (const e of [-x, x]) b.quad([e, out, z - lip], [e, 0, top - lip], [e, 0, top], [e, out, z], SNOW, 0.62);
    if (front) continue;
    b.use(PLAIN);
    for (let i = -x + 0.06; i < x - 0.06; i += 0.06 + roll() * 0.09) {
      if (roll() < 0.5) continue;
      const len = 0.04 + roll() ** 2 * 0.3;
      const [at, zb] = [out - s * 0.02, z - lip];
      b.tri([i - 0.018, at, zb], [i + 0.018, at, zb], [i, at, zb - len], ICE, 0.55);
      b.tri([i, at - 0.018, zb], [i, at + 0.018, zb], [i, at, zb - len], ICE, 0.42);
    }
  }
  b.use(PLAIN);
}

function hut(w: number, d: number, h: number, seed: string): THREE.BufferGeometry {
  const b = new Builder();
  const roll = dice(seed);
  const mixed = WALLS[Math.floor(roll() * WALLS.length)];
  const shop = SHOPS.has(seed);
  const colour = shop ? WALLS[0] : (KNOWN[seed] ?? mixed);
  const wall = h * 0.7;
  const [x, y] = [w / 2, d / 2];

  // Painted weatherboard. The light is baked in like the scan's: the front lit by its own window, the
  // walls darker near the ground and in the shadow of the eave
  const boards = Math.round(wall / BOARD_M);
  const board = wall / boards;
  const shade = (z: number) => (0.8 + 0.2 * Math.min(1, z / 0.7)) * (1 - 0.3 * Math.max(0, (z - wall + 0.45) / 0.45));
  b.use(WOOD, 2.4, board * BOARDS); // board edges fall on the texture's
  for (let i = 0; i < boards; i++) {
    const [z0, z1] = [i * board, (i + 1) * board];
    const s = 0.94 + 0.08 * roll();
    const [s0, s1] = [s * shade(z0), s * shade(z1)];
    b.quad([-x, y, z0], [x, y, z0], [x, y, z1], [-x, y, z1], colour, 1.02 * s0, colour, 1.02 * s1);
    b.quad([-x, -y, z0], [x, -y, z0], [x, -y, z1], [-x, -y, z1], colour, 0.53 * s0, colour, 0.53 * s1);
    for (const e of [-x, x]) b.quad([e, -y, z0], [e, y, z0], [e, y, z1], [e, -y, z1], colour, 0.64 * s0, colour, 0.64 * s1);
  }
  for (const e of [-x, x]) b.tri([e, -y, wall], [e, y, wall], [e, 0, h - 0.06], colour, 0.5);
  b.quad([-x - 0.02, -0.4, 0.05], [-x - 0.02, 0.4, 0.05], [-x - 0.02, 0.4, 1.9], [-x - 0.02, -0.4, 1.9], colour, 0.5, colour, 0.54); // door, in the hut's own paint, a shade darker than the wall
  b.use(PLAIN);
  for (const e of [-x, x]) for (const f of [-y, y]) b.box([e - 0.06, f - 0.06, 0], [e + 0.06, f + 0.06, wall], TRIM, f > 0 ? 0.7 : 0.4);

  // Snow swept against the back and the back half of the sides
  b.use(SNOWY, SNOW_M);
  const bank = 0.3;
  b.quad([-x - bank, -y - bank, 0.01], [x + bank, -y - bank, 0.01], [x, -y - 0.01, 0.22], [-x, -y - 0.01, 0.22], SNOW, 0.46, SNOW, 0.56);
  for (const e of [-1, 1]) {
    const side = e * (x + 0.01);
    b.quad([e * (x + bank), -y - bank, 0.01], [e * (x + bank), -0.5, 0.01], [side, -0.5, 0.12], [side, -y, 0.22], SNOW, 0.5, SNOW, 0.6);
  }
  b.use(PLAIN);

  if (shop) shopFront(b, roll, w, y, wall);
  else hatch(b, roll, w, y, wall);

  roof(b, roll, w, d, wall, h, 0.22);
  b.box([-0.62, y + 0.2, wall + 0.16], [0.62, y + 0.27, wall + 0.62], TRIM, 0.6);
  b.box([-0.56, y + 0.27, wall + 0.22], [0.56, y + 0.29, wall + 0.56], 0x1a2550);

  // Garlands along the eave and down both front corners
  const eave = wall - 0.1;
  garland(b, roll, [-x - 0.15, y + 0.24, eave], [x + 0.15, y + 0.24, eave]);
  for (const e of [-x - 0.02, x + 0.02]) garland(b, roll, [e, y + 0.12, eave], [e, y + 0.12, 0.3]);
  return b.build();
}

/** Floor-to-ceiling glass in a white frame, with tables of goods inside. */
function shopFront(b: Builder, roll: () => number, w: number, y: number, wall: number): void {
  const [half, sill, head] = [w / 2 - 0.12, 0.2, wall - 0.2];
  const f = y + 0.02;
  b.quad([-half, f, sill], [half, f, sill], [half, f, head], [-half, f, head], 0x9c7448, 0.9, 0xffdfae, 0.95);
  for (let gx = -half + 0.3; gx < half - 0.5; gx += 0.9 + roll() * 0.5) {
    b.box([gx, f, 0.3], [gx + 0.75, f + 0.02, 0.85], 0xcfc4b2, 0.7); // table cloth
    for (const k of [0.08, 0.3, 0.52]) b.box([gx + k, f, 0.85], [gx + k + 0.16, f + 0.03, 1 + roll() * 0.3], GOODS[Math.floor(roll() * GOODS.length)], 0.8);
  }
  b.box([-half - 0.1, f, 0.05], [half + 0.1, f + 0.06, sill], TRIM, 0.9);
  b.box([-half - 0.1, f, head], [half + 0.1, f + 0.06, head + 0.1], TRIM, 0.9);
  const panes = Math.round(w / 1.2);
  for (let i = 0; i <= panes; i++) {
    const e = -half + (i / panes) * 2 * half;
    b.box([e - 0.05, f, sill], [e + 0.05, f + 0.06, head], i % 2 ? 0x2a2d33 : TRIM, 0.9);
  }
}

/** Serving hatch with its flap up. */
function hatch(b: Builder, roll: () => number, w: number, y: number, wall: number): void {
  // Serving window: warm inside, goods on two shelves, counter below, flap above
  const half = w * 0.42;
  const [sill, head] = [0.98, wall - 0.12];
  const f = y + 0.02;
  b.quad([-half, f, sill], [half, f, sill], [half, f, head], [-half, f, head], 0xb06a2c, 1, WARM, 1);
  for (const [z, size] of [[sill, 0.2], [(sill + head) / 2, 0.15]] as const) {
    b.use(WOOD, 1.2, BOARD_M * BOARDS);
    b.box([-half, f, z - 0.03], [half, f + 0.04, z], 0x6b4524);
    b.use(PLAIN);
    for (let gx = -half + 0.12; gx < half - 0.12; gx += size * (1.1 + roll() * 0.7)) {
      const tall = size * (0.6 + roll());
      b.box([gx - size * 0.4, f, z], [gx + size * 0.4, f + 0.05, z + tall], GOODS[Math.floor(roll() * GOODS.length)], 0.8);
    }
  }
  const out = y + 0.95;
  b.use(WOOD, 1.2, BOARD_M * BOARDS);
  b.box([-half - 0.06, f, sill - 0.08], [half + 0.06, y + 0.38, sill - 0.02], TIMBER, 1.05);
  b.quad([-half, f, head], [half, f, head], [half, out, head + 0.2], [-half, out, head + 0.2], 0xd29a5c, 1, 0xc98f4e, 0.6); // lit from below
  b.use(SNOWY, SNOW_M);
  b.quad([-half, f, head + 0.05], [half, f, head + 0.05], [half, out, head + 0.25], [-half, out, head + 0.25], SNOW, 0.72);
  b.use(PLAIN);
  b.quad([-half, out, head + 0.2], [half, out, head + 0.2], [half, out, head + 0.25], [-half, out, head + 0.25], TRIM, 0.8);
}

function tent(w: number, d: number, h: number): THREE.BufferGeometry {
  const b = new Builder();
  const roll = dice(`tent ${w} ${d}`);
  const wall = h * 0.6;
  const [x, y] = [w / 2, d / 2];
  const fabric = 0x9a927f;
  b.use(CLOTH, PANELS, wall); // panels a metre wide, dirt at the foot
  b.quad([-x, -y, 0], [x, -y, 0], [x, -y, wall], [-x, -y, wall], fabric, 0.48, fabric, 0.64);
  for (const e of [-x, x]) b.quad([e, -y, 0], [e, y, 0], [e, y, wall], [e, -y, wall], fabric, 0.58, fabric, 0.8);
  b.use(CLOTH, PANELS, h);
  for (const e of [-x, x]) b.tri([e, -y, wall], [e, y, wall], [e, 0, h - 0.06], fabric, 0.8);
  // The front is lit from inside, with a post every 3 m or so
  b.use(PLAIN);
  b.quad([-x, y, 0], [x, y, 0], [x, y, wall], [-x, y, wall], 0x8a5a2c, 1, WARM, 0.95);
  const bays = Math.round(w / 3);
  for (let i = 0; i <= bays; i++) {
    const e = -x + (i / bays) * w;
    b.box([e - 0.07, y, 0], [e + 0.07, y + 0.08, wall], TRIM, 0.7);
  }
  b.use(WOOD, 1.2, BOARD_M * BOARDS);
  b.box([-x, y, 0], [x, y + 0.05, 0.9], 0x6b4524, 0.9);
  b.use(PLAIN);
  roof(b, roll, w, d, wall, h, 0.15);
  for (let e = -x; e <= x; e += 0.4) b.lump([e, y + 0.25, wall - 0.15], 0.04, BULB);
  return b.build();
}

const shapes = new Map<string, THREE.BufferGeometry>(); // kept, because the editor redraws often
const plain = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
const body = [plain, plain.clone(), plain.clone(), plain.clone()]; // PLAIN, WOOD, SNOWY, CLOTH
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
  if (!body[WOOD].map) [body[WOOD].map, body[SNOWY].map, body[CLOTH].map] = [weatherboard(), snow(), cloth()];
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
