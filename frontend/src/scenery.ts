// What stands on the Christmas market besides the huts: entrance gates, two Christmas trees, the glass
// igloos and the fences. Looks after videos of December 2026. Gates and fences can hold a Sensor Unit (see editor.ts).
import * as THREE from 'three';
import market from '../../geodata/market-2026.json';
import { ball, cabin, carousel, gift, lightTree, sauna, sleigh, stage } from './attractions';
import { fromLonLat, groundZ, turnOf } from './geo';
import { Builder, dice, garland, type P } from './stall';

const RED = 0x6a1715;
const NAVY = 0x131c3d;
const GOLD = 0xc79a45;

const solid = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });

const PANEL_M = 2.4;

/** Points along a line of lon/lat corners, at most `step` metres apart, on the ground. */
export function along(line: number[][], step: number): P[] {
  const corners = line.map(([lon, lat]) => fromLonLat(lon, lat));
  const out: P[] = [];
  corners.forEach(([x1, y1], i) => {
    if (i) {
      const [x0, y0] = corners[i - 1];
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
      for (let k = 1; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, 0]);
    }
    out.push([x1, y1, 0]);
  });
  return out.map(([x, y]) => [x, y, groundZ(x, y)]);
}

/** Event fence with a printed cover, readable from both sides. */
function printedFence(line: number[][], h: number): THREE.Object3D {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 420;
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, 420);
  sky.addColorStop(0, '#0c1430');
  sky.addColorStop(0.7, '#1c356b');
  g.fillStyle = sky;
  g.fillRect(0, 0, 512, 420);
  g.fillStyle = '#8fa0bf'; // snow drift along the bottom
  g.beginPath();
  g.moveTo(0, 350);
  g.bezierCurveTo(140, 300, 330, 400, 512, 350);
  g.lineTo(512, 420);
  g.lineTo(0, 420);
  g.fill();
  g.fillStyle = '#d9a84a';
  g.textAlign = 'center';
  g.font = 'bold 84px Georgia, serif';
  g.fillText('Joulutori', 256, 220);
  g.strokeStyle = '#6a7078';
  g.lineWidth = 10;
  g.strokeRect(0, 0, 512, 420);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;

  const pos: number[] = [];
  const uv: number[] = [];
  const points = along(line, PANEL_M);
  for (let i = 1; i < points.length; i++) {
    for (const [a, b] of [[points[i - 1], points[i]], [points[i], points[i - 1]]]) {
      const up = (p: P): P => [p[0], p[1], p[2] + h];
      for (const p of [a, b, up(b), a, up(b), up(a)]) pos.push(...p);
      uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
    }
  }
  const shape = new THREE.BufferGeometry();
  shape.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  shape.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return new THREE.Mesh(shape, new THREE.MeshBasicMaterial({ map }));
}

/** Low dark green garden fence. */
function picketFence(line: number[][], h: number): THREE.Object3D {
  const b = new Builder();
  const green = 0x1c3a2c;
  const points = along(line, 0.16);
  for (let i = 1; i < points.length; i++) {
    const [[x0, y0, z0], [x1, y1, z1]] = [points[i - 1], points[i]];
    const [xm, ym] = [x0 + (x1 - x0) * 0.55, y0 + (y1 - y0) * 0.55];
    b.quad([x0, y0, z0 + 0.08], [xm, ym, z0 + 0.08], [xm, ym, z0 + h], [x0, y0, z0 + h], green, 0.8, green, 1.1);
    for (const z of [0.25, h - 0.25]) b.quad([x0, y0, z0 + z], [x1, y1, z1 + z], [x1, y1, z1 + z + 0.08], [x0, y0, z0 + z + 0.08], green, 0.7);
  }
  return new THREE.Mesh(b.build(), solid);
}

/** Glass igloo with the five and six sided panes of a football, cut off at the ground. */
function igloo(w: number, h: number): THREE.Object3D {
  const r = w / 2;
  const onBall = (p: THREE.Vector3) => {
    const q = p.clone().setLength(r);
    return q.setZ(Math.max(0, q.z + h - r));
  };
  const faces = new THREE.IcosahedronGeometry(1, 0).attributes.position;
  const v = (i: number) => new THREE.Vector3().fromBufferAttribute(faces, i);
  const frame: THREE.Vector3[] = [];
  for (let f = 0; f < faces.count; f += 3)
    for (let k = 0; k < 3; k++) {
      const [p, q, s] = [v(f + k), v(f + ((k + 1) % 3)), v(f + ((k + 2) % 3))];
      const near = onBall(p.clone().lerp(q, 1 / 3));
      frame.push(near, onBall(p.clone().lerp(q, 2 / 3)), near, onBall(p.clone().lerp(s, 1 / 3)));
    }
  const ball = new THREE.IcosahedronGeometry(r, 3);
  const pos = ball.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.max(0, pos.getZ(i) + h - r));
  const glass = new THREE.Mesh(
    ball,
    new THREE.MeshBasicMaterial({ color: 0xffc07a, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide }),
  );
  glass.renderOrder = 8;
  const g = new THREE.Group();
  g.add(glass, new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(frame), new THREE.LineBasicMaterial({ color: 0xaab4c4 })));
  return g;
}

function signTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 160;
  const g = c.getContext('2d')!;
  g.fillStyle = '#131c3d';
  g.fillRect(0, 0, 512, 160);
  g.fillStyle = '#f0b94e';
  g.textAlign = 'center';
  g.font = 'bold 96px Georgia, serif';
  g.fillText('Joulutori', 256, 122);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Two red posts with a slatted beam and a sign, and low fences spreading out from each post. */
function gate(w: number, h: number): THREE.Object3D {
  const b = new Builder();
  const roll = dice('gate');
  const x = w / 2;
  for (const e of [-x, x]) {
    b.box([e - 0.13, -0.13, 0], [e + 0.13, 0.13, h], RED);
    const out = Math.sign(e);
    for (const s of [1, -1]) {
      const [tx, ty] = [e + out * 0.75, s * 1.3];
      b.quad([e, 0, 0.1], [tx, ty, 0.1], [tx, ty, 2.2], [e, 0, 2.2], RED, 0.6, RED, 0.9);
    }
    for (const s of [0.16, -0.16]) garland(b, roll, [e, s, 0.6], [e, s, h - 0.2]);
  }
  for (const s of [0.08, -0.08]) for (const z of [h - 0.95, h - 0.3]) b.box([-x, s - 0.03, z], [x, s + 0.03, z + 0.12], RED);
  for (let e = -x + 0.2; e < x - 0.1; e += 0.2) b.box([e - 0.05, -0.04, h - 0.9], [e + 0.05, 0.04, h - 0.25], RED, 0.85);
  const half = 1.05;
  b.box([-half, -0.17, h - 1], [half, 0.17, h - 0.28], GOLD, 0.6);
  b.box([-half + 0.06, -0.18, h - 0.94], [half - 0.06, 0.18, h - 0.34], NAVY);
  const g = new THREE.Group();
  const face = new THREE.MeshBasicMaterial({ map: signTexture() });
  for (const s of [1, -1]) {
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2 * half - 0.16, 0.58), face);
    sign.rotation.set(Math.PI / 2, s > 0 ? Math.PI : 0, 0); // upright, facing out on each side
    sign.position.set(0, s * 0.2, h - 0.64);
    g.add(sign);
  }
  g.add(new THREE.Mesh(b.build(), solid));
  return g;
}

/** The small tree by the gate has ornaments; the big spruce (`lit`) only rows of lights and a star. */
function tree(w: number, height: number, lit: boolean): THREE.Object3D {
  const b = new Builder();
  const roll = dice('tree');
  const size = Math.max(1, w / 4);
  for (let i = 0; i < (lit ? 2600 : 900); i++) {
    const t = Math.sqrt(roll()); // more of them low down, where the tree is wide
    const a = roll() * Math.PI * 2;
    const r = (w / 2) * t * (0.85 + roll() * 0.2);
    const p: P = [Math.cos(a) * r, Math.sin(a) * r, 0.3 + (1 - t) * (height - 0.3)];
    b.lump(p, (0.13 + roll() * 0.1) * size, 0x1a3020, 0.6 + roll() * 0.7);
    const q: P = [p[0] * 1.14, p[1] * 1.14, p[2]];
    if (lit) {
      if (i % 3 === 0) b.lump(q, 0.07, 0xffd79a);
    } else if (i % 5 === 0) b.lump(q, 0.09, roll() > 0.4 ? 0xa8281e : 0xc2923f);
    else if (i % 2 === 0) b.lump(q, 0.04, 0xffd79a);
  }
  b.lump([0, 0, height + 0.1], lit ? 0.45 : 0.2, 0xffe2b0);
  return new THREE.Mesh(b.build(), solid);
}

type Item = { kind: string; label?: string; width_m: number; depth_m?: number; height_m: number };

function draw({ kind, label, width_m: w, depth_m: d = w, height_m: h }: Item): THREE.Object3D {
  switch (kind) {
    case 'gate': return gate(w, h);
    case 'igloo': return igloo(w, h);
    case 'cabin': return cabin(w, d, h, label);
    case 'sauna': return sauna(w, d, h, label);
    case 'stage': return stage(w, d, h);
    case 'carousel': return carousel(w, h);
    case 'light_tree': return lightTree(w, h);
    case 'ball': return ball(w);
    case 'gift': return gift(w, h);
    case 'sleigh': return sleigh(w, d, h);
    default: return tree(w, h, kind === 'spruce');
  }
}

export function marketScenery(): THREE.Group {
  const all = new THREE.Group();
  for (const s of market.scenery) {
    const o = draw(s);
    const [x, y] = fromLonLat(s.lon, s.lat);
    o.position.set(x, y, groundZ(x, y));
    o.rotation.z = turnOf(s.heading_deg);
    all.add(o);
  }
  for (const f of market.fences) all.add(...f.lines.map((l) => (f.kind === 'picket' ? picketFence(l, f.height_m) : printedFence(l, f.height_m))));
  return all;
}
