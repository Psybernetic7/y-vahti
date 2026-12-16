// Placing Sensor Units on the Christmas market. The backend keeps the layout (PUT /api/layout), and its
// simulator only detects people where a placed Sensor Unit can see them.
import * as THREE from 'three';
import { getLayout, putLayout, type SensorUnit, type SiteLayout, type Stall } from './api';
import { fromLonLat, groundZ, headingOf, toLonLat, turnOf, type XY } from './geo';
import type { Lights } from './lights';
import market from '../../geodata/market-2026.json';
import { along, marketScenery } from './scenery';
import { stallModel } from './stall';
import type { Twin } from './twin';

const ICE = 0x6fd3ee;
const SNAP_PX = 28; // how close the pointer must be to something on screen to mount on it
const SNAP_M = 6; // or else, how close on the ground
const UNIT = { range_m: 6, fov_deg: 120 };
const PICK_MOUNT = 'Click a lamp, Pole, stall, gate or fence to mount it on.';
const POLE_UNIT_M = 3.5; // out of reach, below the lights

type Mode = 'look' | 'unit';
/** Something a Sensor Unit can hang on: an upright at `at`, with the unit `up` metres above the ground. */
type Mount = { id: string; at: XY; up: number; top: number; stall?: Stall };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class Editor {
  private layout: SiteLayout = { stalls: market.stalls, sensor_units: [] };
  private readonly items = new THREE.Group();
  private readonly scenery = marketScenery();
  private ghost: THREE.Object3D | null = null;
  private mode: Mode = 'look';
  private mount: Mount | null = null; // chosen for the next Sensor Unit, now being aimed
  private selected: string | null = null;
  private down: [number, number] | null = null;
  onSaved: (() => void) | null = null; // after the backend has taken a new layout

  constructor(private readonly twin: Twin, private readonly lights: Lights) {
    twin.local.add(this.items, this.scenery);
    const canvas = twin.renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => (this.down = [e.clientX, e.clientY]));
    canvas.addEventListener('pointermove', (e) => this.hover(e));
    canvas.addEventListener('pointerup', (e) => {
      // A drag moves the camera; only a click places or selects
      if (e.button === 0 && this.down && Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) < 5) this.click(e);
      this.down = null;
    });
    addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'Escape') this.setMode('look');
      if (e.key === 'q' || e.key === 'e') this.rotate(e.key === 'q' ? -15 : 15);
      if (e.key === 'Delete') this.remove();
    });
    $('place-unit').onclick = () => this.setMode(this.mode === 'unit' ? 'look' : 'unit');
    $('turn-left').onclick = () => this.rotate(-15);
    $('turn-right').onclick = () => this.rotate(15);
    $('delete-item').onclick = () => this.remove();
    $('export-layout').onclick = () => this.download();
    $('clear-layout').onclick = () => this.clear();
    $('clear-layout').onblur = () => this.askClear(false);
    $<HTMLInputElement>('unit-range').onchange = (e) => {
      const range_m = Math.min(100, Math.max(1, Number((e.target as HTMLInputElement).value) || UNIT.range_m));
      this.save({ ...this.layout, sensor_units: this.layout.sensor_units.map((u) => (u.unit_id === this.selected ? { ...u, range_m } : u)) });
    };
  }

  /** The market always stands where the organisers' map has it; only the Sensor Units are the user's. */
  async load(): Promise<void> {
    const saved = await getLayout();
    const same = saved.stalls.length === market.stalls.length && market.stalls.every((m) => saved.stalls.some((s) => sameStall(s, m)));
    const old = saved.stalls.map((s) => s.stall_id).filter((id) => !market.stalls.some((m) => m.stall_id === id));
    this.layout = { stalls: market.stalls, sensor_units: saved.sensor_units.filter((u) => !old.includes(u.mount_id)) };
    this.draw();
    if (!same) await this.save(this.layout); // the backend needs the huts too: sensors hang on them
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.mount = null;
    this.selected = null;
    this.setGhost(null);
    this.draw();
  }

  // --- pointer -------------------------------------------------------------------

  private ray(e: PointerEvent): THREE.Raycaster {
    const r = new THREE.Raycaster();
    r.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), this.twin.camera);
    return r;
  }

  /** The spot on the ground under the pointer, or null when it points at the sky. */
  private ground(e: PointerEvent): XY | null {
    const { origin: o, direction: d } = this.ray(e).ray;
    if (d.y >= -0.01) return null;
    let z = groundZ(this.twin.controls.target.x, -this.twin.controls.target.z);
    let at: XY = [0, 0];
    for (let i = 0; i < 5; i++) {
      const s = (z - o.y) / d.y;
      at = [o.x + d.x * s, -(o.z + d.z * s)];
      z = groundZ(...at);
    }
    return at;
  }

  /** What the pointer is on: a Pole, gate or fence right under it, else a stall, else whatever is near on the ground. */
  private nearestMount(e: PointerEvent, at: XY | null): Mount | null {
    const thin: Mount[] = this.lights.mounts().map((p) => ({ id: p.id, at: [p.x, p.y], up: POLE_UNIT_M, top: p.height }));
    for (const s of market.scenery) if (s.id) thin.push({ id: s.id, at: fromLonLat(s.lon, s.lat), up: 3, top: s.height_m });
    for (const f of market.fences) for (const p of f.lines.flatMap((l) => along(l, 1.2))) thin.push({ id: f.id, at: [p[0], p[1]], up: f.height_m, top: f.height_m });
    const pixels = (m: Mount) => {
      const z = groundZ(...m.at);
      const [a, b] = [z, z + m.top].map((h) => this.twin.world(...m.at, h).project(this.twin.camera));
      if (a.z > 1 || b.z > 1) return Infinity;
      const [ax, ay, bx, by] = [a.x, -a.y, b.x, -b.y].map((v, i) => ((v + 1) / 2) * (i % 2 ? innerHeight : innerWidth));
      const [dx, dy] = [bx - ax, by - ay];
      const s = Math.min(1, Math.max(0, ((e.clientX - ax) * dx + (e.clientY - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(ax + s * dx - e.clientX, ay + s * dy - e.clientY);
    };
    const closest = (mounts: Mount[], far: (m: Mount) => number, limit: number) => {
      const best = mounts.map((m) => ({ m, d: far(m) })).sort((a, b) => a.d - b.d)[0];
      return best && best.d <= limit ? best.m : null;
    };
    const stalls: Mount[] = this.layout.stalls.map((s) => ({ id: s.stall_id, at: fromLonLat(s.lon, s.lat), up: Math.min(2.5, s.height_m), top: s.height_m, stall: s }));
    const hit = this.pick(e);
    return (
      closest(thin, pixels, hit ? SNAP_PX / 2 : SNAP_PX) ??
      stalls.find((m) => m.id === hit) ??
      (at && closest([...thin, ...stalls], (m) => Math.hypot(m.at[0] - at[0], m.at[1] - at[1]), SNAP_M))
    );
  }

  /** The id of the stall or Sensor Unit under the pointer. */
  private pick(e: PointerEvent): string | null {
    let hit: THREE.Object3D | null = this.ray(e).intersectObjects(this.items.children, true)[0]?.object ?? null;
    while (hit && !hit.userData.id) hit = hit.parent;
    return hit?.userData.id ?? null;
  }

  private unitAt(mount: Mount, towards: XY): SensorUnit {
    const heading_deg = headingOf(mount.at, towards);
    const [lon, lat] = toLonLat(mount.stall ? wallOf(mount.stall, towards) : mount.at);
    return { unit_id: freeId('UNIT', this.layout.sensor_units.map((u) => u.unit_id)), mount_id: mount.id, lon, lat, height_m: mount.up, heading_deg, ...UNIT };
  }

  private hover(e: PointerEvent): void {
    if (this.mode === 'look' || e.buttons) return;
    const at = this.ground(e);
    const mount = this.mount ?? this.nearestMount(e, at);
    if (!this.mount) $('layout-note').textContent = mount ? `Click to mount it on ${mount.id}.` : PICK_MOUNT;
    this.setGhost(mount && unitShape(this.unitAt(mount, at ?? mount.at), true));
  }

  private click(e: PointerEvent): void {
    const at = this.ground(e);
    if (this.mode === 'unit' && !this.mount) {
      this.mount = this.nearestMount(e, at);
      this.draw();
    } else if (this.mode === 'unit' && this.mount && at) {
      const unit = this.unitAt(this.mount, at);
      this.mount = null;
      void this.save({ ...this.layout, sensor_units: [...this.layout.sensor_units, unit] });
    } else if (this.mode === 'look') {
      const id = this.pick(e);
      this.selected = this.layout.sensor_units.some((u) => u.unit_id === id) ? id : null; // the huts stay put
      this.draw();
    }
  }

  // --- changes -------------------------------------------------------------------

  private rotate(by: number): void {
    if (!this.selected) return;
    const turned = (u: SensorUnit) => ({ ...u, heading_deg: (u.heading_deg + by + 360) % 360 });
    void this.save({ ...this.layout, sensor_units: this.layout.sensor_units.map((u) => (u.unit_id === this.selected ? turned(u) : u)) });
  }

  private remove(): void {
    const id = this.selected;
    if (!id) return;
    this.selected = null;
    void this.save({ ...this.layout, sensor_units: this.layout.sensor_units.filter((u) => u.unit_id !== id) });
  }

  /** Removes every Sensor Unit, on the second click: there is no undo. The market stays. */
  private clear(): void {
    if (!$('clear-layout').classList.contains('confirm')) return this.askClear(true);
    this.setMode('look');
    void this.save({ ...this.layout, sensor_units: [] });
  }

  private askClear(asking: boolean): void {
    const n = this.layout.sensor_units.length;
    $('clear-layout').classList.toggle('confirm', asking);
    $('clear-layout').textContent = asking ? `Remove ${n} sensor${n > 1 ? 's' : ''}?` : 'Clear layout';
  }

  private async save(next: SiteLayout): Promise<void> {
    const before = this.layout;
    this.layout = next; // show it at once, take it back if the backend refuses
    this.draw();
    try {
      this.layout = await putLayout(next);
      this.draw();
      this.onSaved?.();
    } catch (e) {
      this.layout = before;
      this.draw();
      $('layout-note').textContent = `Not saved: ${(e as Error).message}`;
    }
  }

  private download(): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(this.layout, null, 2)], { type: 'application/json' }));
    a.download = 'yovahti-layout.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // --- drawing -------------------------------------------------------------------

  private setGhost(shape: THREE.Object3D | null): void {
    if (this.ghost) dispose(this.ghost);
    this.ghost = shape;
    if (shape) this.twin.local.add(shape);
  }

  private draw(): void {
    for (const c of [...this.items.children]) dispose(c);
    for (const s of this.layout.stalls) this.items.add(stallShape(s));
    for (const u of this.layout.sensor_units) this.items.add(unitShape(u, u.unit_id === this.selected));
    this.items.updateWorldMatrix(true, true); // a click can come before the next frame

    $('place-unit').setAttribute('aria-pressed', String(this.mode === 'unit'));
    const unit = this.layout.sensor_units.find((u) => u.unit_id === this.selected);
    $('selected').hidden = !this.selected;
    $('selected-name').textContent = unit ? `${unit.unit_id} on ${unit.mount_id}` : '';
    if (unit) $<HTMLInputElement>('unit-range').value = String(unit.range_m);

    const n = this.layout.sensor_units.length;
    $<HTMLButtonElement>('clear-layout').disabled = !n;
    this.askClear(false);
    $('layout-note').textContent =
      this.mode === 'unit'
        ? this.mount
          ? `On ${this.mount.id}. Point where it should look, then click.`
          : PICK_MOUNT
        : n
          ? `Only the ${n} placed Sensor Unit${n > 1 ? 's' : ''} can detect people. Click one to turn or delete it.`
          : 'No Sensor Units placed yet, so every Pole counts as one with a 25 m range.';
  }
}

