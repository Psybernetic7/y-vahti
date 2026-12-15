// Warm Places on the map, and the trail of a Guided Route from Pole to Pole to the door.
import * as THREE from 'three';
import type { LiveState, WarmPlaceFeature } from './api';
import { fromEN, groundZ, type XY } from './geo';
import type { Lights } from './lights';
import type { Twin } from './twin';

const AMBER = new THREE.Color(0xffb454);
const GAP_M = 3.5; // between the chevrons of the trail
const MAX_CHEVRONS = 400;

type Place = { name: string; hours: string | null; at: XY; z: number; label: HTMLElement };

export class Places {
  private readonly places: Place[];
  private readonly trail: THREE.InstancedMesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>;
  private steps: number[] = []; // metres from the start of the route, per chevron
  private key = '';
  private going = new Set<Place>();
  showAll = false;

  constructor(private readonly twin: Twin, private readonly lights: Lights, features: WarmPlaceFeature[], labels: HTMLElement) {
    this.places = features.map(({ properties: p }) => {
      const at = fromEN(p.e, p.n);
      const label = document.createElement('div');
      label.className = 'place-label';
      label.textContent = p.name;
      label.title = p.opening_hours ?? 'Opening hours unknown';
      if (!p.opening_hours) label.classList.add('unknown');
      labels.append(label);
      return { name: p.name, hours: p.opening_hours, at, z: groundZ(...at), label };
    });

    const s = new THREE.Shape(); // a chevron pointing along +x
    s.moveTo(-0.5, 0.8).lineTo(0.4, 0).lineTo(-0.5, -0.8).lineTo(0.1, -0.8).lineTo(1, 0).lineTo(0.1, 0.8);
    this.trail = new THREE.InstancedMesh(
      new THREE.ShapeGeometry(s),
      new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, blending: THREE.AdditiveBlending }),
      MAX_CHEVRONS,
    );
    this.trail.count = 0;
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 11;
    twin.local.add(this.trail);
    twin.onFrame((_, t) => this.animate(t));
  }

  set(state: LiveState): void {
    const routes: XY[][] = [];
    const next = new Map<string, XY>();
    this.going.clear();
    for (const i of state.active_incidents) {
      const r = i.guided_route;
      if (!r) continue;
      const poles = r.pole_ids.flatMap((id) => this.lights.get(id) ?? []);
      const last = poles.at(-1);
      if (!last) continue;
      // The message names the Warm Place; with two of the same name, the one nearest the last Pole is meant
      const place = this.places
        .filter((p) => p.name === r.warm_place_name)
        .sort((a, b) => Math.hypot(a.at[0] - last.x, a.at[1] - last.y) - Math.hypot(b.at[0] - last.x, b.at[1] - last.y))[0];
      const line: XY[] = poles.map((p) => [p.x, p.y]);
      if (place) {
        line.push(place.at);
        this.going.add(place);
      }
      poles.forEach((p, k) => line[k + 1] && next.set(p.id, line[k + 1]));
      routes.push(line);
    }
    this.lights.point(next);
    const key = JSON.stringify(routes);
    if (key !== this.key) {
      this.key = key;
      this.lay(routes);
    }
  }

  private lay(routes: XY[][]): void {
    const m = new THREE.Object3D();
    this.steps = [];
    for (const line of routes) {
      let walked = 0;
      for (let k = 0; k + 1 < line.length; k++) {
        const [a, b] = [line[k], line[k + 1]];
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        // Leave room for the Pole's own arrow at the start of each leg
        for (let s = 7; s < d - 2 && this.steps.length < MAX_CHEVRONS; s += GAP_M) {
          const x = a[0] + ((b[0] - a[0]) * s) / d;
          const y = a[1] + ((b[1] - a[1]) * s) / d;
          m.position.set(x, y, groundZ(x, y) + 0.3);
          m.rotation.z = Math.atan2(b[1] - a[1], b[0] - a[0]);
          m.updateMatrix();
          this.trail.setMatrixAt(this.steps.length, m.matrix);
          this.steps.push(walked + s);
        }
        walked += d;
      }
    }
    this.trail.count = this.steps.length;
    this.trail.instanceMatrix.needsUpdate = true;
  }

  private animate(t: number): void {
    const c = new THREE.Color();
    this.steps.forEach((s, i) => {
      // A soft wave walks towards the Warm Place, once a second at most
      const wave = Math.max(0, Math.cos(2 * Math.PI * (s / 30 - t * 0.6))) ** 3;
      this.trail.setColorAt(i, c.copy(AMBER).multiplyScalar(0.18 + 0.82 * wave));
    });
    if (this.steps.length) this.trail.instanceColor!.needsUpdate = true;
    for (const p of this.places) {
      const going = this.going.has(p);
      p.label.classList.toggle('going', going);
      this.twin.pin(p.label, p.at[0], p.at[1], p.z + 5, going || this.showAll);
    }
  }
}
