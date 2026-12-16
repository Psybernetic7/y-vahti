// The Cold Map laid on the ground: one texture pixel per cell, coldest deep blue, best sheltered pale and warm.
// Edges are feathered and filtered so the sheet fades out along buildings instead of stepping cell by cell.
import * as THREE from 'three';
import { getColdMap, getColdMapAt, type ColdMapGrid } from './api';
import { fromEN, groundZ } from './geo';
import type { Twin } from './twin';

const LIFT = 0.3; // metres above the ground, under the Poles' light pools
const ALPHA = 0.62;
const STEP = 2; // cells between mesh vertices that follow the ground
const FEATHER = 2.5; // metres over which the sheet fades out next to a building
const BORDER = 8; // metres over which it fades out at the edge of the whole grid
const ROOF = 2.5; // scan ground this far above the street is a roof the Cold Map has no building for
const STREET_EVERY = 8; // cells between the samples of the street height
// From the coldest cell in the grid to the best sheltered one
const SCALE: [number, number, number][] = [
  [12, 36, 140],
  [40, 110, 215],
  [150, 205, 235],
  [245, 225, 180],
];
// With the forecast on, every hour uses this one wind chill range, so the slider compares like with like
export const FIXED_RANGE: [number, number] = [-25, 5];
const $ = (id: string) => document.getElementById(id)!;

/** What the overlay shows: the live Cold Map (`at` null) or a forecast hour, on a stretched or fixed scale. */
export type ColdMapView = { at: string | null; fixed: boolean; label: string };

function colourAt(t: number): [number, number, number] {
  const f = Math.min(Math.max(t, 0), 1) * (SCALE.length - 1);
  const i = Math.min(Math.floor(f), SCALE.length - 2);
  const k = f - i;
  return [0, 1, 2].map((c) => Math.round(SCALE[i][c] + (SCALE[i + 1][c] - SCALE[i][c]) * k)) as [number, number, number];
}

function range(grid: ColdMapGrid): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of grid.wind_chill_c) {
    if (v === null) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 0]; // [0, 0] when every cell is inside a building
}

/** Scan-local x, y of a point in the grid, counted in cells from the south-west corner. */
const spot = (grid: ColdMapGrid, col: number, row: number) =>
  fromEN(grid.origin_e_m + col * grid.cell_size_m, grid.origin_n_m + row * grid.cell_size_m);

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** Where the sheet lies: the height of each cell and whether it is open street. */
type Surface = { z: Float32Array; open: Uint8Array };

/**
 * Street level around a spot, like streetZ in twin.ts: a low percentile of the scan's ground over 90 m, so
 * roofs and canopies the scan's ground grid holds do not lift the sheet.
 */
function streetAt(x: number, y: number): number {
  const around: number[] = [];
  for (let dx = -45; dx <= 45; dx += 7.5) for (let dy = -45; dy <= 45; dy += 7.5) around.push(groundZ(x + dx, y + dy));
  around.sort((a, b) => a - b);
  return around[Math.floor(around.length * 0.15)];
}

function surface(grid: ColdMapGrid): Surface {
  const { cols, rows } = grid;
  // Street level on a coarse lattice, read back between its samples
  const sx = Math.ceil(cols / STREET_EVERY) + 1;
  const sy = Math.ceil(rows / STREET_EVERY) + 1;
  const coarse = new Float32Array(sx * sy);
  for (let j = 0; j < sy; j++)
    for (let i = 0; i < sx; i++) coarse[j * sx + i] = streetAt(...spot(grid, i * STREET_EVERY, j * STREET_EVERY));
  const street = (col: number, row: number) => {
    const fx = col / STREET_EVERY;
    const fy = row / STREET_EVERY;
    const i = Math.min(Math.floor(fx), sx - 2);
    const j = Math.min(Math.floor(fy), sy - 2);
    const [kx, ky] = [fx - i, fy - j];
    const at = (a: number, b: number) => coarse[(j + b) * sx + i + a];
    return (at(0, 0) * (1 - kx) + at(1, 0) * kx) * (1 - ky) + (at(0, 1) * (1 - kx) + at(1, 1) * kx) * ky;
  };
  const z = new Float32Array(cols * rows);
  const open = new Uint8Array(cols * rows);
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const k = row * cols + col;
      const low = street(col + 0.5, row + 0.5);
      const here = groundZ(...spot(grid, col + 0.5, row + 0.5));
      z[k] = Math.abs(here - low) < 1.5 ? here : low;
      open[k] = grid.wind_chill_c[k] !== null && here - low < ROOF ? 1 : 0;
    }
  return { z, open };
}

