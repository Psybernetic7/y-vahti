// One marker per Incident: a plain figure, never a likeness, coloured by Stage.
import * as THREE from 'three';
import type { Incident, Stage } from './api';
import { fromLonLat, groundZ } from './geo';
import type { Twin } from './twin';

/**
 * What the colours of a person mean. The number on the label is the Freeze-Risk Score.
 * - Yellow, Check-in: the lamp above brightens and a speaker asks if they are okay.
 * - Red, Patrol Alert: the Operator is asked to send a Patrol.
 * - Light blue, Normal: nothing to do. Not seen in practice, because the backend sends only people above Normal.
 * The cards and labels use the same colours: --ice, --amber and --red in style.css. Lamps: see lights.ts.
 */
export const STAGE_COLOUR: Record<Stage, number> = { NORMAL: 0x6fd3ee, CHECK_IN: 0xffc24a, PATROL_ALERT: 0xff5a4f };

type Marker = { root: THREE.Group; body: THREE.Mesh; ring: THREE.Mesh; material: THREE.MeshBasicMaterial; label: HTMLElement; to: THREE.Vector3 };

export class Tracks {
  private readonly markers = new Map<string, Marker>();
  private readonly body = new THREE.CapsuleGeometry(0.32, 1.1, 6, 14).rotateX(Math.PI / 2);
  private readonly ring = new THREE.RingGeometry(1.3, 1.6, 48);

  constructor(private readonly twin: Twin, private readonly labels: HTMLElement) {
    twin.onFrame((dt, t) => this.animate(dt, t));
  }

  set(incidents: Incident[], voices: { pole_id: string; message: string }[]): void {
    const seen = new Set(incidents.map((i) => i.track_id));
    for (const [id, m] of this.markers)
      if (!seen.has(id)) {
        m.root.removeFromParent();
        m.label.remove();
        m.material.dispose();
        this.markers.delete(id);
      }
    for (const i of incidents) {
      const [x, y] = fromLonLat(i.lon, i.lat);
      const at = new THREE.Vector3(x, y, groundZ(x, y));
      const m = this.markers.get(i.track_id) ?? this.add(i.track_id, at);
      m.to.copy(at);
      m.material.color.setHex(STAGE_COLOUR[i.stage]);
      const lying = i.posture === 'lying';
      m.body.rotation.x = lying ? Math.PI / 2 : 0;
      m.body.scale.z = i.posture === 'sitting' ? 0.6 : 1;
      m.body.position.z = lying ? 0.35 : i.posture === 'sitting' ? 0.55 : 0.9;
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
    const material = new THREE.MeshBasicMaterial({ transparent: true, fog: false });
    const root = new THREE.Group();
    const body = new THREE.Mesh(this.body, material);
    const ring = new THREE.Mesh(this.ring, material);
    ring.position.z = 0.25;
    // Drawn after the scan so a person is never lost in it
    body.renderOrder = ring.renderOrder = 20;
    material.depthTest = false;
    root.add(body, ring);
    root.position.copy(at);
    this.twin.local.add(root);
    const label = document.createElement('div');
    label.className = 'track-label';
    label.innerHTML = '<q hidden></q><b></b>';
    this.labels.append(label);
    const m = { root, body, ring, material, label, to: at.clone() };
    this.markers.set(id, m);
    return m;
  }

  private animate(dt: number, t: number): void {
    for (const m of this.markers.values()) {
      m.root.position.lerp(m.to, Math.min(1, dt * 4));
      m.ring.scale.setScalar(1 + 0.15 * Math.sin(t * 3));
      const p = m.root.position;
      this.twin.pin(m.label, p.x, p.y, p.z + 2.4);
    }
  }
}
