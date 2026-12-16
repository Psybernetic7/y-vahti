// The bus stop across the tram line: glass vaults over platforms, a half one at each end and four whole ones between.
// Number, size and place of the roofs are from the city's aerial photo. The scan holds only the first platform with a
// blurred half of a bus, which gave the heights, the posts and the look. The model replaces that part too.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fromEN } from './geo';
import { landZ, STOP } from './terrain';

const LONG = 17.8;
const BAY = 6.25; // from gutter to gutter, towards the south
const GUTTERS = 5;
const GUTTER_Z = -83.3;
const RISE = 0.75; // of the glass, from gutter to crest
const POSTS = [3.4, 13.9];
const PLATFORM = { from: -1.2, to: 18.8, width: 2.9, up: 0.17 };
const BUSES = [[8.6, 0], [9.2, 1], [8.9, 2]]; // where along the roof, and at which platform

const GLASS = 0xb9cdd2;
const STEEL = 0x8d9498;
const GUTTER = 0x5b5347;
const KERB = 0xa39f98;
const PAVING = 0x858a86;

const picture = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture => {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  draw(canvas.getContext('2d')!);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
};

/** Grey-brown slabs, 2 m a repeat. */
const slabs = () => {
  const t = picture(256, 256, (g) => {
    g.fillStyle = '#6d6763';
    g.fillRect(0, 0, 256, 256);
    for (let r = 0; r < 8; r++)
      for (let c = -1; c < 4; c++) {
        const light = 0.9 + 0.2 * Math.abs(Math.sin(r * 12.9 + ((c + 4) % 4) * 78.2));
        g.fillStyle = `rgb(${[137, 128, 122].map((v) => Math.round(v * light)).join()})`;
        g.fillRect(c * 64 + (r % 2) * 32 + 1, r * 32 + 1, 62, 30);
      }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
};

const BUS = { long: 14.2, wide: 2.55, low: 0.3, high: 3.15 };
const WHEELS = [2.75, 9.4, 10.75]; // metres behind the front
const PX = 72; // a metre of bus in its picture
const [BUS_W, BUS_H] = [Math.round(BUS.long * PX), Math.round((BUS.high - BUS.low) * PX)];
const END_W = Math.round(BUS.wide * PX);

/** One picture for the whole bus: the side with doors, the other side, the roof, then front and back. */
const livery = () =>
  picture(1024, 1024, (g) => {
    const up = (z: number) => BUS_H - (z - BUS.low) * PX;
    const panel = (x: number, z0: number, w: number, z1: number, colour: string, round = 6) => {
      g.fillStyle = colour;
      g.beginPath();
      g.roundRect(x, up(z1), w, (z1 - z0) * PX, round);
      g.fill();
    };
    const glass = (x: number, z0: number, w: number, z1: number) => {
      const shine = g.createLinearGradient(0, up(z1), 0, up(z0));
      shine.addColorStop(0, '#3b4954');
      shine.addColorStop(0.45, '#1c242b');
      shine.addColorStop(1, '#11161a');
      g.fillStyle = shine;
      g.beginPath();
      g.roundRect(x, up(z1), w, (z1 - z0) * PX, 5);
      g.fill();
    };
    const base = (w: number) => {
      g.fillStyle = '#e9edef';
      g.fillRect(0, 0, w, BUS_H);
    };

    for (const doors of [true, false]) {
      g.save();
      g.translate(0, doors ? 0 : BUS_H);
      base(BUS_W);
      // Blue below, rising towards the back
      g.fillStyle = '#1d52a6';
      g.beginPath();
      g.moveTo(0, BUS_H);
      g.lineTo(0, up(0.95));
      g.bezierCurveTo(BUS_W * 0.35, up(0.75), BUS_W * 0.6, up(1.15), BUS_W, up(1.2));
      g.lineTo(BUS_W, BUS_H);
      g.fill();
      panel(0, BUS.low, BUS_W, 0.42, '#15191d', 0);
      panel(0.25 * PX, 1.28, BUS_W - 0.65 * PX, 2.72, '#14191d', 22);
      for (let m = 0.4; m < BUS.long - 1; m += 1.55) glass(m * PX, 1.36, 1.46 * PX, 2.64);
      if (doors)
        for (const [m, w] of [[0.75, 1.15], [5.2, 1.3], [7.35, 1.3]]) {
          panel(m * PX, 0.4, w * PX, 2.68, '#262c31');
          for (const half of [0, 1]) glass((m + 0.06 + (half * w) / 2) * PX, 0.55, (w / 2 - 0.1) * PX, 2.6);
        }
      g.fillStyle = '#0d0f11';
      for (const m of WHEELS) {
        g.beginPath();
        g.arc(m * PX, up(0.5), 0.6 * PX, 0, 7);
        g.fill();
      }
      g.restore();
    }

    g.save();
    g.translate(0, BUS_H * 2);
    g.fillStyle = '#dfe4e6';
    g.fillRect(0, 0, BUS_W, END_W);
    g.fillStyle = '#c3c9cc';
    for (const [m, w] of [[1, 1], [8.8, 0.8], [12, 1.6]]) g.fillRect(m * PX, END_W * 0.28, w * PX, END_W * 0.44);
    g.restore();

    for (const front of [true, false]) {
      g.save();
      g.translate(front ? 0 : END_W, BUS_H * 2 + END_W);
      base(END_W);
      panel(0, BUS.low, END_W, front ? 0.95 : 1.2, '#1d52a6', 0);
      panel(0, BUS.low, END_W, 0.42, '#15191d', 0);
      if (front) {
        panel(0.1 * PX, 1.08, END_W - 0.2 * PX, 2.98, '#12171b', 16);
        glass(0.18 * PX, 1.16, END_W - 0.36 * PX, 2.55);
        panel(0.45 * PX, 2.64, END_W - 0.9 * PX, 2.88, '#2a1c08', 3);
        g.fillStyle = '#e8a033';
        for (let i = 0; i < 9; i++) g.fillRect((0.55 + i * 0.16) * PX, up(2.82), 0.1 * PX, 0.12 * PX);
      } else {
        glass(0.35 * PX, 1.75, END_W - 0.7 * PX, 2.6);
        panel(0.5 * PX, 0.6, END_W - PX, 1.05, '#173f80', 4);
      }
      for (const m of [0.16, BUS.wide - 0.5]) panel(m * PX, 0.66, 0.34 * PX, 0.86, front ? '#f6f3e2' : '#b3221d', 5);
      g.restore();
    }
  });

/** Each has its light and shade in the corners' colours, and the night tints the materials. */
const look = (more: THREE.MeshBasicMaterialParameters = {}) => new THREE.MeshBasicMaterial({ vertexColors: true, ...more });
const solidLook = look();
const glassLook = look({ transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false });
const slabLook = look({ map: slabs() });
const busLook = look({ map: livery() });
export const stationMaterials = [solidLook, glassLook, slabLook, busLook];

function paint(g: THREE.BufferGeometry, colour: number, shaded = true): THREE.BufferGeometry {
  const c = new THREE.Color(colour);
  const { position, normal } = g.attributes;
  const out = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const light = shaded ? 0.76 + 0.2 * normal.getZ(i) + 0.06 * normal.getX(i) : 1;
    out.set([c.r * light, c.g * light, c.b * light], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(out, 3));
  return g;
}

const box = (colour: number, x: number, y: number, z: number, w: number, d: number, h: number) =>
  paint(new THREE.BoxGeometry(w, d, h).translate(x, y, z), colour);

/** A round bar between two points. */
function bar(a: THREE.Vector3, b: THREE.Vector3, r: number, colour = STEEL): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, a.distanceTo(b), 8);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return paint(g, colour);
}

