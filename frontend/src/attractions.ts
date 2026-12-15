// The rest of the organisers' map that is not a hut: service cabins, the sauna, the stage, the carousel, the
// light tree, the red ball, the gift and the sleigh. Places and footprints are the map's. Looks and heights are
// estimates after videos of December 2026. Everything faces +y, like the huts.
import * as THREE from 'three';
import { Builder, dice, garland, type P } from './stall';

const solid = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
const SNOW = 0x98a3b6;
const RED = 0x6a1715;
const GOLD = 0xd9a84a;
const BULB = 0xffd79a;

/** Flat sign with one line of text, facing +y; `back` is null for lone glowing letters. */
function sign(text: string, w: number, h: number, colour: string, back: string | null, font = 'bold 100px Arial, sans-serif'): THREE.Mesh {
  const c = document.createElement('canvas');
  c.height = 160;
  c.width = Math.round((160 * w) / h);
  const g = c.getContext('2d')!;
  if (back) {
    g.fillStyle = back;
    g.fillRect(0, 0, c.width, c.height);
  }
  g.fillStyle = colour;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = font;
  g.fillText(text, c.width / 2, 84, c.width * 0.92);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map, transparent: !back, side: THREE.DoubleSide }));
  face.rotation.set(Math.PI / 2, Math.PI, 0);
  return face;
}

/** Site cabin or container with a snowy roof; the map's word for it, if any, on both long sides. */
export function cabin(w: number, d: number, h: number, label?: string): THREE.Object3D {
  const b = new Builder();
  const [x, y] = [w / 2, d / 2];
  const wall = 0x35506b;
  b.box([-x, -y, 0.1], [x, y, h - 0.12], wall);
  for (let e = -x + 0.3; e < x - 0.2; e += 0.3)
    for (const s of [y, -y]) b.quad([e, s * 1.004, 0.2], [e + 0.1, s * 1.004, 0.2], [e + 0.1, s * 1.004, h - 0.2], [e, s * 1.004, h - 0.2], wall, 0.72);
  b.box([-x - 0.05, -y - 0.05, h - 0.12], [x + 0.05, y + 0.05, h], SNOW, 0.9);
  b.box([-0.45, y, 0.1], [0.45, y + 0.03, 2.05], 0x8e98a6, 0.8);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(b.build(), solid));
  for (const side of label ? [1, -1] : []) {
    const s = sign(label!, Math.min(w * 0.5, label!.length * 0.36 + 0.3), 0.42, '#f2f4f8', '#16233f');
    if (side < 0) s.rotation.set(Math.PI / 2, 0, 0);
    s.position.set(0, side * (y + 0.06), h - 0.4);
    g.add(s);
  }
  return g;
}

/** Black sauna container. The changing room by the street carries the name, the sauna itself has a glass front. */
export function sauna(w: number, d: number, h: number, label?: string): THREE.Object3D {
  const b = new Builder();
  const [x, y] = [w / 2, d / 2];
  b.box([-x, -y, 0.05], [x, y, h], 0x14161b, 1.2);
  b.box([-x, -y, h], [x, y, h + 0.06], SNOW, 0.7);
  const g = new THREE.Group();
  if (label === 'AITOSAUNA') {
    b.quad([-x + 0.15, y + 0.02, 0.35], [x - 0.15, y + 0.02, 0.35], [x - 0.15, y + 0.02, h - 0.25], [-x + 0.15, y + 0.02, h - 0.25], 0x1c2c4c, 1, 0x3c63b4);
    const s = sign(label, w * 0.95, 0.6, '#eef4ff', null);
    s.position.set(0, y - 0.1, h + 0.42);
    g.add(s);
  } else if (label) {
    const s = sign(label, w * 0.92, 1.1, '#d9962f', '#14161b', 'bold 92px "Old English Text MT", Georgia, serif');
    s.position.set(0, y + 0.03, h * 0.55);
    g.add(s);
  }
  g.add(new THREE.Mesh(b.build(), solid));
  return g;
}

