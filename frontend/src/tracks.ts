// Articulated, shivering 3D winter pedestrian figure per active Incident (Z-up scan coordinates).
import * as THREE from 'three';
import type { Incident, Stage } from './api';
import { fromLonLat, groundZ } from './geo';
import type { Twin } from './twin';

export const STAGE_COLOUR: Record<Stage, number> = {
  NORMAL: 0xf2f2f4,
  CHECK_IN: 0xd49b38,
  PATROL_ALERT: 0xff2442,
};

type Marker = {
  root: THREE.Group;
  figure: THREE.Group;
  upperBody: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  collarMat: THREE.MeshBasicMaterial;
  coatMat: THREE.MeshStandardMaterial;
  label: HTMLElement;
  to: THREE.Vector3;
  heading: number;
  walkPhase: number;
  shiverSeed: number;
  posture: Incident['posture'];
  stage: Stage;
  risk: number;
};

export class Tracks {
  private readonly markers = new Map<string, Marker>();
  // Shared low-poly human geometries (Z-up: height along +Z, forward along +X)
  private readonly torsoGeo = new THREE.CylinderGeometry(0.18, 0.24, 0.68, 12).rotateX(Math.PI / 2).scale(0.78, 1.0, 1.0);
  private readonly collarGeo = new THREE.TorusGeometry(0.18, 0.036, 8, 22);
  private readonly headGeo = new THREE.SphereGeometry(0.135, 12, 10);
  private readonly beanieGeo = new THREE.SphereGeometry(0.145, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58).rotateX(Math.PI / 2);
  private readonly armGeo = new THREE.CylinderGeometry(0.064, 0.052, 0.56, 10).rotateX(Math.PI / 2);
  private readonly handGeo = new THREE.SphereGeometry(0.052, 8, 8);
  private readonly legGeo = new THREE.CylinderGeometry(0.076, 0.062, 0.78, 10).rotateX(Math.PI / 2);
  private readonly bootGeo = new THREE.BoxGeometry(0.22, 0.11, 0.1);
  private readonly ringGeo = new THREE.RingGeometry(0.72, 0.84, 48);

  // Shared non-stage materials
  private readonly skinMat = new THREE.MeshStandardMaterial({
    color: 0xd6b39c,
    emissive: 0x3a261c,
    emissiveIntensity: 0.45,
    roughness: 0.8,
  });
  private readonly beanieMat = new THREE.MeshStandardMaterial({
    color: 0x1a1c22,
    emissive: 0x15171e,
    emissiveIntensity: 0.35,
    roughness: 0.9,
  });
  private readonly trousersMat = new THREE.MeshStandardMaterial({
    color: 0x1e222b,
    emissive: 0x10131a,
    emissiveIntensity: 0.4,
    roughness: 0.85,
  });
  private readonly bootMat = new THREE.MeshStandardMaterial({
    color: 0x101115,
    roughness: 0.7,
  });

  onSelect: (trackId: string) => void = () => {};

  constructor(private readonly twin: Twin, private readonly labels: HTMLElement) {
    twin.onFrame((dt, t) => this.animate(dt, t));
  }

  set(incidents: Incident[], voices: { pole_id: string; message: string }[]): void {
    const seen = new Set(incidents.map((i) => i.track_id));
    for (const [id, m] of this.markers) {
      if (!seen.has(id)) {
        m.root.removeFromParent();
        m.label.remove();
        m.collarMat.dispose();
        m.coatMat.dispose();
        m.ring.material.dispose();
        this.markers.delete(id);
      }
    }
    for (const i of incidents) {
      const [x, y] = fromLonLat(i.lon, i.lat);
      const at = new THREE.Vector3(x, y, groundZ(x, y));
      const m = this.markers.get(i.track_id) ?? this.add(i.track_id, at);
      m.to.copy(at);
      m.posture = i.posture;
      m.stage = i.stage;
      m.risk = i.freeze_risk_score;

      const stageHex = STAGE_COLOUR[i.stage];
      m.collarMat.color.setHex(stageHex);
      m.ring.material.color.setHex(stageHex);
      m.coatMat.emissive.setHex(stageHex);
      m.coatMat.emissiveIntensity = i.stage === 'PATROL_ALERT' ? 0.24 : 0.14;

      m.label.dataset.stage = i.stage;
      m.label.querySelector('b')!.textContent = String(Math.round(i.freeze_risk_score));
      const voice = voices.find((v) => v.pole_id === i.nearest_pole_id);
      if (voice) {
        const bubble = m.label.querySelector('q')!;
        bubble.textContent = voice.message;
        bubble.hidden = false;
        setTimeout(() => (bubble.hidden = true), 8000);
      }
    }
  }

