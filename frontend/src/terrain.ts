// Ground height everywhere: the Land Survey's elevation model, nudged to the scan where the two differ a little.
import terrain from '../../geodata/terrain.json';
import { scanGround } from './geo';

/** The part of the scan that tools/ cropped, in scan-local metres. */
export const SCAN = { x0: -85, x1: 160, y0: -49, y1: 217 };
/** The river bank beside the bridge by the dam, where the scan goes on past that box (tools/bridge.mjs). */
const BANK = { x0: 160, x1: 172, y0: 186, y1: 217 };
/** The bus stop across the tram line: a start, a direction, and how far it reaches along and to the right of that. */
export const STOP = { x: 78.39, y: -27.86, turn: Math.atan2(2.41, 17.6), along: [-1.6, 19.2], south: [-1.9, 29] };

const heights = new Uint16Array(Uint8Array.from(atob(terrain.z), (c) => c.charCodeAt(0)).buffer);

export function modelZ(x: number, y: number): number {
  const { n, step, x0, y0, low } = terrain;
  return low + between(heights, n, (x - x0) / step, (y - y0) / step) / 100;
}

/** The value between the four nearest points of a square grid. */
function between(grid: ArrayLike<number>, n: number, col: number, row: number): number {
  const c = Math.min(Math.max(col, 0), n - 1.001);
  const r = Math.min(Math.max(row, 0), n - 1.001);
  const [i, k] = [Math.floor(c), Math.floor(r)];
  const at = (a: number, b: number) => grid[b * n + a];
  const south = at(i, k) * (1 - c + i) + at(i + 1, k) * (c - i);
  const north = at(i, k + 1) * (1 - c + i) + at(i + 1, k + 1) * (c - i);
  return south * (1 - r + k) + north * (r - k);
}

const NUDGE = { x0: -125, y0: -90, step: 5, n: 70 };
const REACH_M = 12;
let nudges: Float32Array | null = null;

/** How much higher the scan's street is than the model, averaged around each point. Roofs, trees and gaps don't count. */
function nudge(): Float32Array {
  const out = new Float32Array(NUDGE.n ** 2);
  const scan = scanGround();
  if (!scan) return out;
  const gaps = scan.z.map((z, i) => {
    const gap = z - modelZ(scan.x0 + (i % scan.nx) + 0.5, scan.y0 + Math.floor(i / scan.nx) + 0.5);
    return scan.seen?.[i] === '0' || Math.abs(gap) > 0.4 ? NaN : gap;
  });
  for (let k = 0; k < NUDGE.n; k++)
    for (let i = 0; i < NUDGE.n; i++) {
      const [cx, cy] = [NUDGE.x0 + i * NUDGE.step - scan.x0, NUDGE.y0 + k * NUDGE.step - scan.y0];
      let [sum, weight] = [0, 20]; // far from the scan the model counts alone
      for (let y = Math.max(0, cy - REACH_M); y < Math.min(scan.ny, cy + REACH_M); y++)
        for (let x = Math.max(0, cx - REACH_M); x < Math.min(scan.nx, cx + REACH_M); x++) {
          const gap = gaps[y * scan.nx + x];
          if (Number.isNaN(gap)) continue;
          const w = Math.max(0, 1 - Math.hypot(x - cx, y - cy) / REACH_M);
          sum += w * gap;
          weight += w;
        }
      out[k * NUDGE.n + i] = sum / weight;
    }
  return out;
}

/** Street level. */
export function landZ(x: number, y: number): number {
  nudges ??= nudge();
  const [c, r] = [(x - NUDGE.x0) / NUDGE.step, (y - NUDGE.y0) / NUDGE.step];
  const off = c < 0 || r < 0 || c > NUDGE.n - 1 || r > NUDGE.n - 1;
  return modelZ(x, y) + (off ? 0 : between(nudges, NUDGE.n, c, r));
}

/** Metres from the edge of the scan's box, for a spot inside it. */
export const insideBy = (x: number, y: number): number => Math.min(x - SCAN.x0, SCAN.x1 - x, y - SCAN.y0, SCAN.y1 - y);

const SINK_M = 1.5;
const RAMP_M = 6;
let edges: Float32Array | null = null;

/** Metres to the nearest spot without scan, for every cell. Only gaps that reach the edge of the box count, and the bus stop. */
function toEdge({ x0, y0, nx, ny, seen }: NonNullable<ReturnType<typeof scanGround>>): Float32Array {
  const out = new Float32Array(nx * ny).fill(Infinity);
  let front: number[] = [];
  const open = (i: number) => seen?.[i] === '0' || atStop(x0 + (i % nx) + 0.5, y0 + Math.floor(i / nx) + 0.5);
  const around = (i: number) => [i % nx ? i - 1 : -1, (i + 1) % nx ? i + 1 : -1, i - nx, i + nx].filter((k) => k >= 0 && k < out.length);
  for (let i = 0; i < out.length; i++) {
    const [c, r] = [i % nx, Math.floor(i / nx)];
    const y = y0 + r;
    const goesOn = c === nx - 1 && y >= BANK.y0 && y <= BANK.y1;
    if (((c === 0 || r === 0 || c === nx - 1 || r === ny - 1) && !goesOn) || atStop(x0 + c + 0.5, y + 0.5)) {
      out[i] = 0;
      front.push(i);
    }
  }
  for (const i of front) for (const k of around(i)) if (out[k] > 0 && open(k)) front.push(k) && (out[k] = 0);
  for (let d = 1; d <= RAMP_M; d++) {
    const next: number[] = [];
    for (const i of front) for (const k of around(i)) if (out[k] === Infinity) next.push(k) && (out[k] = d);
    front = next;
  }
  return out;
}

function atStop(x: number, y: number): boolean {
  const [dx, dy] = [x - STOP.x, y - STOP.y];
  const along = dx * Math.cos(STOP.turn) + dy * Math.sin(STOP.turn);
  const south = dx * Math.sin(STOP.turn) - dy * Math.cos(STOP.turn);
  return along > STOP.along[0] && along < STOP.along[1] && south > STOP.south[0] && south < STOP.south[1];
}

/**
 * How far the ground has to sink to stay hidden under the scan. Where the scan ends, it is level with the street, or
 * there would be a dip.
 */
export function underScan(x: number, y: number): number {
  if (x >= BANK.x0 && x < BANK.x1 && y > BANK.y0 && y < BANK.y1) return 0.3;
  const scan = scanGround();
  if (!scan || insideBy(x, y) < 0) return 0;
  edges ??= toEdge(scan);
  const [c, r] = [Math.min(scan.nx - 1, Math.floor(x - scan.x0)), Math.min(scan.ny - 1, Math.floor(y - scan.y0))];
  return SINK_M * Math.min(1, edges[r * scan.nx + c] / RAMP_M);
}