/**
 * Distance in cells from each cell to the nearest closed one (a building, a roof or off the grid), and the
 * nearest open cell to each closed one so it can lend its colour to the filtered edge. Two-pass chamfer.
 */
function distances(cols: number, rows: number, open: Uint8Array): { dist: Float32Array; near: Int32Array } {
  const n = cols * rows;
  const toClosed = new Float32Array(n);
  const toOpen = new Float32Array(n);
  const near = new Int32Array(n).fill(-1);
  for (let k = 0; k < n; k++) {
    toClosed[k] = open[k] ? Infinity : 0;
    toOpen[k] = open[k] ? 0 : Infinity;
    if (open[k]) near[k] = k;
  }
  const D = Math.SQRT2;
  const forward: [number, number, number][] = [[-1, 0, 1], [0, -1, 1], [-1, -1, D], [1, -1, D]];
  const backward: [number, number, number][] = [[1, 0, 1], [0, 1, 1], [1, 1, D], [-1, 1, D]];
  const pass = (steps: [number, number, number][], row: number, col: number) => {
    const k = row * cols + col;
    for (const [dc, dr, w] of steps) {
      const c = col + dc;
      const r = row + dr;
      // Off the grid counts as closed, so the sheet also fades at its outer border
      const other = c < 0 || r < 0 || c >= cols || r >= rows ? -1 : r * cols + c;
      const closedThere = other < 0 ? 0 : toClosed[other];
      if (closedThere + w < toClosed[k]) toClosed[k] = closedThere + w;
      if (other >= 0 && toOpen[other] + w < toOpen[k]) {
        toOpen[k] = toOpen[other] + w;
        near[k] = near[other];
      }
    }
  };
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) pass(forward, row, col);
  for (let row = rows - 1; row >= 0; row--) for (let col = cols - 1; col >= 0; col--) pass(backward, row, col);
  return { dist: toClosed, near };
}

function paint(grid: ColdMapGrid, [lo, hi]: [number, number], { open }: Surface): THREE.DataTexture {
  const { cols, rows } = grid;
  const { dist, near } = distances(cols, rows, open);
  const data = new Uint8Array(cols * rows * 4); // row 0 is the south edge, as v = 0 in the sheet
  const span = hi - lo || 1;
  const cell = grid.cell_size_m;
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const k = row * cols + col;
      const from = near[k];
      if (from < 0) continue; // no open cell anywhere
      const [r, g, b] = colourAt(((grid.wind_chill_c[from] as number) - lo) / span);
      const edge = Math.min(col + 0.5, row + 0.5, cols - col - 0.5, rows - row - 0.5) * cell;
      const fade = open[k] ? smoothstep(0, FEATHER, (dist[k] - 0.5) * cell) * smoothstep(0, BORDER, edge) : 0;
      data.set([r, g, b, Math.round(ALPHA * fade * 255)], k * 4);
    }
  const texture = new THREE.DataTexture(data, cols, rows, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * A sheet over the grid's area that follows the street. Each vertex takes the lowest open cell around it, so
 * the sheet never climbs a wall or roof next to an open cell; under buildings it lies at street level.
 * Placed in EPSG:3067 so the scan's rotation comes out right.
 */
function sheet(grid: ColdMapGrid, { z, open }: Surface): THREE.BufferGeometry {
  const { cols, rows } = grid;
  const nx = Math.ceil(cols / STEP);
  const ny = Math.ceil(rows / STEP);
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const col = Math.min(i * STEP, cols);
      const row = Math.min(j * STEP, rows);
      let low = Infinity;
      let any = Infinity; // any cell, for under a building
      for (let r = Math.max(row - STEP, 0); r < Math.min(row + STEP, rows); r++)
        for (let c = Math.max(col - STEP, 0); c < Math.min(col + STEP, cols); c++) {
          const k = r * cols + c;
          if (open[k] && z[k] < low) low = z[k];
          if (z[k] < any) any = z[k];
        }
      const [x, y] = spot(grid, col, row);
      positions.push(x, y, (low < Infinity ? low : any) + LIFT);
      uvs.push(col / cols, row / rows);
    }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + nx + 1;
      const d = c + 1;
      index.push(a, b, d, a, d, c);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  return geometry;
}

