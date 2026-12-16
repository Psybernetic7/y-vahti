// Warm Places and other businesses on the map, and the trail of a Guided Route from Pole to Pole to the door.
import * as THREE from 'three';
import type { LiveState, SavedPlace, WarmPlaceFeature } from './api';
import { fromEN, fromLonLat, type XY } from './geo';
import { openingNow, type Period } from './hours';
import type { Lights } from './lights';
import type { Twin } from './twin';
import { landZ } from './terrain';

const BEACON_RED = new THREE.Color(0xff2442);
const GAP_M = 3.5; // between the chevrons of the trail
const MAX_CHEVRONS = 400;
const MAX_BUSINESSES = 40; // labels at once, the nearest to the middle of the view

type Place = { name: string; kind: string; hours: string | Period[] | null; shut: boolean; at: XY; z: number; label: HTMLElement; info: HTMLElement };

export class Places {
  private readonly places: Place[]; // the Warm Places
  private readonly businesses: Place[]; // the other saved places that have opening hours
  private readonly trail: THREE.InstancedMesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>;
  private steps: number[] = []; // metres from the start of the route, per chevron
  private key = '';
  private going = new Set<Place>();
  private minute = ''; // that the labels were last written for
  showAll = false;
  showBusinesses = false;

  constructor(private readonly twin: Twin, private readonly lights: Lights, features: WarmPlaceFeature[], saved: SavedPlace[], labels: HTMLElement) {
    const place = (className: string, name: string, kind: string, at: XY, from: SavedPlace | undefined, ownHours: string | null): Place => {
      const label = document.createElement('div');
      label.className = className;
      label.textContent = name;
      const info = document.createElement('small');
      label.append(info);
      labels.append(label);
      const hours = (typeof from?.hours === 'string' ? from.hours : from?.periods) ?? ownHours;
      return { name, kind: (from?.kind ?? kind).replaceAll('_', ' ').toLowerCase(), hours, shut: !!from?.status?.startsWith('CLOSED'), at, z: landZ(...at), label, info };
    };
    this.places = features.map(({ properties: p }) =>
      place('place-label', p.name, p.kind, fromEN(p.e, p.n), saved.find((s) => s.in_our_warm_places?.source === p.source), p.opening_hours),
    );
    this.businesses = saved
      .filter((s) => !s.in_our_warm_places && (s.periods || typeof s.hours === 'string'))
      .map((s) => place('place-label business', s.name, '', fromLonLat(s.lon, s.lat), s, null));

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

  /** Count how many Warm Places are open at a given Date (used by the Horizon Time-of-Day ruler). */
  openCountAt(date: Date): number {
    let count = 0;
    for (const p of this.places) {
      if (p.shut) continue;
      const { open } = openingNow(p.hours, date);
      if (open === true) count++;
    }
    return count;
  }

  /** Writes on each label what kind of place it is and whether it is open at the time the viewer shows. */
  private writeHours(timestamp: string): void {
    const minute = timestamp.slice(0, 16);
    if (minute === this.minute) return;
    this.minute = minute;
    for (const p of [...this.places, ...this.businesses]) {
      const { open, words } = p.shut ? { open: false, words: 'closed for now' } : openingNow(p.hours, new Date(timestamp));
      p.info.textContent = `${p.kind}, ${words}`;
      p.label.classList.toggle('open', open === true);
      p.label.classList.toggle('closed', open === false);
    }
  }

  set(state: LiveState): void {
    this.writeHours(state.timestamp);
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
          m.position.set(x, y, landZ(x, y) + 0.3);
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
      this.trail.setColorAt(i, c.copy(BEACON_RED).multiplyScalar(0.2 + 0.8 * wave));
    });
    if (this.steps.length) this.trail.instanceColor!.needsUpdate = true;
    for (const p of this.places) {
      const going = this.going.has(p);
      p.label.classList.toggle('going', going);
      this.twin.pin(p.label, p.at[0], p.at[1], p.z + 5, going || this.showAll);
    }
    const { x, z } = this.twin.controls.target;
    const far = (p: Place) => Math.hypot(p.at[0] - x, p.at[1] + z);
    if (this.showBusinesses) this.businesses.sort((a, b) => far(a) - far(b));
    this.businesses.forEach((p, i) => this.twin.pin(p.label, p.at[0], p.at[1], p.z + 5, this.showBusinesses && i < MAX_BUSINESSES));
  }
}
