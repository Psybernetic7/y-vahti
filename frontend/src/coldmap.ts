// The Cold Map laid on the ground: one texture pixel per cell, coldest deep blue, best sheltered pale and warm.
import * as THREE from 'three';
import { getColdMap, type ColdMapGrid } from './api';
import { fromEN, groundZ } from './geo';
import type { Twin } from './twin';

const LIFT = 0.3; // metres above the ground, under the Poles' light pools
const ALPHA = 0.62;
const STEP = 2; // cells between mesh vertices that follow the ground
const AROUND = 6; // vertices each way to look for the street under a roof
// From the coldest cell in the grid to the best sheltered one
const SCALE: [number, number, number][] = [
  [12, 36, 140],
  [40, 110, 215],
  [150, 205, 235],
  [245, 225, 180],
];
const $ = (id: string) => document.getElementById(id)!;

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

function paint(grid: ColdMapGrid, [lo, hi]: [number, number]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(grid.cols, grid.rows);
  const span = hi - lo || 1;
  for (let row = 0; row < grid.rows; row++)
    for (let col = 0; col < grid.cols; col++) {
      const v = grid.wind_chill_c[row * grid.cols + col];
      if (v === null) continue; // stays transparent
      const [r, g, b] = colourAt((v - lo) / span);
      const p = ((grid.rows - 1 - row) * grid.cols + col) * 4; // canvas rows run north to south
      image.data.set([r, g, b, Math.round(ALPHA * 255)], p);
    }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.NearestFilter;
  return texture;
}

/** Scan-local x, y of a point in the grid, counted in cells from the south-west corner. */
const spot = (grid: ColdMapGrid, col: number, row: number) =>
  fromEN(grid.origin_e_m + col * grid.cell_size_m, grid.origin_n_m + row * grid.cell_size_m);

/**
 * Height of the open ground around a vertex: the lowest of the cells near it that have a value, so the sheet
 * does not climb the roofs and stalls where the Cold Map has none. Null when every cell near it is inside one.
 */
function openGroundZ(grid: ColdMapGrid, col: number, row: number): number | null {
  let z: number | null = null;
  for (let r = Math.max(row - STEP, 0); r < Math.min(row + STEP, grid.rows); r++)
    for (let c = Math.max(col - STEP, 0); c < Math.min(col + STEP, grid.cols); c++) {
      if (grid.wind_chill_c[r * grid.cols + c] === null) continue;
      const here = groundZ(...spot(grid, c + 0.5, r + 0.5));
      if (z === null || here < z) z = here;
    }
  return z;
}

/** A sheet over the grid's area that follows the ground. Placed in EPSG:3067 so the scan's rotation comes out right. */
function sheet(grid: ColdMapGrid): THREE.BufferGeometry {
  const nx = Math.ceil(grid.cols / STEP);
  const ny = Math.ceil(grid.rows / STEP);
  const heights: (number | null)[] = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) heights.push(openGroundZ(grid, Math.min(i * STEP, grid.cols), Math.min(j * STEP, grid.rows)));
  // The scan's ground grid also holds roofs and canopies the Cold Map counts as open: drop the sheet to the
  // street around them, like streetZ in twin.ts
  const street = heights.map((z, k) => {
    if (z === null) return null;
    const [i, j] = [k % (nx + 1), Math.floor(k / (nx + 1))];
    let low = z;
    for (let dj = -AROUND; dj <= AROUND; dj++)
      for (let di = -AROUND; di <= AROUND; di++) {
        if (i + di < 0 || i + di > nx || j + dj < 0 || j + dj > ny) continue;
        const near = heights[(j + dj) * (nx + 1) + i + di];
        if (near !== null && near < low) low = near;
      }
    return z - low < 1.5 ? z : low;
  });
  heights.splice(0, heights.length, ...street);
  const known = heights.filter((z) => z !== null).sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 0; // under a building the cells are transparent anyway
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const col = Math.min(i * STEP, grid.cols);
      const row = Math.min(j * STEP, grid.rows);
      const [x, y] = spot(grid, col, row);
      positions.push(x, y, (heights[j * (nx + 1) + i] ?? fallback) + LIFT);
      uvs.push(col / grid.cols, row / grid.rows);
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
  private shown = -1; // version on screen
  private latest = -1; // newest version a LiveState named
  private stale = true;
  private busy = false;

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
    this.stale = true;
    void this.load();
  }

  private async load(): Promise<void> {
    if (!this.mesh.visible || this.busy || (!this.stale && this.shown === this.latest)) return;
    this.busy = true;
    try {
      const grid = await getColdMap();
      this.show(grid);
      this.stale = false;
    } catch (e) {
      $('cold-key-note').textContent = `No Cold Map: ${(e as Error).message}`;
      this.stale = false;
      this.shown = this.latest; // try again when it changes
    } finally {
      this.busy = false;
    }
  }

  private show(grid: ColdMapGrid): void {
    const [lo, hi] = range(grid);
    const material = this.mesh.material;
    material.map?.dispose();
    material.map = paint(grid, [lo, hi]);
    material.needsUpdate = true;
    this.mesh.geometry.dispose();
    this.mesh.geometry = sheet(grid);
    this.shown = grid.version;
    $('cold-key-lo').textContent = celsius(lo);
    $('cold-key-hi').textContent = celsius(hi);
    const w = grid.weather;
    $('cold-key-note').textContent = `From Ambient Weather ${celsius(w.temp_c)}, wind ${w.wind_ms.toFixed(1)} m/s from ${Math.round(w.wind_dir_deg)}°`;
  }
}
