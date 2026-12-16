// Street lamps and Poles, 3D wrap-around Yövahti collar units (visible from top-down!), and neon-red Guided Route beacons.
import { SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType } from '@sparkjsdev/spark';
import * as THREE from 'three';
import type { LightCommand, LiveState, PoleFeature } from './api';
import site from '../../geodata/lamps.json';
import { fromEN, fromLonLat, groundZ, type XY } from './geo';
import type { P } from './stall';
import type { Twin } from './twin';

// Design language: ordinary streetlights stay calm warm-white; Yövahti collar units blaze vivid neon red (#ff1738)
const BEACON_RED = new THREE.Color(0xff1738);
const BEACON_HOT = new THREE.Color(0xff4d66);
const BEACON_IDLE = new THREE.Color(0x3a1219);
const WHITE = new THREE.Color(0xdfeaff);
const LAMP = new THREE.Color(0xffe4c4);

type Lamp = { pole_id: string | null; lights: number[][]; foot?: number[] };
const lamps: Lamp[] = site.lamps;
/** Entries of poles.geojson where the scan shows nothing to hang anything on. */
const NO_POLE = new Set([...site.not_lamps.tree, ...site.not_lamps.nothing_clear]);

type Pole = {
  id: string;
  lamp: boolean;
  x: number;
  y: number;
  z: number;
  height: number;
  halo: THREE.SpriteMaterial;
  halos: THREE.Sprite[];
  collarRingMat: THREE.MeshBasicMaterial | null;
  topRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null;
  topGlow: THREE.Sprite | null;
  rescueBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial> | null;
  pool: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  arrow: THREE.Group;
  level: number;
};

