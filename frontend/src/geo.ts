// Coordinates. Everything in the scene uses the scan's local metres (x, y, z up), see docs/adr/0002.
import proj4 from 'proj4';
import fit from '../../geodata/realitytwin-to-epsg3067.json';

const toTm35 = proj4('EPSG:4326', '+proj=utm +zone=35 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');

export type XY = [number, number];

/** EPSG:3067 easting/northing to scan-local x, y (inverse of the formula in the geodata file). */
export function fromEN(e: number, n: number): XY {
  const de = e - fit.e0;
  const dn = n - fit.n0;
  const s = fit.a * fit.a + fit.b * fit.b;
  return [(fit.a * de - fit.b * dn) / s, (fit.b * de + fit.a * dn) / s];
}

export function fromLonLat(lon: number, lat: number): XY {
  const [e, n] = toTm35.forward([lon, lat]);
  return fromEN(e, n);
}

export function toLonLat([x, y]: XY): [number, number] {
  return toTm35.inverse([fit.a * x + fit.b * y + fit.e0, -fit.b * x + fit.a * y + fit.n0]) as [number, number];
}

/** Degrees between the scan's y axis and true north, which the backend's headings count from. */
const NORTH = (() => {
  const a = toLonLat([40, 80]);
  const b = toLonLat([40, 180]);
  return (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
})();

/** Compass heading from one scan-local spot to another: 0 is north, 90 is east. */
export function headingOf(from: XY, to: XY): number {
  const h = (Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI + NORTH;
  return Math.round(((h + 360) % 360) * 10) / 10 % 360;
}

/** Rotation about z that turns an object facing +y to a compass heading. */
export const turnOf = (heading: number): number => (-(heading - NORTH) * Math.PI) / 180;

type GroundGrid = { x0: number; y0: number; nx: number; ny: number; step: number; median: number; z: number[]; seen?: string };
let grid: GroundGrid | null = null;

export async function loadGround(): Promise<void> {
  const res = await fetch('/twin/ground.json');
  if (!res.ok) throw new Error('ground.json is missing: run node tools/ground.mjs');
  grid = await res.json();
}

/** The scan's own ground on a 1 m grid. `seen` has a 0 where the scan has nothing and the height is filled in. */
export const scanGround = (): GroundGrid | null => grid;

/** Ground height at a spot; the square's median height outside the scan. */
export function groundZ(x: number, y: number): number {
  if (!grid) return -87;
  const cx = Math.floor((x - grid.x0) / grid.step);
  const cy = Math.floor((y - grid.y0) / grid.step);
  if (cx < 0 || cy < 0 || cx >= grid.nx || cy >= grid.ny) return grid.median;
  return grid.z[cy * grid.nx + cx];
}