const celsius = (v: number) => `${v.toFixed(1).replace('-', '−')} °C`;

export class ColdMap {
  private readonly mesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }),
  );
  private shown = ''; // what is on screen, as from want()
  private latest = -1; // newest version a LiveState named
  private stale = true;
  private busy = false;
  private view: ColdMapView = { at: null, fixed: false, label: '' };
  private readonly forecastGrids = new Map<string, ColdMapGrid>(); // by forecast hour, for one fetched forecast

  constructor(twin: Twin) {
    this.mesh.visible = false;
    this.mesh.renderOrder = 9;
    twin.local.add(this.mesh);
    $('cold-key-bar').style.background = `linear-gradient(to right, ${SCALE.map((c) => `rgb(${c.join(' ')})`).join(', ')})`;
  }

  set visible(on: boolean) {
    this.mesh.visible = on;
    $('cold-key').hidden = !on;
  }

  /** Called every tick: loads the grid when the layer is on and the Cold Map has changed. */
  set(version: number): void {
    this.latest = version;
    void this.load();
  }

  /** Loads again at once, for when the stalls have moved. */
  reload(): void {
    this.forecastGrids.clear();
    this.stale = true;
    void this.load();
  }

  /** Show a forecast hour, or the live map again, from the forecast slider. */
  setView(view: ColdMapView): void {
    this.view = view;
    void this.load();
  }

  /** A new forecast was fetched: the grids of the old one no longer hold. */
  forgetForecastGrids(): void {
    this.forecastGrids.clear();
    if (this.view.at) this.stale = true;
  }

  private want(view: ColdMapView, version = this.latest): string {
    return `${view.at ?? `v${version}`} ${view.fixed} ${view.label}`;
  }

  private async load(): Promise<void> {
    if (!this.mesh.visible || this.busy || (!this.stale && this.shown === this.want(this.view))) return;
    this.busy = true;
    const view = this.view;
    try {
      const grid = view.at ? await this.forecastGrid(view.at) : await getColdMap();
      this.show(grid, view);
      this.shown = this.want(view, grid.version);
      this.stale = false;
    } catch (e) {
      $('cold-key-note').textContent = `No Cold Map: ${(e as Error).message}`;
      this.stale = false;
      this.shown = this.want(view); // try again when it changes
    } finally {
      this.busy = false;
    }
    if (this.view !== view) void this.load(); // the slider moved while this one loaded
  }

  private async forecastGrid(at: string): Promise<ColdMapGrid> {
    const kept = this.forecastGrids.get(at);
    if (kept) return kept;
    const grid = await getColdMapAt(at);
    this.forecastGrids.set(at, grid);
    return grid;
  }

  private show(grid: ColdMapGrid, view: ColdMapView): void {
    const [lo, hi] = view.fixed ? FIXED_RANGE : range(grid);
    const material = this.mesh.material;
    material.map?.dispose();
    const ground = surface(grid);
    material.map = paint(grid, [lo, hi], ground);
    material.needsUpdate = true;
    this.mesh.geometry.dispose();
    this.mesh.geometry = sheet(grid, ground);
    $('cold-key-lo').textContent = celsius(lo);
    $('cold-key-hi').textContent = celsius(hi);
    const w = grid.weather;
    const weather = `${celsius(w.temp_c)}, wind ${w.wind_ms.toFixed(1)} m/s from ${Math.round(w.wind_dir_deg)}°`;
    $('cold-key-note').textContent = view.label ? `${view.label}: ${weather}` : `From Ambient Weather ${weather}`;
  }
}