/** Height of the glass at a distance from the nearest gutter. */
const glassZ = (off: number) => GUTTER_Z + RISE * (1 - (1 - Math.min(1, off / (BAY / 2))) ** 2);

/** x runs along the gutters and y across them to the north. */
export function busStation(): { roofs: THREE.Group; paving: THREE.Mesh } {
  const { x: x0, y: y0, turn } = STOP;
  const street = (x: number, y: number) => landZ(x0 + x * Math.cos(turn) - y * Math.sin(turn), y0 + x * Math.sin(turn) + y * Math.cos(turn));
  const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const solid: THREE.BufferGeometry[] = [];
  const tops: THREE.BufferGeometry[] = [];
  const buses: THREE.BufferGeometry[] = [];

  const south = -BAY * (GUTTERS - 0.5);
  const north = BAY / 2;
  const across = GUTTERS * 12;
  const glass = new THREE.PlaneGeometry(LONG, north - south, 1, across).translate(LONG / 2, (north + south) / 2, 0);
  const pos = glass.attributes.position;
  const off = (y: number) => Math.abs(y - Math.round(y / BAY) * BAY);
  for (let i = 0; i < pos.count; i++) pos.setZ(i, glassZ(off(pos.getY(i))));

  // Ribs along the curve every 2 m, and a thin bar along each crest
  const step = (north - south) / across;
  for (let x = 0; x <= LONG + 0.01; x += LONG / 9)
    for (let i = 0; i < across; i++) {
      const [a, b] = [south + i * step, south + (i + 1) * step];
      const rise = glassZ(off(b)) - glassZ(off(a));
      const rib = new THREE.BoxGeometry(0.06, Math.hypot(step, rise) + 0.02, 0.1).rotateX(Math.atan2(rise, step));
      solid.push(paint(rib.translate(x, (a + b) / 2, (glassZ(off(a)) + glassZ(off(b))) / 2), STEEL));
    }
  for (let k = 0; k <= GUTTERS; k++) solid.push(box(STEEL, LONG / 2, north - k * BAY, GUTTER_Z + RISE, LONG, 0.08, 0.1));

  for (let k = 0; k < GUTTERS; k++) {
    const y = -k * BAY;
    solid.push(box(GUTTER, LONG / 2, y, GUTTER_Z - 0.08, LONG + 0.4, 0.35, 0.2));
    // A light truss over each gutter
    const ridge = GUTTER_Z + 1.15;
    solid.push(bar(at(1, y, ridge), at(LONG - 1, y, ridge), 0.04));
    for (let i = 0; i < 8; i++) {
      const [a, b] = [(i * LONG) / 8, ((i + 1) * LONG) / 8];
      solid.push(bar(at(a, y, GUTTER_Z), at((a + b) / 2, y, ridge), 0.03), bar(at((a + b) / 2, y, ridge), at(b, y, GUTTER_Z), 0.03));
    }

    // The platform keeps level across and follows the street along
    const { from, to, width, up } = PLATFORM;
    const level = (x: number) => Math.max(street(x, y - width / 2), street(x, y), street(x, y + width / 2)) + up;
    const slab = (g: THREE.BufferGeometry, lift: number) => {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + level(p.getX(i)) + lift);
      return g;
    };
    solid.push(slab(paint(new THREE.BoxGeometry(to - from, width, 0.6, 10, 1, 1).translate((from + to) / 2, y, -0.3), KERB), 0));
    const top = new THREE.PlaneGeometry(to - from - 0.6, width - 0.6, 10, 1).translate((from + to) / 2, y, 0);
    const uv = top.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, top.attributes.position.getX(i) / 2, top.attributes.position.getY(i) / 2);
    tops.push(slab(paint(top, 0xffffff, false), 0.012));

    // Posts stand in pairs that lean apart, on a round foot
    for (const x of POSTS) {
      const foot = level(x);
      solid.push(paint(new THREE.CylinderGeometry(0.42, 0.46, 0.12, 20).rotateX(Math.PI / 2).translate(x, y, foot + 0.06), STEEL));
      for (const lean of [-1, 1]) solid.push(bar(at(x + lean * 0.17, y, foot), at(x + lean * 0.55, y, GUTTER_Z), 0.09));
    }
  }
  for (const [x, k] of BUSES) {
    const y = -k * BAY - PLATFORM.width / 2 - 0.25 - BUS.wide / 2;
    const [front, back] = [street(x - 5, y), street(x + 5, y)];
    const slope = new THREE.Matrix4().makeRotationY(-Math.atan2(back - front, 10)).setPosition(x, y, (front + back) / 2);
    const { body, rest } = bus();
    buses.push(...body.map((g) => g.applyMatrix4(slope)));
    solid.push(...rest.map((g) => g.applyMatrix4(slope)));
  }

  // Other photos than the city's show the roofs lying on the street, so plain paving goes over them
  const paving = new THREE.PlaneGeometry(LONG + 1.2, north - south + 0.8, 8, 12).translate(LONG / 2, (north + south) / 2, 0);
  const p = paving.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, street(p.getX(i), p.getY(i)) + 0.04);

  const roofs = new THREE.Group();
  roofs.add(
    new THREE.Mesh(mergeGeometries(solid), solidLook),
    new THREE.Mesh(mergeGeometries(tops), slabLook),
    new THREE.Mesh(mergeGeometries(buses), busLook),
    new THREE.Mesh(paint(glass, GLASS, false), glassLook),
  );
  const ground = new THREE.Mesh(paint(paving, PAVING, false), solidLook);
  for (const o of [roofs, ground]) {
    o.position.set(x0, y0, 0);
    o.rotation.z = turn;
  }
  return { roofs, paving: ground };
}

