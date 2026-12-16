// Bridges over the river, the railway and the streets: a flat deck with the ground's picture on it.
import * as THREE from 'three';
import terrain from '../../geodata/terrain.json';
import { landZ, modelZ } from './terrain';

const THICK_M = 1.2;
const SHADE_M = 2.5;
const GRAVEL = new THREE.Color(0x9a9488); // for bridges that the aerial photo does not show yet
const CONCRETE = new THREE.Color(0x6f6c66);
const WATER = new THREE.Color(0x0c131d);

/** Sides and shade, without a picture. Their colours are in the corners, so that the night can tint the material. */
export const bridgeMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });

/**
 * The temporary bridge by the dam comes from the scan, with its railings and lamps (tools/bridge.mjs). This deck only
 * fills it from below and stands in when the scan is off, so it lies a little lower.
 */
const BY_DAM = [[163.3, 211.5], [228.6, 234.4], [227.1, 238.7], [161.8, 215.8]].map(([x, y]) => [x, y, x < 200 ? -95.2 : -95.9]);

type Bridge = (typeof terrain.bridges)[number];
const isBig = ({ corners }: Bridge) => corners.some(([x]) => x < 180) && corners.some(([x]) => x > 240) && corners.every(([, y]) => y > -10 && y < 45);
const isByDam = ({ plain, corners }: Bridge) => plain && corners.every(([x, y]) => x > 150 && x < 240 && y > 205 && y < 245);

/** The stone railings of the big bridge, on the lines and with the height that the raw scan shows: start, end, y and its rise per metre. */
const RAILINGS = [
  { from: 176, to: 243, y: (x: number) => -3.3 + 0.1605 * (x - 178), out: -1 },
  { from: 175.9, to: 243, y: (x: number) => 26.9 + 0.147 * (x - 178), out: 1 },
];
const STONE = new THREE.Color(0x9d9790);
const COPING = new THREE.Color(0xc9c4bc);

/** The corners of the big bridge, moved out to its railings. */
const bigBridge = (corners: number[][]) =>
  corners.map(([x, y, z]) => {
    const side = RAILINGS.find((r) => Math.abs(r.y(x) - y) < 2.2);
    return side ? [x, side.y(x) + side.out * 0.4, z] : [x, y, z];
  });

/** The decks for one ground, which is a square grid of cells. They take their picture from it and belong to it. */
export function addBridges(ground: THREE.Mesh, cells: number): void {
  const { position, uv } = ground.geometry.attributes;
  const [x0, y0] = [position.getX(0), position.getY(0)];
  const cell = (position.getX(cells) - x0) / cells;
  /** Where a spot lies in the picture. */
  const inPicture = (x: number, y: number): [number, number] => {
    const c = Math.min(cells - 1, Math.max(0, Math.floor((x - x0) / cell)));
    const r = Math.min(cells - 1, Math.max(0, Math.floor((y0 - y) / cell)));
    const i = r * (cells + 1) + c;
    const [right, down] = [(x - position.getX(i)) / cell, (position.getY(i) - y) / cell];
    const at = (get: (k: number) => number) => get(i) + (get(i + 1) - get(i)) * right + (get(i + cells + 1) - get(i)) * down;
    return [at((k) => uv.getX(k)), at((k) => uv.getY(k))];
  };

  const top: number[] = [];
  const picture: number[] = [];
  const rest: number[] = [];
  const colours: number[] = [];
  const add = (colour: THREE.Color, ...corners: number[][]) => {
    for (const c of corners) {
      rest.push(...c);
      colours.push(colour.r, colour.g, colour.b);
    }
  };
  /** An upright block along a line from a to b. */
  const block = (colour: THREE.Color, a: number[], b: number[], half: number, z0: number, z1: number) => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [nx, ny] = [(-(b[1] - a[1]) / d) * half, ((b[0] - a[0]) / d) * half];
    const foot = [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]];
    const [p, q, r, s] = foot.map(([x, y]) => [x, y, z1]);
    add(colour, p, q, r, p, r, s);
    foot.forEach(([x, y], i) => {
      const [u, v] = foot[(i + 1) % 4];
      add(colour.clone().multiplyScalar(i % 2 ? 0.7 : 0.82), [x, y, z0], [u, v, z0], [u, v, z1], [x, y, z0], [u, v, z1], [x, y, z1]);
    });
  };
  const flat = (corners: number[][]) => corners.map(([x, y]) => new THREE.Vector2(x, y));
  const parts = terrain.bridges.map((b) => {
    // The ground under the middle of the bridge, which is the water
    const low = Math.min(...THREE.ShapeUtils.triangulateShape(flat(b.corners), []).map((t) => modelZ(...(([0, 1].map((k) => t.reduce((s, i) => s + b.corners[i][k] / 3, 0))) as [number, number])))) + 0.2;
    return { plain: b.plain, corners: isBig(b) ? bigBridge(b.corners) : isByDam(b) ? BY_DAM : b.corners, low };
  });
  for (const { plain, corners: outline, low } of parts) {
    const ring = THREE.ShapeUtils.isClockWise(flat(outline)) ? outline.toReversed() : outline; // so that the deck faces up
    const triangles = THREE.ShapeUtils.triangulateShape(flat(ring), []);
    // The photo shows the bridge on the water too. A dark sheet just above the water hides that, a little wider than the deck.
    const wide = ring.map(([x, y], i) => {
      const [p, q] = [ring.at(i - 1)!, ring[(i + 1) % ring.length]];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [x + ((q[1] - p[1]) / d) * SHADE_M, y - ((q[0] - p[0]) / d) * SHADE_M];
    });
    for (const t of triangles) {
      if (plain) add(GRAVEL, ...t.map((k) => ring[k]));
      else
        for (const k of t) {
          top.push(...ring[k]);
          picture.push(...inPicture(ring[k][0], ring[k][1]));
        }
      add(WATER, ...t.map((k) => [...wide[k], low]));
      add(CONCRETE, ...t.map((k) => [ring[k][0], ring[k][1], ring[k][2] - THICK_M]));
    }
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      if ([a, b].every(([x, y, z]) => z - landZ(x, y) < 1)) return; // lies on the bank
      const [c, d] = [a, b].map(([x, y, z]) => [x, y, z - THICK_M]);
      add(CONCRETE, a, b, d, a, d, c);
    });
  }
  const big = terrain.bridges.find(isBig);
  if (big) {
    const street = big.corners[0][2];
    for (const { from, to, y } of RAILINGS) {
      const at = (x: number) => [x, y(x)];
      block(STONE, at(from), at(to), 0.19, street - 0.4, street + 1.02);
      block(COPING, at(from - 0.05), at(to + 0.05), 0.27, street + 1.02, street + 1.17);
      for (const x of [from, to]) block(COPING, at(x - 0.33), at(x + 0.33), 0.33, street - 0.4, street + 1.28);
    }
  }
  const decks = new THREE.BufferGeometry();
  decks.setAttribute('position', new THREE.Float32BufferAttribute(top, 3));
  decks.setAttribute('uv', new THREE.Float32BufferAttribute(picture, 2));
  const sides = new THREE.BufferGeometry();
  sides.setAttribute('position', new THREE.Float32BufferAttribute(rest, 3));
  sides.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  ground.add(new THREE.Mesh(decks, ground.material), new THREE.Mesh(sides, bridgeMaterial));
}
