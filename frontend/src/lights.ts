// Poles, the light they cast, and the arrows of a Guided Route.
import { SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType } from '@sparkjsdev/spark';
import * as THREE from 'three';
import type { LightCommand, LiveState, PoleFeature } from './api';
import { fromEN, groundZ, type XY } from './geo';
import type { Twin } from './twin';

const AMBER = new THREE.Color(0xffb454);
const WHITE = new THREE.Color(0xdfeaff);
const IDLE = new THREE.Color(0x6fd3ee);

type Pole = {
  id: string;
  x: number;
  y: number;
  z: number; // ground
  height: number;
  halo: THREE.Sprite;
  pool: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  arrow: THREE.Group;
  level: number; // current brightness 0-1, eased towards the command
};

/** Soft round glow, drawn once and shared. */
function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function arrowShape(): THREE.ShapeGeometry {
  // Points along +x, about 4 m long
  const s = new THREE.Shape();
  s.moveTo(0, 0.35);
  s.lineTo(2.4, 0.35);
  s.lineTo(2.4, 1.1);
  s.lineTo(4.2, 0);
  s.lineTo(2.4, -1.1);
  s.lineTo(2.4, -0.35);
  s.lineTo(0, -0.35);
  return new THREE.ShapeGeometry(s);
}

export class Lights {
  readonly group = new THREE.Group();
  private readonly poles = new Map<string, Pole>();
  private commands = new Map<string, LightCommand>();
  private step = new Map<string, number>(); // place of each Pole in its Guided Route
  private readonly edit = new SplatEdit({
    rgbaBlendMode: SplatEditRgbaBlendMode.ADD_RGBA,
    softEdge: 5,
    sdfSmooth: 2,
  });
  private readonly spots: SplatEditSdf[] = [];

  constructor(twin: Twin, features: PoleFeature[]) {
    const glow = glowTexture();
    const disc = new THREE.CircleGeometry(1, 40);
    const arrow = arrowShape();
    for (const { properties: p } of features) {
      const [x, y] = fromEN(p.e, p.n);
      const z = groundZ(x, y);
      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glow, color: IDLE, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
      );
      halo.position.set(x, y, z + p.height_m);
      halo.renderOrder = 12;
      const pool = new THREE.Mesh(
        disc,
        new THREE.MeshBasicMaterial({ map: glow, color: AMBER, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }),
      );
      pool.position.set(x, y, z + 0.15);
      pool.scale.setScalar(11);
      pool.renderOrder = 10;
      const arrows = new THREE.Group();
      const head = new THREE.Mesh(
        arrow,
        new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false }),
      );
      head.position.x = 1.2;
      head.renderOrder = 11;
      arrows.add(head);
      arrows.position.set(x, y, z + 0.3);
      arrows.visible = false;
      this.group.add(halo, pool, arrows);
      this.poles.set(p.pole_id, { id: p.pole_id, x, y, z, height: p.height_m, halo, pool, arrow: arrows, level: 0 });
    }
    twin.local.add(this.group);
    // Lit Poles also brighten the scan itself around them
    for (let i = 0; i < 12; i++) {
      const s = new SplatEditSdf({ type: SplatEditSdfType.SPHERE, radius: 0, opacity: 0, color: new THREE.Color(0, 0, 0) });
      this.spots.push(s);
      this.edit.add(s);
    }
    twin.local.add(this.edit);
    twin.onFrame((dt, t) => this.animate(dt, t));
  }

  get(id: string): Pole | undefined {
    return this.poles.get(id);
  }

  all(): Pole[] {
    return [...this.poles.values()];
  }

  set(state: LiveState): void {
    this.commands = new Map(state.light_commands.map((c) => [c.pole_id, c]));
    this.step = new Map(state.active_incidents.flatMap((i) => (i.guided_route?.pole_ids ?? []).map((id, k) => [id, k] as const)));
  }

  /** Turns each Pole's arrow towards the next spot on its Guided Route; Poles not listed show none. */
  point(next: Map<string, XY>): void {
    for (const p of this.poles.values()) {
      const to = next.get(p.id);
      p.arrow.visible = !!to;
      if (to) p.arrow.rotation.z = Math.atan2(to[1] - p.y, to[0] - p.x);
    }
  }

  private animate(dt: number, t: number): void {
    let spot = 0;
    for (const p of this.poles.values()) {
      const c = this.commands.get(p.id);
      let want = c && c.mode !== 'off' ? c.brightness / 100 : 0;
      if (c?.mode === 'pulse_guide') {
        // A wave that travels along the route: each Pole peaks a little after the one before it
        const hz = Math.min(c.pulse_hz ?? 1, 2);
        want *= 0.35 + 0.65 * Math.max(0, Math.sin(2 * Math.PI * (t * hz - (this.step.get(p.id) ?? 0) * 0.2))) ** 2;
      }
      p.level += (want - p.level) * Math.min(1, dt * 10);
      const on = p.level > 0.01;
      const colour = c?.color === 'neutral_white' ? WHITE : AMBER;
      p.halo.material.color.copy(on ? colour : IDLE);
      p.halo.material.opacity = on ? 0.5 + 0.5 * p.level : 0.5;
      p.halo.scale.setScalar(on ? 3 + 5 * p.level : 1.6);
      p.pool.material.color.copy(colour);
      p.pool.material.opacity = 0.55 * p.level;
      (p.arrow.children[0] as THREE.Mesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.4 + 0.6 * p.level;
      if (on && spot < this.spots.length) {
        const s = this.spots[spot++];
        s.position.set(p.x, p.y, p.z + 1.5);
        s.radius = 6;
        s.color.copy(colour).multiplyScalar(0.22 * p.level);
      }
    }
    for (; spot < this.spots.length; spot++) {
      this.spots[spot].radius = 0;
      this.spots[spot].color.setRGB(0, 0, 0);
    }
  }
}