/** A city bus on the spot, facing west: the body with its picture, and wheels, mirrors and the box on the roof. */
function bus(): { body: THREE.BufferGeometry[]; rest: THREE.BufferGeometry[] } {
  const { long, wide, low, high } = BUS;
  const body = new RoundedBoxGeometry(long, wide, high - low, 4, 0.2);
  const { position, uv } = body.attributes;
  const face = position.count / 6; // in the order back, front, north, south, top, bottom
  for (let i = 0; i < position.count; i++) {
    const [along, side, up] = [(position.getX(i) / long + 0.5) * BUS_W, (position.getY(i) / wide + 0.5) * END_W, (0.5 - position.getZ(i) / (high - low)) * BUS_H];
    const [u, v] = [
      [END_W + side, BUS_H * 2 + END_W + up],
      [side, BUS_H * 2 + END_W + up],
      [along, up],
      [along, BUS_H + up],
      [along, BUS_H * 2 + side],
      [along, BUS_H - 2],
    ][Math.floor(i / face)];
    uv.setXY(i, Math.min(1023, Math.max(1, u)) / 1024, 1 - Math.min(1023, Math.max(1, v)) / 1024);
  }
  body.translate(0, 0, (low + high) / 2);
  const rest = [box(0xd3d8da, -0.6, 0, high + 0.1, 4.4, 1.7, 0.26)];
  for (const m of WHEELS)
    for (const side of [-1, 1]) {
      const [x, y] = [m - long / 2, side * (wide / 2 - 0.14)];
      rest.push(paint(new THREE.CylinderGeometry(0.48, 0.48, 0.3, 24).translate(x, y, 0.48), 0x1b1d1f));
      rest.push(paint(new THREE.CylinderGeometry(0.27, 0.27, 0.32, 16).translate(x, y, 0.48), 0x8f9497));
    }
  for (const side of [-1, 1]) rest.push(box(0x15191c, -long / 2 - 0.12, side * (wide / 2 + 0.14), 2.35, 0.12, 0.22, 0.5));
  return { body: [paint(body, 0xffffff)], rest };
}

