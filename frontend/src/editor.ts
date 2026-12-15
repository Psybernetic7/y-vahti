// Placing market stalls and Sensor Units. The backend keeps the layout (PUT /api/layout), and its
// simulator only detects people where a placed Sensor Unit can see them.
import * as THREE from 'three';
import { getLayout, putLayout, type SensorUnit, type SiteLayout, type Stall } from './api';
import { fromLonLat, groundZ, headingOf, toLonLat, turnOf, type XY } from './geo';
import type { Lights } from './lights';
import type { Twin } from './twin';

const ICE = 0x6fd3ee;
const SNAP_M = 10; // how close the pointer must be to a Pole or stall to mount on it
const STALL = { width_m: 3, depth_m: 2.5, height_m: 2.8 };
const UNIT = { height_m: 2.5, range_m: 6, fov_deg: 120 };

type Mode = 'look' | 'stall' | 'unit';
type Mount = { id: string; at: XY };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class Editor {
  private layout: SiteLayout = { stalls: [], sensor_units: [] };
  private readonly items = new THREE.Group();
  private ghost: THREE.Object3D | null = null;
  private mode: Mode = 'look';
  private turn = 0; // of the next stall, degrees from north
  private mount: Mount | null = null; // chosen for the next Sensor Unit, now being aimed
  private selected: string | null = null;
  private down: [number, number] | null = null;

  constructor(private readonly twin: Twin, private readonly lights: Lights) {
    twin.local.add(this.items);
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
    $('place-stall').onclick = () => this.setMode(this.mode === 'stall' ? 'look' : 'stall');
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

  async load(): Promise<void> {
    this.layout = await getLayout();
    this.draw();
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

  private nearestMount(at: XY): Mount | null {
    const mounts: Mount[] = [
      ...this.lights.all().map((p) => ({ id: p.id, at: [p.x, p.y] as XY })),
      ...this.layout.stalls.map((s) => ({ id: s.stall_id, at: fromLonLat(s.lon, s.lat) })),
    ];
    const far = (m: Mount) => Math.hypot(m.at[0] - at[0], m.at[1] - at[1]);
    const best = mounts.sort((a, b) => far(a) - far(b))[0];
    return best && far(best) <= SNAP_M ? best : null;
  }

  private stallAt(at: XY): Stall {
    const [lon, lat] = toLonLat(at);
    return { stall_id: freeId('STALL', this.layout.stalls.map((s) => s.stall_id)), lon, lat, heading_deg: this.turn, ...STALL };
  }

  private unitAt(mount: Mount, towards: XY): SensorUnit {
    const [lon, lat] = toLonLat(mount.at);
    const heading_deg = headingOf(mount.at, towards);
    return { unit_id: freeId('UNIT', this.layout.sensor_units.map((u) => u.unit_id)), mount_id: mount.id, lon, lat, heading_deg, ...UNIT };
  }

  private hover(e: PointerEvent): void {
    if (this.mode === 'look' || e.buttons) return;
    const at = this.ground(e);
    if (!at) return this.setGhost(null);
    if (this.mode === 'stall') return this.setGhost(stallShape(this.stallAt(at), true));
    const mount = this.mount ?? this.nearestMount(at);
    this.setGhost(mount ? unitShape(this.unitAt(mount, at), true) : null);
  }

  private click(e: PointerEvent): void {
    const at = this.ground(e);
    if (this.mode === 'stall' && at) {
      void this.save({ ...this.layout, stalls: [...this.layout.stalls, this.stallAt(at)] });
    } else if (this.mode === 'unit' && at) {
      if (!this.mount) {
        this.mount = this.nearestMount(at);
        this.draw();
        return;
      }
      const unit = this.unitAt(this.mount, at);
      this.mount = null;
      void this.save({ ...this.layout, sensor_units: [...this.layout.sensor_units, unit] });
    } else if (this.mode === 'look') {
      let hit: THREE.Object3D | null = this.ray(e).intersectObjects(this.items.children, true)[0]?.object ?? null;
      while (hit && !hit.userData.id) hit = hit.parent;
      this.selected = hit?.userData.id ?? null;
      this.draw();
    }
  }

  // --- changes -------------------------------------------------------------------

  private rotate(by: number): void {
    const turned = (h: number) => (h + by + 360) % 360;
    if (this.mode === 'stall') {
      this.turn = turned(this.turn);
      return;
    }
    if (!this.selected) return;
    void this.save({
      stalls: this.layout.stalls.map((s) => (s.stall_id === this.selected ? { ...s, heading_deg: turned(s.heading_deg) } : s)),
      sensor_units: this.layout.sensor_units.map((u) => (u.unit_id === this.selected ? { ...u, heading_deg: turned(u.heading_deg) } : u)),
    });
  }

  private remove(): void {
    const id = this.selected;
    if (!id) return;
    this.selected = null;
    // A Sensor Unit goes with the stall it hangs on
    void this.save({
      stalls: this.layout.stalls.filter((s) => s.stall_id !== id),
      sensor_units: this.layout.sensor_units.filter((u) => u.unit_id !== id && u.mount_id !== id),
    });
  }

  /** Removes everything, on the second click: there is no undo. */
  private clear(): void {
    if (!$('clear-layout').classList.contains('confirm')) return this.askClear(true);
    this.setMode('look');
    void this.save({ stalls: [], sensor_units: [] });
  }

  private askClear(asking: boolean): void {
    const n = this.layout.stalls.length + this.layout.sensor_units.length;
    $('clear-layout').classList.toggle('confirm', asking);
    $('clear-layout').textContent = asking ? `Remove all ${n}?` : 'Clear layout';
  }

  private async save(next: SiteLayout): Promise<void> {
    const before = this.layout;
    this.layout = next; // show it at once, take it back if the backend refuses
    this.draw();
    try {
      this.layout = await putLayout(next);
      this.draw();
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
    for (const s of this.layout.stalls) this.items.add(stallShape(s, s.stall_id === this.selected));
    for (const u of this.layout.sensor_units) this.items.add(unitShape(u, u.unit_id === this.selected));

    $('place-stall').setAttribute('aria-pressed', String(this.mode === 'stall'));
    $('place-unit').setAttribute('aria-pressed', String(this.mode === 'unit'));
    const unit = this.layout.sensor_units.find((u) => u.unit_id === this.selected);
    $('selected').hidden = !this.selected;
    $('selected-name').textContent = this.selected ? this.selected + (unit ? ` on ${unit.mount_id}` : '') : '';
    $('unit-range-row').hidden = !unit;
    if (unit) $<HTMLInputElement>('unit-range').value = String(unit.range_m);

    $('clear-layout').hidden = !this.layout.stalls.length && !this.layout.sensor_units.length;
    this.askClear(false);

    const n = this.layout.sensor_units.length;
    const tip = $('clear-layout').hidden ? '' : ' Click a placed item to turn or delete it.';
    $('layout-note').textContent =
      this.mode === 'stall'
        ? 'Click the square to place a stall. Q and E turn it, Esc stops.'
        : this.mode === 'unit'
          ? this.mount
            ? `On ${this.mount.id}. Point where it should look, then click.`
            : 'Click a Pole or a stall to mount it on.'
          : n
            ? `Only the ${n} placed Sensor Unit${n > 1 ? 's' : ''} can detect people.${tip}`
            : `No Sensor Units placed yet, so every Pole counts as one with a 25 m range.${tip}`;
  }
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
    if (c instanceof THREE.Mesh || c instanceof THREE.LineSegments) {
      c.geometry.dispose();
      (c.material as THREE.Material).dispose();
    }
  });
}

function stallShape(s: Stall, bright: boolean): THREE.Object3D {
  const g = new THREE.Group();
  const [x, y] = fromLonLat(s.lon, s.lat);
  g.position.set(x, y, groundZ(x, y));
  g.rotation.z = turnOf(s.heading_deg);
  g.userData.id = s.stall_id;
  const wall = s.height_m * 0.75;
  // Local axes: the front faces +y
  const body = new THREE.BoxGeometry(s.width_m, s.depth_m, wall).translate(0, 0, wall / 2);
  const roof = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).rotateX(Math.PI / 2);
  roof.scale(s.width_m * 1.15, s.depth_m * 1.15, s.height_m - wall).translate(0, 0, (wall + s.height_m) / 2);
  const counter = new THREE.PlaneGeometry(s.width_m * 0.8, wall * 0.45).rotateX(-Math.PI / 2).rotateZ(Math.PI).translate(0, s.depth_m / 2 + 0.02, wall * 0.6);
  g.add(
    new THREE.Mesh(body, new THREE.MeshBasicMaterial({ color: 0x4a2a22 })),
    new THREE.Mesh(roof, new THREE.MeshBasicMaterial({ color: 0x8e99ad })),
    new THREE.Mesh(counter, new THREE.MeshBasicMaterial({ color: 0xffc98a, side: THREE.DoubleSide })),
    new THREE.LineSegments(new THREE.EdgesGeometry(body), new THREE.LineBasicMaterial({ color: bright ? ICE : 0x1c0f0c })),
    new THREE.LineSegments(new THREE.EdgesGeometry(roof), new THREE.LineBasicMaterial({ color: bright ? ICE : 0x56617a })),
  );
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
