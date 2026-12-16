// An aerial photo as the ground, from the City of Tampere, Mapbox or Google. The dev server
// fetches it: it keeps a copy of the city's (tools/city.ts) and adds the keys of the other two (vite.config.ts).
import * as THREE from 'three';
import { clearRoofs } from './busstation';
import { toLonLat } from './geo';

export type PhotoSource = 'city' | 'mapbox' | 'google';

const TILE = 256;
const AT_ONCE = 6; // the service turns away bursts of requests

/** Web Mercator tile position, with fractions, of a scan-local spot. */
function tileAt(x: number, y: number, zoom: number): [number, number] {
  const [lon, lat] = toLonLat([x, y]);
  const n = 2 ** zoom;
  return [((lon + 180) / 360) * n, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n];
}

export type Area = { x0: number; x1: number; y0: number; y1: number };

/** A picture and where it lies: its top left corner and size in Web Mercator tiles of one zoom level. */
type Picture = { canvas: HTMLCanvasElement; zoom: number; col: number; row: number; cols: number; rows: number };

/** The photo of one area, laid on the ground that `height` describes. */
export async function aerialPhoto(
  source: PhotoSource,
  area: Area,
  zoom: number,
  cells: number,
  height: (x: number, y: number) => number,
  material: THREE.MeshBasicMaterial,
): Promise<THREE.Mesh> {
  const p = source === 'city' ? await city(area) : source === 'mapbox' ? await mapbox(area) : await google(area, zoom);

  const geometry = new THREE.PlaneGeometry(area.x1 - area.x0, area.y1 - area.y0, cells, cells);
  geometry.translate((area.x0 + area.x1) / 2, (area.y0 + area.y1) / 2, 0);
  const pos = geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const [x, y] = [pos.getX(i), pos.getY(i)];
    const [col, row] = tileAt(x, y, p.zoom);
    geometry.attributes.uv.setXY(i, (col - p.col) / p.cols, 1 - (row - p.row) / p.rows);
    pos.setZ(i, height(x, y));
  }
  geometry.computeBoundingSphere();

  const texture = new THREE.CanvasTexture(p.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  material.map = texture;
  return new THREE.Mesh(geometry, material);
}

/** Tile columns and rows that an area touches: left, right, top, bottom. */
function extent(area: Area, zoom: number): [number, number, number, number] {
  const corners = [area.x0, area.x1].flatMap((x) => [area.y0, area.y1].map((y) => tileAt(x, y, zoom)));
  const cols = corners.map((c) => c[0]);
  const rows = corners.map((c) => c[1]);
  return [Math.min(...cols), Math.max(...cols), Math.min(...rows), Math.max(...rows)];
}

/** Many small tiles. Zoom 19 is about 0.14 m a pixel, 16 about 1.1 m. */
async function google(area: Area, zoom: number): Promise<Picture> {
  const [left, right, top, bottom] = extent(area, zoom).map(Math.floor);
  const [cols, rows] = [right - left + 1, bottom - top + 1];
  const canvas = document.createElement('canvas');
  canvas.width = cols * TILE;
  canvas.height = rows * TILE;
  const g = canvas.getContext('2d')!;
  const queue = Array.from({ length: cols * rows }, (_, i) => i);
  const work = async () => {
    for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      g.drawImage(await load(`google/${zoom}/${top + row}/${left + col}.jpg`), col * TILE, row * TILE);
    }
  };
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  } catch (e) {
    queue.length = 0; // ask for no more tiles once one has failed
    throw e;
  }
  return { canvas, zoom, col: left, row: top, cols, rows };
}

const CITY_PIXELS = 6144; // at most, along the longer side

/** Exactly the area, in 3 x 3 pieces. The city's photo has 0.125 m pixels. */
async function city(area: Area): Promise<Picture> {
  const [l, r, t, b] = extent(area, 0);
  const wide = area.x1 - area.x0 > area.y1 - area.y0 ? area.x1 - area.x0 : area.y1 - area.y0;
  const scale = Math.min(CITY_PIXELS, wide / 0.125) / Math.max(r - l, b - t) / 3;
  const [w, h] = [Math.round((r - l) * scale), Math.round((b - t) * scale)];
  const canvas = document.createElement('canvas');
  canvas.width = w * 3;
  canvas.height = h * 3;
  const g = canvas.getContext('2d')!;
  const metres = (part: number) => (part - 0.5) * 2 * Math.PI * 6378137;
  const piece = async (i: number, k: number) => {
    const [x0, x1] = [i, i + 1].map((n) => metres(l + ((r - l) * n) / 3));
    const [y1, y0] = [k, k + 1].map((n) => -metres(t + ((b - t) * n) / 3));
    const res = await fetch(`/aerial/city?bbox=${x0},${y0},${x1},${y1}&width=${w}&height=${h}`);
    if (!res.ok) throw new Error(await res.text());
    g.drawImage(await createImageBitmap(await res.blob()), i * w, k * h);
  };
  await Promise.all([0, 1, 2].flatMap((i) => [0, 1, 2].map((k) => piece(i, k))));
  clearRoofs(g, (x, y) => {
    const [col, row] = tileAt(x, y, 0);
    return [((col - l) / (r - l)) * canvas.width, ((row - t) / (b - t)) * canvas.height];
  });
  return { canvas, zoom: 0, col: l, row: t, cols: r - l, rows: b - t };
}

/** One picture that just covers the area: 2560 pixels, which Mapbox counts as 1280, or 2.5 of its 512-pixel tiles. */
async function mapbox(area: Area): Promise<Picture> {
  const span = 2.5;
  const [l, r, t, b] = extent(area, 0);
  const zoom = Math.floor(Math.log2(span / Math.max(r - l, b - t)) * 100) / 100;
  const n = 2 ** zoom;
  const lon = ((l + r) / 2) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (t + b)))) * 180) / Math.PI;
  const picture = await load(`mapbox/${lon.toFixed(6)},${lat.toFixed(6)},${zoom}`);
  const canvas = document.createElement('canvas');
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext('2d')!.drawImage(picture, 0, 0);
  return { canvas, zoom, col: ((l + r) / 2) * n - span / 2, row: ((t + b) / 2) * n - span / 2, cols: span, rows: span };
}

async function load(path: string): Promise<ImageBitmap> {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`/aerial/${path}`);
    if (r.ok) return createImageBitmap(await r.blob());
    if (path.startsWith('google')) throw new Error(await r.text()); // no retries: each one is a paid call
    if (r.status === 401 || r.status === 403) throw new Error('The aerial photo needs a working key in frontend/.env.local');
    if (attempt === 3) throw new Error(`The aerial photo did not load (${r.status})`);
    await new Promise((ok) => setTimeout(ok, 500 * attempt));
  }
}