  position(id: string): THREE.Vector3 | null {
    const m = this.markers.get(id);
    return m ? this.twin.world(m.to.x, m.to.y, m.to.z) : null;
  }

  private add(id: string, at: THREE.Vector3): Marker {
    const root = new THREE.Group();
    root.position.copy(at);

    const coatMat = new THREE.MeshStandardMaterial({
      color: 0x2b303a,
      emissive: STAGE_COLOUR.CHECK_IN,
      emissiveIntensity: 0.14,
      roughness: 0.72,
      metalness: 0.08,
    });
    const collarMat = new THREE.MeshBasicMaterial({ color: STAGE_COLOUR.CHECK_IN, fog: false });

    const figure = new THREE.Group();
    // Slight architectural scale (1.12x) so the human silhouette reads cleanly from aerial view
    figure.scale.setScalar(1.12);

    // Legs pivoted at hip height (z = 0.86)
    const makeLeg = (sideY: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(0, sideY, 0.86);
      const leg = new THREE.Mesh(this.legGeo, this.trousersMat);
      leg.position.z = -0.39;
      const boot = new THREE.Mesh(this.bootGeo, this.bootMat);
      boot.position.set(0.04, 0, -0.78);
      leg.renderOrder = boot.renderOrder = 22;
      pivot.add(leg, boot);
      return pivot;
    };
    const leftLeg = makeLeg(0.105);
    const rightLeg = makeLeg(-0.105);

    // Upper body pivoted at waist (z = 0.86) for hunching and shivering
    const upperBody = new THREE.Group();
    upperBody.position.set(0, 0, 0.86);

    const torso = new THREE.Mesh(this.torsoGeo, coatMat);
    torso.position.z = 0.34;
    const collar = new THREE.Mesh(this.collarGeo, collarMat);
    collar.position.z = 0.66;
    const head = new THREE.Mesh(this.headGeo, this.skinMat);
    head.position.set(0.02, 0, 0.82);
    const beanie = new THREE.Mesh(this.beanieGeo, this.beanieMat);
    beanie.position.set(0.015, 0, 0.85);
    torso.renderOrder = collar.renderOrder = head.renderOrder = beanie.renderOrder = 22;

    const makeArm = (sideY: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.01, sideY, 0.60);
      const sleeve = new THREE.Mesh(this.armGeo, coatMat);
      sleeve.position.z = -0.27;
      const hand = new THREE.Mesh(this.handGeo, this.beanieMat);
      hand.position.z = -0.56;
      sleeve.renderOrder = hand.renderOrder = 22;
      pivot.add(sleeve, hand);
      return pivot;
    };
    const leftArm = makeArm(0.245);
    const rightArm = makeArm(-0.245);

    upperBody.add(torso, collar, head, beanie, leftArm, rightArm);
    figure.add(leftLeg, rightLeg, upperBody);