/** Red hut, open at the front, with coloured lamps inside and a white star on the roof. */
export function stage(w: number, d: number, h: number): THREE.Object3D {
  const b = new Builder();
  const roll = dice('stage');
  const [x, y] = [w / 2, d / 2];
  b.box([-x, -y, 0], [x, y, 0.35], 0x4a3a2c);
  b.box([-x, -y, 0.35], [x, -y + 0.08, h - 0.25], RED);
  for (const s of [-1, 1]) {
    b.box([s * x - (s > 0 ? 0.08 : 0), -y, 0.35], [s * x + (s < 0 ? 0.08 : 0), y, h - 0.25], RED);
    b.box([s * (x - 0.3) - 0.3, y - 0.06, 0.35], [s * (x - 0.3) + 0.3, y, h - 0.25], RED, 1.2);
  }
  b.quad([-x + 0.1, -y + 0.1, 0.36], [x - 0.1, -y + 0.1, 0.36], [x - 0.1, -y + 0.1, h - 0.3], [-x + 0.1, -y + 0.1, h - 0.3], 0x17121a, 1, 0x3a1f3a);
  b.box([-x - 0.15, -y - 0.15, h - 0.25], [x + 0.15, y + 0.3, h], SNOW, 0.85);
  b.box([-x + 0.6, y - 0.05, h - 0.75], [x - 0.6, y + 0.05, h - 0.25], RED, 1.1);
  garland(b, roll, [-x, y + 0.32, h - 0.1], [x, y + 0.32, h - 0.1]);
  [0x35e06a, 0xff4a3a, 0x4a7dff, 0xff4a3a, 0x35e06a].forEach((c, i) => b.lump([(i - 2) * w * 0.15, 0, h - 0.5], 0.1, c));
  for (let i = 0; i < 5; i++) {
    const point = (k: number, r: number): P => [Math.sin((k * Math.PI) / 5) * r, y, h + 0.75 + Math.cos((k * Math.PI) / 5) * r];
    b.quad([0, y, h + 0.75], point(2 * i - 1, 0.3), point(2 * i, 0.75), point(2 * i + 1, 0.3), 0xf2ead2);
  }
  return new THREE.Mesh(b.build(), solid);
}

/** Round platform with painted horses under a cream, lit canopy with red on its edge. */
export function carousel(w: number, h: number): THREE.Object3D {
  const b = new Builder();
  const r = w / 2;
  const at = (k: number, n: number, q: number, z: number): P => [Math.cos((k / n) * 2 * Math.PI) * q, Math.sin((k / n) * 2 * Math.PI) * q, z];
  const eave = h * 0.68;
  for (let k = 0; k < 24; k++) {
    b.quad(at(k, 24, r * 0.94, 0), at(k + 1, 24, r * 0.94, 0), at(k + 1, 24, r * 0.94, 0.3), at(k, 24, r * 0.94, 0.3), 0x7a2a22);
    b.tri([0, 0, 0.3], at(k, 24, r * 0.94, 0.3), at(k + 1, 24, r * 0.94, 0.3), 0x6b5138);
    const cloth = k % 2 ? 0xd8c69a : 0xc9b588;
    b.tri([0, 0, h], at(k, 24, r, eave), at(k + 1, 24, r, eave), cloth);
    b.quad(at(k, 24, r, eave - 0.4), at(k + 1, 24, r, eave - 0.4), at(k + 1, 24, r, eave), at(k, 24, r, eave), k % 3 ? cloth : 0x9c2a22);
    b.lump(at(k, 24, r * 1.02, eave - 0.42), 0.06, BULB);
    b.quad(at(k, 24, 0.55, 0.3), at(k + 1, 24, 0.55, 0.3), at(k + 1, 24, 0.55, eave), at(k, 24, 0.55, eave), k % 2 ? GOLD : 0xb8a27a, 0.7, BULB, 0.9);
  }
  for (let k = 0; k < 8; k++) {
    const [px, py] = at(k, 8, r * 0.72, 0);
    b.box([px - 0.03, py - 0.03, 0.3], [px + 0.03, py + 0.03, eave], GOLD);
    const up = 0.95 + (k % 2) * 0.25;
    const ahead = ([a, s, z]: P): P => [px - Math.sin((k / 8) * 2 * Math.PI) * a + Math.cos((k / 8) * 2 * Math.PI) * s, py + Math.cos((k / 8) * 2 * Math.PI) * a + Math.sin((k / 8) * 2 * Math.PI) * s, z];
    const coat = [0xcfc6b4, 0x7c4a2c, 0x3c2c24][k % 3];
    for (const a of [-0.3, 0, 0.3]) b.lump(ahead([a, 0, up]), 0.24, coat);
    b.lump(ahead([0.5, 0, up + 0.3]), 0.16, coat);
    b.lump(ahead([0.68, 0, up + 0.42]), 0.12, coat);
    for (const a of [-0.35, 0.35]) b.quad(ahead([a - 0.05, 0, up - 0.55]), ahead([a + 0.05, 0, up - 0.55]), ahead([a + 0.06, 0, up]), ahead([a - 0.06, 0, up]), coat, 0.8);
  }
  b.lump([0, 0, h + 0.1], 0.18, BULB);
  return new THREE.Mesh(b.build(), solid);
}