/** What the scan has of the bus stop: boxes with their middle, half their size and their turn. */
export const SCANNED_STOP = [
  { along: [-1.6, 19.2], south: [-4.7, 6], z: [GUTTER_Z - 1.7, GUTTER_Z + 3] },
  { along: STOP.along, south: [STOP.south[0] + 0.4, 6], z: [-91, GUTTER_Z] },
].map(({ along, south, z }) => {
  const [a, s] = [(along[0] + along[1]) / 2, (south[0] + south[1]) / 2];
  const [cos, sin] = [Math.cos(STOP.turn), Math.sin(STOP.turn)];
  return {
    centre: [STOP.x + a * cos + s * sin, STOP.y + a * sin - s * cos, (z[0] + z[1]) / 2] as const,
    half: [(along[1] - along[0]) / 2, (south[1] - south[0]) / 2, (z[1] - z[0]) / 2] as const,
    turn: STOP.turn,
  };
});

// The roofs and their shadows in the city's photo, and a clean piece of paving beside them. Metres east and south of a
// corner in EPSG:3067.
const CORNER = [327603.18, 6822510.77];
const ROOFS = [[12.6, 11.6], [21.5, 11], [38.8, 13], [41.4, 45.8], [41.2, 47.6], [16.4, 48.4], [16, 43]];
const CLEAN = { x: 3.2, y: 15.2, w: 9.2, h: 24.5 };

/** Paves over the roofs in the city's photo, which would lie flat on the street. `at` gives the pixel of a scan-local spot. */
export function clearRoofs(photo: CanvasRenderingContext2D, at: (x: number, y: number) => [number, number]): void {
  const pixel = (x: number, y: number) => at(...fromEN(CORNER[0] + x, CORNER[1] - y));
  const [o, e, s] = [pixel(0, 0), pixel(60, 0), pixel(0, 60)];
  const toPhoto = new DOMMatrix([(e[0] - o[0]) / 60, (e[1] - o[1]) / 60, (s[0] - o[0]) / 60, (s[1] - o[1]) / 60, o[0], o[1]]);
  const scale = 10; // pixels a metre
  const sheet = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 60 * scale;
    return c.getContext('2d')!;
  };
  const copy = sheet();
  copy.setTransform(new DOMMatrix().scale(scale).multiply(toPhoto.inverse()));
  copy.drawImage(photo.canvas, 0, 0);

  const patch = sheet();
  patch.filter = `blur(${scale * 0.35}px)`;
  patch.beginPath();
  for (const [x, y] of ROOFS) patch.lineTo(x * scale, y * scale);
  patch.fill();
  patch.filter = 'none';
  patch.globalCompositeOperation = 'source-in';
  const paved = sheet();
  // Every other copy is mirrored, so the pieces meet without a seam
  for (let i = 0; i < 4; i++)
    for (let k = 0; k < 2; k++) {
      paved.setTransform(i % 2 ? 1 : -1, 0, 0, k % 2 ? -1 : 1, (12.4 + (i + (i % 2 ? 0 : 1)) * CLEAN.w) * scale, (10.5 + k * 2 * CLEAN.h) * scale);
      paved.drawImage(copy.canvas, CLEAN.x * scale, CLEAN.y * scale, CLEAN.w * scale, CLEAN.h * scale, 0, 0, CLEAN.w * scale, CLEAN.h * scale);
    }
  patch.drawImage(paved.canvas, 0, 0);
  photo.save();
  photo.setTransform(toPhoto.scale(1 / scale));
  photo.drawImage(patch.canvas, 0, 0);
  photo.restore();
}