    // Thin architectural locator ring on the snow
    const ringMat = new THREE.MeshBasicMaterial({
      color: STAGE_COLOUR.CHECK_IN,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.position.z = 0.14;
    ring.renderOrder = 21;

    root.add(figure, ring);
    this.twin.local.add(root);

    const label = document.createElement('div');
    label.className = 'track-label';
    label.innerHTML = '<q hidden></q><span><i class="stage-dot"></i><b></b></span>';
    label.onclick = () => this.onSelect(id);
    this.labels.append(label);

    const m: Marker = {
      root,
      figure,
      upperBody,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      ring,
      collarMat,
      coatMat,
      label,
      to: at.clone(),
      heading: 0,
      walkPhase: 0,
      shiverSeed: Math.random() * 100,
      posture: 'walking',
      stage: 'CHECK_IN',
      risk: 48,
    };
    this.markers.set(id, m);
    return m;
  }

  private animate(dt: number, t: number): void {
    for (const m of this.markers.values()) {
      const prevX = m.root.position.x;
      const prevY = m.root.position.y;
      m.root.position.lerp(m.to, Math.min(1, dt * 4.5));

      const vx = dt > 1e-4 ? (m.root.position.x - prevX) / dt : 0;
      const vy = dt > 1e-4 ? (m.root.position.y - prevY) / dt : 0;
      const speed = Math.hypot(vx, vy);

      // Smoothly turn the human to face their actual walking direction
      if (speed > 0.12 && m.posture !== 'lying') {
        const targetHeading = Math.atan2(vy, vx);
        let diff = targetHeading - m.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        m.heading += diff * Math.min(1, dt * 8);
      }

      // High-frequency winter cold shiver proportional to freeze risk
      const riskFactor = 0.45 + 0.55 * Math.min(1, m.risk / 100);
      const shiver =
        (Math.sin(t * 32 + m.shiverSeed) + 0.45 * Math.sin(t * 49 + m.shiverSeed * 1.7)) * 0.048 * riskFactor;

      if (m.posture === 'lying') {
        // Collapsed on the snow in a curled/side posture with shallow cold tremor
        m.figure.rotation.set(Math.PI / 2, 0, m.heading);
        m.figure.position.set(0, 0, 0.22);
        const breath = Math.sin(t * 1.9 + m.shiverSeed) * 0.03;
        m.upperBody.rotation.set(shiver * 0.45, 0.16 + breath, shiver * 0.35);
        m.leftArm.rotation.set(0.55, -0.75 + shiver * 0.5, 0);
        m.rightArm.rotation.set(-0.45, -0.65 - shiver * 0.5, 0);
        m.leftLeg.rotation.set(0, -0.45, 0);
        m.rightLeg.rotation.set(0, -0.65, 0);
      } else if (m.posture === 'sitting') {
        // Sitting huddled against the cold, visibly shivering
        m.figure.rotation.set(0, 0, m.heading);
        m.figure.position.set(0, 0, -0.34);
        m.upperBody.rotation.set(shiver * 0.8, 0.34 + Math.abs(shiver) * 0.3, shiver);
        m.leftArm.rotation.set(0.45, -0.82 + shiver, 0);
        m.rightArm.rotation.set(-0.45, -0.82 - shiver, 0);
        m.leftLeg.rotation.set(0, -1.32, 0);
        m.rightLeg.rotation.set(0, -1.32, 0);
      } else {
        // Walking or standing in deep cold: animated stride + hunched shivering arms
        m.figure.rotation.set(0, 0, m.heading);
        const strideAmp = Math.min(0.55, speed * 0.34);
        if (speed > 0.12) {
          m.walkPhase += dt * Math.min(speed * 4.4, 9.5);
        }
        const stride = Math.sin(m.walkPhase) * strideAmp;
        const bob = Math.abs(Math.sin(m.walkPhase)) * 0.045 * Math.min(1, speed);

        m.figure.position.set(0, 0, 0.06 + bob);
        // Hunched shoulders + cold shiver tremor
        m.upperBody.rotation.set(shiver * 0.7, 0.18 + (speed < 0.2 ? 0.1 : 0), shiver * 0.9);
        // Arms clutched partly inward against the wind while swinging slightly with stride
        m.leftArm.rotation.set(0.32, -0.42 - stride * 0.45 + shiver, 0);
        m.rightArm.rotation.set(-0.32, -0.42 + stride * 0.45 - shiver, 0);
        m.leftLeg.rotation.set(0, stride, 0);
        m.rightLeg.rotation.set(0, -stride, 0);
      }

      // Calm locator ring (steady subtle pulse only for Patrol Alert)
      if (m.stage === 'PATROL_ALERT') {
        m.ring.scale.setScalar(1 + 0.12 * Math.sin(t * 2.8));
        m.ring.material.opacity = 0.65 + 0.3 * Math.abs(Math.sin(t * 2.8));
      } else {
        m.ring.scale.setScalar(1.0);
        m.ring.material.opacity = 0.58;
      }

      const p = m.root.position;
      this.twin.pin(m.label, p.x, p.y, p.z + (m.posture === 'lying' ? 1.45 : 2.35));
    }
  }
}