const sameStall = (a: Stall, b: Stall): boolean => (Object.keys(b) as (keyof Stall)[]).every((k) => a[k] === b[k]);

/** The spot on a stall's wall on the side of `towards`. */
function wallOf(s: Stall, towards: XY): XY {
  const [x, y] = fromLonLat(s.lon, s.lat);
  const turn = turnOf(s.heading_deg);
  const [dx, dy] = [towards[0] - x, towards[1] - y];
  // In the stall's own directions: along its front, and out of it
  const [along, out] = [dx * Math.cos(turn) + dy * Math.sin(turn), dy * Math.cos(turn) - dx * Math.sin(turn)];
  const k = Math.min(s.width_m / 2 / (Math.abs(along) || 1e-9), s.depth_m / 2 / (Math.abs(out) || 1e-9), 1);
  return [x + dx * k, y + dy * k];
}

function freeId(prefix: string, taken: string[]): string {
  for (let i = 1; ; i++) {
    const id = `${prefix}_${String(i).padStart(2, '0')}`;
    if (!taken.includes(id)) return id;
  }
}

function dispose(o: THREE.Object3D): void {
  o.removeFromParent();
  o.traverse((c) => {
    // Stall models share their geometry
    if (c instanceof THREE.LineSegments || (c instanceof THREE.Mesh && !c.userData.shared)) {
      c.geometry.dispose();
      (c.material as THREE.Material).dispose();
    }
  });
}