/** Tall cone of blue light strings on a steel frame, with a star. People can see through it. */
export function lightTree(w: number, h: number): THREE.Object3D {
  const b = new Builder();
  const r = w / 2;
  const ribs = 28;
  const at = (k: number, t: number): P => [Math.cos((k / ribs) * 2 * Math.PI) * r * (1 - t * 0.95), Math.sin((k / ribs) * 2 * Math.PI) * r * (1 - t * 0.95), 0.3 + t * (h - 0.3)];
  for (let k = 0; k < ribs; k++) {
    b.quad(at(k - 0.06, 0), at(k + 0.06, 0), at(k + 0.06, 1), at(k - 0.06, 1), 0x27449c);
    for (let i = 0; i < 34; i++) b.lump(at(k, (i + (k % 2) / 2) / 34), 0.055, 0x6f9bff);
  }
  for (const t of [0, 0.25, 0.5, 0.75])
    for (let k = 0; k < ribs; k++) {
      const up = (p: P): P => [p[0], p[1], p[2] + 0.08];
      b.quad(at(k, t), at(k + 1, t), up(at(k + 1, t)), up(at(k, t)), 0x27449c);
    }
  b.lump([0, 0, h + 0.3], 0.4, 0xcfe0ff);
  const glow = new THREE.Mesh(
    new THREE.ConeGeometry(r * 0.96, h - 0.3, 28, 1, true).rotateX(Math.PI / 2).translate(0, 0, (h + 0.3) / 2),
    new THREE.MeshBasicMaterial({ color: 0x2f5cff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
  );
  glow.renderOrder = 8;
  const g = new THREE.Group();
  g.add(new THREE.Mesh(b.build(), solid), glow);
  return g;
}

/** Giant red bauble covered in small lights, with a gold cap and two loops. */
export function ball(w: number): THREE.Object3D {
  const b = new Builder();
  const r = w / 2;
  for (let i = 0; i < 700; i++) {
    const z = 1 - (2 * (i + 0.5)) / 700; // spread evenly over the ball
    const a = i * 2.39996;
    const q = Math.sqrt(1 - z * z) * r * 1.005;
    b.lump([Math.cos(a) * q, Math.sin(a) * q, r + z * r * 1.005], i % 25 ? 0.035 : 0.11, i % 25 ? 0xff6a55 : 0xffdf9a);
  }
  b.box([-0.3, -0.3, 2 * r - 0.05], [0.3, 0.3, 2 * r + 0.25], GOLD);
  const g = new THREE.Group();
  g.add(
    new THREE.Mesh(b.build(), solid),
    new THREE.Mesh(new THREE.SphereGeometry(r, 40, 24).translate(0, 0, r), new THREE.MeshBasicMaterial({ color: 0x9a1210 })),
  );
  for (const s of [-1, 1]) {
    const loop = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.06, 6, 20), new THREE.MeshBasicMaterial({ color: GOLD }));
    loop.rotation.x = Math.PI / 2;
    loop.position.set(s * 0.3, 0, 2 * r + 0.5);
    g.add(loop);
  }
  return g;
}

/** Big red present with a gold ribbon. */
export function gift(w: number, h: number): THREE.Object3D {
  const b = new Builder();
  const x = w / 2;
  b.box([-x, -x, 0], [x, x, h * 0.8], 0xa01a18);
  b.box([-x * 1.06, -x * 1.06, h * 0.62], [x * 1.06, x * 1.06, h * 0.82], 0xb4201d);
  for (const s of [x * 1.07, -x * 1.07]) {
    b.quad([-0.12, s, 0], [0.12, s, 0], [0.12, s, h * 0.82], [-0.12, s, h * 0.82], GOLD);
    b.quad([s, -0.12, 0], [s, 0.12, 0], [s, 0.12, h * 0.82], [s, -0.12, h * 0.82], GOLD, 0.8);
  }
  b.box([-0.12, -x * 1.07, h * 0.82], [0.12, x * 1.07, h * 0.83], GOLD);
  b.box([-x * 1.07, -0.12, h * 0.82], [x * 1.07, 0.12, h * 0.83], GOLD);
  for (const s of [-1, 1]) for (const k of [1, 2]) b.lump([s * 0.16 * k, 0, h * 0.88], 0.14, GOLD);
  return new THREE.Mesh(b.build(), solid);
}

/** Santa's sleigh: a red seat on two curled gold runners. */
export function sleigh(w: number, d: number, h: number): THREE.Object3D {
  const b = new Builder();
  const [x, y] = [w / 2, d / 2];
  for (const s of [-y * 0.75, y * 0.75]) {
    b.box([-x, s - 0.04, 0.05], [x * 0.75, s + 0.04, 0.12], GOLD);
    b.quad([x * 0.75, s, 0.05], [x, s, 0.35], [x * 0.94, s, 0.4], [x * 0.7, s, 0.12], GOLD);
    for (const e of [-x * 0.5, x * 0.4]) b.box([e - 0.03, s - 0.03, 0.1], [e + 0.03, s + 0.03, 0.4], GOLD);
  }
  b.box([-x * 0.8, -y, 0.38], [x * 0.7, y, 0.62], RED, 1.3);
  b.quad([-x * 0.8, -y, 0.6], [-x * 0.8, y, 0.6], [-x, y, h], [-x, -y, h], RED, 1.2);
  b.quad([x * 0.7, -y, 0.6], [x * 0.7, y, 0.6], [x * 0.9, y, h * 0.75], [x * 0.9, -y, h * 0.75], RED, 1.2);
  return new THREE.Mesh(b.build(), solid);
}