/** Soft round glow, drawn once and shared. */
function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.28, 'rgba(255,255,255,0.48)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function arrowShape(): THREE.ShapeGeometry {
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
  private readonly lit: Pole[] = [];
  private commands = new Map<string, LightCommand>();
  private step = new Map<string, number>();
  private readonly edit = new SplatEdit({
    rgbaBlendMode: SplatEditRgbaBlendMode.ADD_RGBA,
    softEdge: 5,
    sdfSmooth: 2,
  });
  private readonly spots: SplatEditSdf[] = [];

  constructor(private readonly twin: Twin, features: PoleFeature[]) {
    const glow = glowTexture();
    const disc = new THREE.CircleGeometry(1, 40);
    const arrow = arrowShape();

    // Shared 3D Yövahti Wrap-Around Collar geometries (Z-up scan coordinates!)
    const collarShellGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.92, 24).rotateX(Math.PI / 2);
    const collarCapGeo = new THREE.CylinderGeometry(0.28, 0.42, 0.2, 24).rotateX(Math.PI / 2);
    const collarSeamGeo = new THREE.TorusGeometry(0.43, 0.032, 8, 28);
    const collarRingGeo = new THREE.TorusGeometry(0.5, 0.11, 10, 32);
    // Crisp, thin engineered optical bezel (NOT a giant flat saucer!)
    const topRingGeo = new THREE.RingGeometry(0.5, 0.66, 40);
    // Vertical snow-fog rescue column shown when beacon is locked ON for a collapsed person
    const rescueBeamGeo = new THREE.CylinderGeometry(0.26, 0.56, 4.4, 20, 1, true).rotateX(Math.PI / 2);

    const shellMat = new THREE.MeshStandardMaterial({
      color: 0x1a1c22,
      metalness: 0.78,
      roughness: 0.3,
    });
    const seamMat = new THREE.MeshBasicMaterial({ color: 0x3f434e });

    const add = (id: string, spot: XY, height: number, lamp: Lamp | undefined) => {
      const heads: P[] = (lamp?.lights ?? []).map(([lon, lat, up]) => [...fromLonLat(lon, lat), up]);
      const [x, y] = lamp?.foot
        ? fromLonLat(lamp.foot[0], lamp.foot[1])
        : heads.length
        ? [0, 1].map((k) => heads.reduce((s, h) => s + h[k], 0) / heads.length)
        : spot;
      const z = groundZ(x, y);

      // Ordinary overhead street lamp stays calm warm-white
      const halo = new THREE.SpriteMaterial({
        map: glow,
        color: LAMP,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const halos = (heads.length ? heads : [[x, y, height] as P]).map(([hx, hy, up]) => {
        const s = new THREE.Sprite(halo);
        s.position.set(hx, hy, z + up);
        s.renderOrder = 12;
        return s;
      });

      // Actual 3D Wrap-Around Yövahti Collar Unit mounted on every real Pole (visible even from top-down!)
      let collarRingMat: THREE.MeshBasicMaterial | null = null;
      let topRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null = null;
      let topGlow: THREE.Sprite | null = null;
      let rescueBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial> | null = null;

      if (id && !NO_POLE.has(id)) {
        const collarZ = z + Math.min(Math.max((height || 6) * 0.62, 3.4), 5.4);
        const unit = new THREE.Group();
        unit.position.set(x, y, collarZ);

        const body = new THREE.Mesh(collarShellGeo, shellMat);
        const cap = new THREE.Mesh(collarCapGeo, shellMat);
        cap.position.z = 0.54;
        const seam = new THREE.Mesh(collarSeamGeo, seamMat);
        seam.position.z = 0.08;

        collarRingMat = new THREE.MeshBasicMaterial({ color: BEACON_IDLE.clone(), fog: false });
        const beaconRing = new THREE.Mesh(collarRingGeo, collarRingMat);
        beaconRing.position.z = -0.34;
        beaconRing.renderOrder = 14;

        // Crisp optical collar bezel ring visible from aerial top-down view
        topRing = new THREE.Mesh(
          topRingGeo,
          new THREE.MeshBasicMaterial({
            color: BEACON_RED.clone(),
            transparent: true,
            opacity: 0.18,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
            fog: false,
          }),
        );
        topRing.position.z = 0.12;
        topRing.renderOrder = 15;

        // Compact soft top-down optical bloom anchored on the collar unit
        topGlow = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: glow,
            color: BEACON_RED.clone(),
            transparent: true,
            opacity: 0.12,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
          }),
        );
        topGlow.position.z = 0.05;
        topGlow.scale.setScalar(1.8);
        topGlow.renderOrder = 16;

        // Vertical rescue light column: stays locked ON in snow/fog until police pick up a collapsed person
        rescueBeam = new THREE.Mesh(
          rescueBeamGeo,
          new THREE.MeshBasicMaterial({
            color: BEACON_RED.clone(),
            transparent: true,
            opacity: 0,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
            fog: false,
          }),
        );
        rescueBeam.position.z = 2.4;
        rescueBeam.visible = false;
        rescueBeam.renderOrder = 13;

        unit.add(body, cap, seam, beaconRing, topRing, topGlow, rescueBeam);
        this.group.add(unit);
      }

      // Vivid neon-red ground pool cast below the Yövahti collar unit
      const pool = new THREE.Mesh(
        disc,
        new THREE.MeshBasicMaterial({
          map: glow,
          color: BEACON_RED,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          opacity: 0,
        }),
      );
      pool.position.set(x, y, z + 0.18);
      pool.scale.setScalar(11.5);
      pool.renderOrder = 10;

      const arrows = new THREE.Group();
      const head = new THREE.Mesh(
        arrow,
        new THREE.MeshBasicMaterial({
          color: BEACON_RED,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
        }),
      );
      head.position.x = 1.4;
      head.renderOrder = 11;
      arrows.add(head);
      arrows.position.set(x, y, z + 0.35);
      arrows.visible = false;

      this.group.add(...halos, pool, arrows);
      const pole: Pole = {
        id,
        lamp: !!heads.length,
        x,
        y,
        z,
        height,
        halo,
        halos,
        collarRingMat,
        topRing,
        topGlow,
        rescueBeam,
        pool,
        arrow: arrows,
        level: 0,
      };
      this.lit.push(pole);
      if (id) this.poles.set(id, pole);
    };

    for (const { properties: p } of features)
      add(p.pole_id, fromEN(p.e, p.n), p.height_m, lamps.find((l) => l.pole_id === p.pole_id));
    for (const l of lamps) if (!l.pole_id) add('', [0, 0], 0, l);
    twin.local.add(this.group);

    // Active neon-red collars illuminate the actual Keskustori Gaussian splats!
    for (let i = 0; i < 16; i++) {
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

  mounts(): Pole[] {
    return [...this.poles.values()].filter((p) => !NO_POLE.has(p.id));
  }

  set(state: LiveState): void {
    this.commands = new Map(state.light_commands.map((c) => [c.pole_id, c]));
    this.step = new Map(
      state.active_incidents.flatMap((i) => (i.guided_route?.pole_ids ?? []).map((id, k) => [id, k] as const)),
    );
  }

  point(next: Map<string, XY>): void {
    for (const p of this.poles.values()) {
      const to = next.get(p.id);
      p.arrow.visible = !!to;
      if (to) p.arrow.rotation.z = Math.atan2(to[1] - p.y, to[0] - p.x);
    }
  }

  private animate(dt: number, t: number): void {
    let spot = 0;
    const dark = this.twin.night;
    for (const p of this.lit) {
      const c = this.commands.get(p.id);
      let want = c && c.mode !== 'off' ? c.brightness / 100 : 0;
      if (c?.mode === 'pulse_guide') {
        // Sequential neon-red chase wave traveling pole-to-pole toward the open Warm Place!
        const hz = Math.min(c.pulse_hz ?? 1, 2);
        want *= 0.35 + 0.65 * Math.max(0, Math.sin(2 * Math.PI * (t * hz - (this.step.get(p.id) ?? 0) * 0.22))) ** 2;
      }
      p.level += (want - p.level) * Math.min(1, dt * 10);
      const on = p.level > 0.01;
      const colour = c?.color === 'neutral_white' ? WHITE : BEACON_RED;

      // Ordinary top streetlamp stays calm neutral warm-white
      const usual = p.lamp ? dark : 0;
      p.halo.color.copy(LAMP);
      p.halo.opacity = 0.72 * usual;
      for (const s of p.halos) {
        s.visible = p.halo.opacity > 0.02;
        s.scale.setScalar(1.3);
      }

      // Animate the actual 3D Yövahti Wrap-Around Collar Unit + Top-Down Optical Beacon!
      const steadyLocked = c?.mode === 'steady' && on;
      if (p.collarRingMat && p.topRing && p.topGlow) {
        p.collarRingMat.color.copy(BEACON_IDLE).lerp(BEACON_HOT, p.level);
        p.topRing.material.color.copy(colour);
        p.topRing.material.opacity = on ? 0.42 + 0.55 * p.level : 0.12 * dark;
        p.topRing.scale.setScalar(on ? 1.0 + 0.18 * p.level : 0.92);
        p.topGlow.material.color.copy(colour);
        p.topGlow.material.opacity = on ? 0.34 + 0.52 * p.level : 0.08 * dark;
        p.topGlow.scale.setScalar(on ? 2.0 + 2.6 * p.level : 1.15);
      }
      if (p.rescueBeam) {
        p.rescueBeam.visible = steadyLocked;
        if (steadyLocked) {
          p.rescueBeam.material.color.copy(colour);
          p.rescueBeam.material.opacity = 0.11 + 0.05 * Math.sin(t * 2.4);
        }
      }

      // Vivid neon-red ground pool + directional arrow
      p.pool.material.color.copy(on ? colour : LAMP);
      p.pool.material.opacity = on ? 0.65 * p.level : 0.14 * usual;
      p.pool.visible = p.pool.material.opacity > 0.01;
      (p.arrow.children[0] as THREE.Mesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>).material.opacity =
        0.45 + 0.55 * p.level;

      // Cast real neon-red lighting onto the Keskustori Gaussian splats around active poles!
      if (on && spot < this.spots.length) {
        const s = this.spots[spot++];
        s.position.set(p.x, p.y, p.z + 2.2);
        s.radius = 7.5;
        s.color.copy(colour).multiplyScalar(0.32 * p.level);
      }
    }
    for (; spot < this.spots.length; spot++) {
      this.spots[spot].radius = 0;
      this.spots[spot].color.setRGB(0, 0, 0);
    }
  }
}