function stallShape(s: Stall): THREE.Object3D {
  const g = stallModel(s.stall_id, s.width_m, s.depth_m, s.height_m);
  const [x, y] = fromLonLat(s.lon, s.lat);
  g.position.set(x, y, groundZ(x, y));
  g.rotation.z = turnOf(s.heading_deg);
  g.userData.id = s.stall_id;
  return g;
}

function unitShape(u: SensorUnit, bright: boolean): THREE.Object3D {
  const g = new THREE.Group();
  const [x, y] = fromLonLat(u.lon, u.lat);
  g.position.set(x, y, groundZ(x, y));
  g.rotation.z = turnOf(u.heading_deg);
  g.userData.id = u.unit_id;
  const half = THREE.MathUtils.degToRad(u.fov_deg / 2);
  const cover = new THREE.CircleGeometry(u.range_m, 48, Math.PI / 2 - half, 2 * half);
  const area = new THREE.Mesh(
    cover,
    new THREE.MeshBasicMaterial({ color: ICE, transparent: true, opacity: bright ? 0.5 : 0.28, depthWrite: false, depthTest: false, side: THREE.DoubleSide }),
  );
  area.position.z = 0.2;
  area.renderOrder = 8;
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(cover), new THREE.LineBasicMaterial({ color: ICE, transparent: true, depthTest: false }));
  edge.position.z = 0.22;
  edge.renderOrder = 9;
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.5), new THREE.MeshBasicMaterial({ color: bright ? 0xffffff : ICE, transparent: true, depthTest: false }));
  box.position.set(0, 0.25, u.height_m);
  box.renderOrder = 9;
  g.add(area, edge, box);
  return g;
}
