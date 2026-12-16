// Physical 3D Finnish Emergency Fleet (POLIISI patrol van & 112 Ambulance) driving Keskustori streets at 60 FPS.
import * as THREE from 'three';
import { clearTrack, decide, type Incident } from './api';
import { fromLonLat, groundZ, type XY } from './geo';
import type { Twin } from './twin';

export type VehicleKind = 'police' | 'ambulance';
export type VehiclePhase = 'en_route' | 'assessing' | 'waiting_ambulance' | 'loading' | 'departing';

export type IncidentDispatchInfo = {
  autoCountdownS: number | null; // 22..0s before automatic Police Patrol dispatch
  policeStatus: VehiclePhase | null;
  policeEtaS: number | null;
  ambulanceStatus: VehiclePhase | null;
  ambulanceEtaS: number | null;
  triageNote: string | null;
  dispatched: boolean;
};

// Keskustori obstacle-free emergency street graph in scan-local (x, y) metres
// Verified against geodata/buildings.geojson and geodata/market-2026.json (Market X: 8..96, Y: 6..51)
type RoadNode = { id: string; x: number; y: number; entry?: boolean };
const ROAD_NODES: RoadNode[] = [
  // Hämeenkatu main east-west avenue (south side of Keskustori)
  { id: 'h_west_far', x: -128, y: -20, entry: true },
  { id: 'h_west', x: -52, y: -18 },
  { id: 'h_sw', x: 2, y: -15 },
  { id: 'h_mid', x: 52, y: -13 },
  { id: 'h_se', x: 104, y: -10 },
  { id: 'h_east_far', x: 168, y: -8, entry: true },

  // West perimeter lane (between Raatihuone/buildings and Christmas market)
  { id: 'w_mid', x: 2, y: 24 },
  { id: 'w_nw', x: 2, y: 60 },

  // North edge of Christmas market (open plaza strip)
  { id: 'm_north', x: 52, y: 60 },

  // East perimeter lane (between Christmas market & east buildings)
  { id: 'e_mid', x: 104, y: 24 },
  { id: 'e_ne', x: 104, y: 60 },
  { id: 'e_upper', x: 104, y: 118 },
  { id: 'e_top', x: 104, y: 170 },

  // West/north plaza around Vanha Kirkko
  { id: 'n_west', x: 22, y: 118 },
  { id: 'n_top_w', x: 22, y: 170 },
  { id: 'n_east_far', x: 162, y: 172, entry: true },
];

const ROAD_EDGES: [string, string][] = [
  ['h_west_far', 'h_west'],
  ['h_west', 'h_sw'],
  ['h_sw', 'h_mid'],
  ['h_mid', 'h_se'],
  ['h_se', 'h_east_far'],
  ['h_sw', 'w_mid'],
  ['w_mid', 'w_nw'],
  ['w_nw', 'm_north'],
  ['m_north', 'e_ne'],
  ['h_se', 'e_mid'],
  ['e_mid', 'e_ne'],
  ['e_ne', 'e_upper'],
  ['e_upper', 'e_top'],
  ['e_top', 'n_east_far'],
  ['w_nw', 'n_west'],
  ['n_west', 'n_top_w'],
  ['n_top_w', 'e_top'],
];

const NODE_BY_ID = new Map(ROAD_NODES.map((n) => [n.id, n]));
const ADJ = new Map<string, { id: string; dist: number }[]>();
for (const n of ROAD_NODES) ADJ.set(n.id, []);
for (const [a, b] of ROAD_EDGES) {
  const na = NODE_BY_ID.get(a)!;
  const nb = NODE_BY_ID.get(b)!;
  const d = Math.hypot(nb.x - na.x, nb.y - na.y);
  ADJ.get(a)!.push({ id: b, dist: d });
  ADJ.get(b)!.push({ id: a, dist: d });
}

function shortestRoadPath(fromId: string, toId: string): XY[] {
  const dist = new Map<string, number>([[fromId, 0]]);
  const prev = new Map<string, string>();
  const unvisited = new Set(ROAD_NODES.map((n) => n.id));
  while (unvisited.size) {
    let cur: string | null = null;
    let best = Infinity;
    for (const id of unvisited) {
      const d = dist.get(id) ?? Infinity;
      if (d < best) {
        best = d;
        cur = id;
      }
    }
    if (!cur || cur === toId || !isFinite(best)) break;
    unvisited.delete(cur);
    for (const edge of ADJ.get(cur)!) {
      if (!unvisited.has(edge.id)) continue;
      const alt = best + edge.dist;
      if (alt < (dist.get(edge.id) ?? Infinity)) {
        dist.set(edge.id, alt);
        prev.set(edge.id, cur);
      }
    }
  }
  const chain: string[] = [];
  let p: string | undefined = toId;
  while (p) {
    chain.push(p);
    if (p === fromId) break;
    p = prev.get(p);
  }
  chain.reverse();
  return chain.map((id) => {
    const n = NODE_BY_ID.get(id)!;
    return [n.x, n.y] as XY;
  });
}

function nearestRoadNode(x: number, y: number, allowEntry = false): RoadNode {
  let best = ROAD_NODES[2];
  let bestD = Infinity;
  for (const n of ROAD_NODES) {
    if (!allowEntry && n.entry) continue;
    const d = Math.hypot(n.x - x, n.y - y);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return best;
}

function buildApproachPath(target: XY, preferOppositeOf?: string): { entryId: string; path: XY[]; stopPoint: XY } {
  const access = nearestRoadNode(target[0], target[1], false);
  const entries = ROAD_NODES.filter((n) => n.entry && n.id !== preferOppositeOf);
  const entry = entries.sort(
    (a, b) => Math.hypot(a.x - access.x, a.y - access.y) - Math.hypot(b.x - access.x, b.y - access.y),
  )[0];
  const road = shortestRoadPath(entry.id, access.id);

  // Stop 3.8 m short of the collapsed person along the approach vector so the vehicle parks neatly beside them
  const last = road[road.length - 1];
  const dx = target[0] - last[0];
  const dy = target[1] - last[1];
  const d = Math.hypot(dx, dy);
  const stopPoint: XY =
    d > 4.2
      ? [target[0] - (dx / d) * 3.8, target[1] - (dy / d) * 3.8]
      : [target[0] + 3.8, target[1] - 1.2];

  const path = [...road, stopPoint];
  return { entryId: entry.id, path, stopPoint };
}

function buildExitPath(from: XY, exitEntryId: string): XY[] {
  const access = nearestRoadNode(from[0], from[1], false);
  const road = shortestRoadPath(access.id, exitEntryId);
  return [from, ...road];
}

function roofLabelTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 96);
  g.fillStyle = fg;
  g.font = '700 44px "Segoe UI", system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function strobeGlowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.32, 'rgba(255,255,255,0.45)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

type VehicleMeshRig = {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  leftStrobe: THREE.MeshBasicMaterial;
  rightStrobe: THREE.MeshBasicMaterial;
  leftGlow: THREE.SpriteMaterial;
  rightGlow: THREE.SpriteMaterial;
  groundFlash: THREE.MeshBasicMaterial;
  label: HTMLElement;
};

type ActiveVehicle = {
  id: string;
  kind: VehicleKind;
  trackId: string;
  entryId: string;
  phase: VehiclePhase;
  phaseTimer: number;
  waypoints: XY[];
  x: number;
  y: number;
  heading: number;
  speed: number;
  maxSpeed: number;
  rig: VehicleMeshRig;
  criticalCase: boolean;
  triageNote: string | null;
};

type TrackAlertState = {
  trackId: string;
  firstSeenWallMs: number;
  targetXY: XY;
  windChillC: number;
  autoTriggered: boolean;
  triageNote: string | null;
};

const AUTO_PATROL_DELAY_S = 22;
const BLUE_STROBE = new THREE.Color(0x1f88ff);
const RED_STROBE = new THREE.Color(0xff2442);
const WHITE_STROBE = new THREE.Color(0xeef6ff);
const STROBE_DIM = new THREE.Color(0x142033);

export class ResponseFleet {
  readonly group = new THREE.Group();
  private readonly vehicles = new Map<string, ActiveVehicle>();
  private readonly alerts = new Map<string, TrackAlertState>();
  private readonly completedTracks = new Set<string>();
  private readonly glowTex = strobeGlowTexture();
  private readonly policeRoofTex = roofLabelTexture('POLIISI', '#172a4a', '#ffffff');
  private readonly ambRoofTex = roofLabelTexture('112', '#e4dc22', '#101216');
  private readonly groundDiscGeo = new THREE.CircleGeometry(1, 32);
  private seq = 0;

  onDispatchError: (msg: string) => void = () => {};

  constructor(private readonly twin: Twin, private readonly labels: HTMLElement) {
    twin.local.add(this.group);
    twin.onFrame((dt, t) => this.animate(dt, t));
  }

  /** True once a track has been picked up or released so HUD & fleet ignore stale in-flight ticks. */
  isCompleted(trackId: string): boolean {
    return this.completedTracks.has(trackId);
  }

  /** Sync active incidents from LiveState every second: tracks 22s auto-patrol countdown & positions. */
  syncIncidents(incidents: Incident[], auto112: boolean): void {
    const nowMs = performance.now();
    const activeIds = new Set(incidents.map((i) => i.track_id));

    for (const [tid] of this.alerts) {
      if (!activeIds.has(tid) || this.completedTracks.has(tid)) {
        this.alerts.delete(tid);
      }
    }

    // If a track vanished (cleared/dismissed/rescued), send any non-departing vehicles home immediately!
    for (const v of this.vehicles.values()) {
      if (v.phase !== 'departing' && (!activeIds.has(v.trackId) || this.completedTracks.has(v.trackId))) {
        this.beginDeparture(v);
      }
    }

    for (const i of incidents) {
      if (this.completedTracks.has(i.track_id)) continue;
      if (i.stage !== 'PATROL_ALERT' || i.concern !== 'IMMOBILE') continue;
      const xy = fromLonLat(i.lon, i.lat);
      let state = this.alerts.get(i.track_id);
      if (!state) {
        state = {
          trackId: i.track_id,
          firstSeenWallMs: nowMs,
          targetXY: xy,
          windChillC: i.local_wind_chill_c ?? -22,
          autoTriggered: false,
          triageNote: null,
        };
        this.alerts.set(i.track_id, state);
      } else {
        state.targetXY = xy;
        if (i.local_wind_chill_c !== null) state.windChillC = i.local_wind_chill_c;
      }

      const hasAnyVehicle = this.hasVehicleFor(i.track_id);
      if (hasAnyVehicle) continue;

      // If operator turned on "Auto-call 112 if unresponsive", immediately send a 112 Ambulance
      if (auto112 && !state.autoTriggered) {
        state.autoTriggered = true;
        this.dispatchAmbulance(i.track_id, true);
        continue;
      }

      // If already confirmed via external/backend action without a vehicle yet, send Police Patrol
      if (i.patrol_requested && !state.autoTriggered) {
        state.autoTriggered = true;
        this.dispatchPolice(i.track_id, false);
        continue;
      }

      // 22-second unresponsive countdown -> automatically dispatches Police Patrol!
      const elapsedS = (nowMs - state.firstSeenWallMs) / 1000;
      if (elapsedS >= AUTO_PATROL_DELAY_S && !state.autoTriggered) {
        state.autoTriggered = true;
        state.triageNote = 'No operator response (22s) · auto-dispatched police';
        this.dispatchPolice(i.track_id, true);
      }
    }
  }

  /** Operator or auto-timer dispatches a Finnish Police Patrol Van (`POLIISI`). */
  dispatchPolice(trackId: string, confirmBackend = true): void {
    if (this.completedTracks.has(trackId)) return;
    const alert = this.alerts.get(trackId);
    if (!alert) return;
    if (this.getVehicle(trackId, 'police')) return;

    alert.autoTriggered = true;
    if (confirmBackend) {
      decide(trackId, 'confirm').catch((e: Error) => this.onDispatchError(e.message));
    }

    const { entryId, path } = buildApproachPath(alert.targetXY);
    const start = path[0];
    const next = path[1] ?? alert.targetXY;
    const heading = Math.atan2(next[1] - start[1], next[0] - start[0]);
    const rig = this.createVehicleRig('police');
    rig.root.position.set(start[0], start[1], groundZ(start[0], start[1]));
    rig.root.rotation.z = heading;
    this.group.add(rig.root);

    // Extreme wind chill (<= -24.0 C, e.g. exposed north plaza or cold snap) = critical -> police evacuate immediately!
    // Moderate/center square (-23 C and warmer) = police stabilize on scene and radio a 112 ambulance!
    const criticalCase = alert.windChillC <= -24.0;

    const id = `pol_${++this.seq}`;
    this.vehicles.set(id, {
      id,
      kind: 'police',
      trackId,
      entryId,
      phase: 'en_route',
      phaseTimer: 0,
      waypoints: path.slice(1),
      x: start[0],
      y: start[1],
      heading,
      speed: 8.5,
      maxSpeed: 12.5,
      rig,
      criticalCase,
      triageNote: alert.triageNote,
    });
  }

  /** Operator clicks `Call 112` (or Police radio for medical transport) -> sends physical 112 Ambulance directly. */
  dispatchAmbulance(trackId: string, confirmBackend = true, preferOppositeOf?: string): void {
    if (this.completedTracks.has(trackId)) return;
    const alert = this.alerts.get(trackId);
    if (!alert) return;
    if (this.getVehicle(trackId, 'ambulance')) return;

    alert.autoTriggered = true;
    if (confirmBackend) {
      decide(trackId, 'confirm').catch((e: Error) => this.onDispatchError(e.message));
    }

    const police = this.getVehicle(trackId, 'police');
    if (police && police.phase === 'assessing') {
      police.phase = 'waiting_ambulance';
      police.triageNote = 'Police holding scene · 112 ambulance dispatched';
    }
    const opp = preferOppositeOf ?? police?.entryId;
    const { entryId, path } = buildApproachPath(alert.targetXY, opp);
    // Offset ambulance stop slightly if Police Van is already parked beside the person
    if (police && path.length > 0) {
      const stop = path[path.length - 1];
      const dx = stop[0] - police.x;
      const dy = stop[1] - police.y;
      if (Math.hypot(dx, dy) < 5.0) {
        path[path.length - 1] = [alert.targetXY[0] - 3.6, alert.targetXY[1] - 3.2];
      }
    }

    const start = path[0];
    const next = path[1] ?? alert.targetXY;
    const heading = Math.atan2(next[1] - start[1], next[0] - start[0]);
    const rig = this.createVehicleRig('ambulance');
    rig.root.position.set(start[0], start[1], groundZ(start[0], start[1]));
    rig.root.rotation.z = heading;
    this.group.add(rig.root);

    const id = `amb_${++this.seq}`;
    this.vehicles.set(id, {
      id,
      kind: 'ambulance',
      trackId,
      entryId,
      phase: 'en_route',
      phaseTimer: 0,
      waypoints: path.slice(1),
      x: start[0],
      y: start[1],
      heading,
      speed: 9.0,
      maxSpeed: 13.5,
      rig,
      criticalCase: false,
      triageNote: null,
    });
  }

  /** Manual force-clear fallback: immediately depart any vehicles assigned to this track. */
  releaseTrack(trackId: string): void {
    this.completedTracks.add(trackId);
    this.alerts.delete(trackId);
    for (const v of this.vehicles.values()) {
      if (v.trackId === trackId && v.phase !== 'departing') {
        this.beginDeparture(v);
      }
    }
  }

  /** Clear all vehicles and countdowns on Demo Reset. */
  reset(): void {
    this.alerts.clear();
    this.completedTracks.clear();
    for (const v of this.vehicles.values()) {
      this.disposeVehicle(v);
    }
    this.vehicles.clear();
  }

  /** Live dispatch telemetry for the Operator Rescue HUD card. */
  statusFor(trackId: string): IncidentDispatchInfo {
    const alert = this.alerts.get(trackId);
    const police = this.getVehicle(trackId, 'police');
    const amb = this.getVehicle(trackId, 'ambulance');
    const dispatched = Boolean(police || amb || alert?.autoTriggered);

    let autoCountdownS: number | null = null;
    if (alert && !dispatched) {
      const rem = AUTO_PATROL_DELAY_S - (performance.now() - alert.firstSeenWallMs) / 1000;
      autoCountdownS = Math.max(0, Math.ceil(rem));
    }

    return {
      autoCountdownS,
      policeStatus: police?.phase ?? null,
      policeEtaS: police && police.phase === 'en_route' ? this.etaSeconds(police) : null,
      ambulanceStatus: amb?.phase ?? null,
      ambulanceEtaS: amb && amb.phase === 'en_route' ? this.etaSeconds(amb) : null,
      triageNote: amb?.triageNote ?? police?.triageNote ?? alert?.triageNote ?? null,
      dispatched,
    };
  }

  private hasVehicleFor(trackId: string): boolean {
    for (const v of this.vehicles.values()) {
      if (v.trackId === trackId && v.phase !== 'departing') return true;
    }
    return false;
  }

  private getVehicle(trackId: string, kind: VehicleKind): ActiveVehicle | undefined {
    for (const v of this.vehicles.values()) {
      if (v.trackId === trackId && v.kind === kind && v.phase !== 'departing') return v;
    }
    return undefined;
  }

  private etaSeconds(v: ActiveVehicle): number {
    let dist = 0;
    let cx = v.x;
    let cy = v.y;
    for (const [wx, wy] of v.waypoints) {
      dist += Math.hypot(wx - cx, wy - cy);
      cx = wx;
      cy = wy;
    }
    return Math.max(1, Math.ceil(dist / Math.max(v.maxSpeed * 0.85, 6)));
  }

  private beginDeparture(v: ActiveVehicle): void {
    v.phase = 'departing';
    v.phaseTimer = 0;
    const exitId = v.entryId === 'h_west_far' ? 'h_east_far' : 'h_west_far';
    v.waypoints = buildExitPath([v.x, v.y], exitId).slice(1);
  }

  private completePickup(trackId: string): void {
    if (this.completedTracks.has(trackId)) return;
    this.completedTracks.add(trackId);
    this.alerts.delete(trackId);
    // Clear the rescued person from the backend -> person disappears cleanly and pole beacon turns OFF!
    clearTrack(trackId).catch(() => {});
    for (const v of this.vehicles.values()) {
      if (v.trackId === trackId && v.phase !== 'departing') {
        this.beginDeparture(v);
      }
    }
  }

  private createVehicleRig(kind: VehicleKind): VehicleMeshRig {
    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();

    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 14);
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111216, roughness: 0.9 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x101824,
      roughness: 0.15,
      metalness: 0.7,
    });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff4d6, fog: false });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2442, fog: false });

    const leftStrobe = new THREE.MeshBasicMaterial({ color: BLUE_STROBE.clone(), fog: false });
    const rightStrobe = new THREE.MeshBasicMaterial({
      color: (kind === 'police' ? RED_STROBE : BLUE_STROBE).clone(),
      fog: false,
    });

    if (kind === 'police') {
      // Finnish Police Patrol Van (POLIISI — dark navy metallic + white belt + hi-vis yellow rear + roof sign)
      const navyMat = new THREE.MeshStandardMaterial({
        color: 0x172c52,
        emissive: 0x0b162a,
        emissiveIntensity: 0.5,
        roughness: 0.38,
        metalness: 0.35,
      });
      const whiteMat = new THREE.MeshStandardMaterial({
        color: 0xeef2f7,
        emissive: 0x262a30,
        emissiveIntensity: 0.35,
        roughness: 0.4,
      });
      const hiVisMat = new THREE.MeshBasicMaterial({ color: 0xdbe62e, fog: false });

      const chassis = new THREE.Mesh(new THREE.BoxGeometry(5.1, 2.05, 1.05), navyMat);
      chassis.position.set(0, 0, 0.88);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(5.14, 2.08, 0.24), whiteMat);
      stripe.position.set(0, 0, 0.92);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(3.6, 1.92, 0.85), navyMat);
      cabin.position.set(-0.45, 0, 1.72);
      const roofSign = new THREE.Mesh(
        new THREE.PlaneGeometry(2.7, 1.05),
        new THREE.MeshBasicMaterial({ map: this.policeRoofTex, fog: false }),
      );
      roofSign.position.set(-0.55, 0, 2.16);
      const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.78, 0.68), glassMat);
      windshield.position.set(1.42, 0, 1.68);
      windshield.rotation.y = 0.38;
      const rearHiVis = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.88, 0.52), hiVisMat);
      rearHiVis.position.set(-2.56, 0, 0.96);

      // Lightbar housing + dual strobes
      const barBase = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.42, 0.14), wheelMat);
      barBase.position.set(0.85, 0, 2.22);
      const barL = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.62, 0.16), leftStrobe);
      barL.position.set(0.85, 0.38, 2.24);
      const barR = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.62, 0.16), rightStrobe);
      barR.position.set(0.85, -0.38, 2.24);

      const hlL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.34, 0.2), headMat);
      hlL.position.set(2.55, 0.68, 0.84);
      const hlR = hlL.clone();
      hlR.position.y = -0.68;
      const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.28, 0.22), tailMat);
      tlL.position.set(-2.55, 0.72, 0.88);
      const tlR = tlL.clone();
      tlR.position.y = -0.72;

      bodyGroup.add(chassis, stripe, cabin, roofSign, windshield, rearHiVis, barBase, barL, barR, hlL, hlR, tlL, tlR);
      for (const [wx, wy] of [
        [1.55, 0.98],
        [1.55, -0.98],
        [-1.55, 0.98],
        [-1.55, -0.98],
      ]) {
        const w = new THREE.Mesh(wheelGeo, wheelMat);
        w.position.set(wx, wy, 0.36);
        bodyGroup.add(w);
      }
    } else {
      // Finnish 112 Ambulance (high-vis fluorescent yellow box + red Nordic rescue stripe + 112 roof marking)
      const yellowMat = new THREE.MeshStandardMaterial({
        color: 0xe6de24,
        emissive: 0x3b3806,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        metalness: 0.15,
      });
      const redStripeMat = new THREE.MeshBasicMaterial({ color: 0xdc1e38, fog: false });
      const greenAccentMat = new THREE.MeshBasicMaterial({ color: 0x149954, fog: false });

      const box = new THREE.Mesh(new THREE.BoxGeometry(3.95, 2.24, 1.98), yellowMat);
      box.position.set(-0.92, 0, 1.46);
      const redBand = new THREE.Mesh(new THREE.BoxGeometry(3.98, 2.27, 0.28), redStripeMat);
      redBand.position.set(-0.92, 0, 1.15);
      const greenBand = new THREE.Mesh(new THREE.BoxGeometry(3.98, 2.27, 0.14), greenAccentMat);
      greenBand.position.set(-0.92, 0, 0.92);

      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.95, 2.04, 1.45), yellowMat);
      cab.position.set(1.95, 0, 1.12);
      const hood = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.96, 0.84), yellowMat);
      hood.position.set(2.8, 0, 0.82);
      const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.84, 0.72), glassMat);
      windshield.position.set(2.55, 0, 1.56);
      windshield.rotation.y = 0.42;

      const roofSign = new THREE.Mesh(
        new THREE.PlaneGeometry(2.8, 1.15),
        new THREE.MeshBasicMaterial({ map: this.ambRoofTex, fog: false }),
      );
      roofSign.position.set(-0.95, 0, 2.47);

      // Front & rear ambulance LED strobes
      const barL = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.78, 0.18), leftStrobe);
      barL.position.set(1.15, 0.52, 2.52);
      const barR = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.78, 0.18), rightStrobe);
      barR.position.set(1.15, -0.52, 2.52);
      const rearL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.34, 0.18), rightStrobe);
      rearL.position.set(-2.9, 0.88, 2.38);
      const rearR = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.34, 0.18), leftStrobe);
      rearR.position.set(-2.9, -0.88, 2.38);

      const hlL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.36, 0.22), headMat);
      hlL.position.set(3.28, 0.7, 0.8);
      const hlR = hlL.clone();
      hlR.position.y = -0.7;
      const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.26, 0.36), tailMat);
      tlL.position.set(-2.9, 0.86, 0.92);
      const tlR = tlL.clone();
      tlR.position.y = -0.86;

      bodyGroup.add(
        box,
        redBand,
        greenBand,
        cab,
        hood,
        windshield,
        roofSign,
        barL,
        barR,
        rearL,
        rearR,
        hlL,
        hlR,
        tlL,
        tlR,
      );
      for (const [wx, wy] of [
        [2.2, 1.02],
        [2.2, -1.02],
        [-1.65, 1.08],
        [-1.65, -1.08],
      ]) {
        const w = new THREE.Mesh(wheelGeo, wheelMat);
        w.position.set(wx, wy, 0.36);
        bodyGroup.add(w);
      }
    }

    // Headlight snow pool ahead of vehicle
    const headCone = new THREE.Mesh(
      this.groundDiscGeo,
      new THREE.MeshBasicMaterial({
        map: this.glowTex,
        color: 0xfff2d6,
        transparent: true,
        opacity: 0.36,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    headCone.scale.set(6.5, 3.2, 1);
    headCone.position.set(5.4, 0, 0.16);
    headCone.renderOrder = 14;

    // Additive strobe light sprites on the lightbar (visible from top-down aerial camera!)
    const leftGlow = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: BLUE_STROBE.clone(),
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const rightGlow = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: (kind === 'police' ? RED_STROBE : BLUE_STROBE).clone(),
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const spriteZ = kind === 'police' ? 2.38 : 2.66;
    const spriteX = kind === 'police' ? 0.85 : 1.15;
    const sL = new THREE.Sprite(leftGlow);
    sL.position.set(spriteX, 0.45, spriteZ);
    sL.scale.setScalar(4.4);
    sL.renderOrder = 25;
    const sR = new THREE.Sprite(rightGlow);
    sR.position.set(spriteX, -0.45, spriteZ);
    sR.scale.setScalar(4.4);
    sR.renderOrder = 25;

    // Flashing blue/red emergency ground spill around vehicle
    const groundFlash = new THREE.MeshBasicMaterial({
      map: this.glowTex,
      color: BLUE_STROBE.clone(),
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const flashPool = new THREE.Mesh(this.groundDiscGeo, groundFlash);
    flashPool.scale.setScalar(8.5);
    flashPool.position.set(0, 0, 0.18);
    flashPool.renderOrder = 14;

    bodyGroup.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.renderOrder = 23;
    });
    root.add(bodyGroup, headCone, flashPool, sL, sR);

    const label = document.createElement('div');
    label.className = `vehicle-label ${kind}`;
    label.innerHTML = `<i class="v-dot"></i><b>${kind === 'police' ? 'POLIISI' : '112'}</b><small></small>`;
    this.labels.append(label);

    return { root, bodyGroup, leftStrobe, rightStrobe, leftGlow, rightGlow, groundFlash, label };
  }

  private disposeVehicle(v: ActiveVehicle): void {
    v.rig.root.removeFromParent();
    v.rig.label.remove();
    v.rig.leftStrobe.dispose();
    v.rig.rightStrobe.dispose();
    v.rig.leftGlow.dispose();
    v.rig.rightGlow.dispose();
    v.rig.groundFlash.dispose();
  }

  private animate(dt: number, t: number): void {
    const stepDt = Math.min(dt, 0.08);
    for (const [id, v] of [...this.vehicles.entries()]) {
      // 1. Emergency strobe flash pattern (classic Nordic double-burst alternating lightbar)
      const cycle = (t * 3.8 + (v.kind === 'ambulance' ? 0.5 : 0)) % 1;
      const leftOn = cycle < 0.18 || (cycle >= 0.26 && cycle < 0.44);
      const rightOn = (cycle >= 0.5 && cycle < 0.68) || (cycle >= 0.76 && cycle < 0.94);
      const rightCol = v.kind === 'police' ? RED_STROBE : WHITE_STROBE;

      v.rig.leftStrobe.color.copy(leftOn ? BLUE_STROBE : STROBE_DIM);
      v.rig.rightStrobe.color.copy(rightOn ? rightCol : STROBE_DIM);
      v.rig.leftGlow.opacity = leftOn ? 0.92 : 0.06;
      v.rig.rightGlow.opacity = rightOn ? 0.88 : 0.06;
      v.rig.groundFlash.color.copy(leftOn ? BLUE_STROBE : rightCol);
      v.rig.groundFlash.opacity = leftOn || rightOn ? 0.36 : 0.05;

      // 2. Drive along street waypoints when en_route or departing
      if (v.phase === 'en_route' || v.phase === 'departing') {
        if (v.waypoints.length > 0) {
          const [wx, wy] = v.waypoints[0];
          const dx = wx - v.x;
          const dy = wy - v.y;
          const d = Math.hypot(dx, dy);
          const isFinalStop = v.phase === 'en_route' && v.waypoints.length === 1;
          const targetSpeed = isFinalStop ? Math.max(2.6, Math.min(v.maxSpeed, d * 0.75)) : v.maxSpeed;
          v.speed += (targetSpeed - v.speed) * Math.min(1, stepDt * 3.5);

          // Smooth steering toward next waypoint
          const desired = Math.atan2(dy, dx);
          let diff = desired - v.heading;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          v.heading += diff * Math.min(1, stepDt * 6.5);

          const move = v.speed * stepDt;
          if (d <= Math.max(move, 1.4)) {
            v.x = wx;
            v.y = wy;
            v.waypoints.shift();
          } else {
            v.x += (dx / d) * move;
            v.y += (dy / d) * move;
          }
        } else if (v.phase === 'en_route') {
          // If the person was already rescued/cleared while en route, head straight back out!
          if (this.completedTracks.has(v.trackId) || !this.alerts.has(v.trackId)) {
            this.beginDeparture(v);
            continue;
          }
          // Arrived right beside the collapsed person!
          v.speed = 0;
          v.phaseTimer = 0;
          if (v.kind === 'ambulance') {
            v.phase = 'loading';
            v.triageNote = '112 paramedics loading patient';
          } else {
            // If an ambulance is already on the way, wait and assist it; otherwise assess patient first
            v.phase = this.getVehicle(v.trackId, 'ambulance') ? 'waiting_ambulance' : 'assessing';
          }
        } else {
          // Finished driving off-screen!
          this.disposeVehicle(v);
          this.vehicles.delete(id);
          continue;
        }
      } else if (v.phase === 'assessing') {
        if (this.completedTracks.has(v.trackId) || !this.alerts.has(v.trackId)) {
          this.beginDeparture(v);
          continue;
        }
        v.phaseTimer += stepDt;
        if (v.phaseTimer >= 4.2) {
          const alert = this.alerts.get(v.trackId);
          if (!alert || this.completedTracks.has(v.trackId)) {
            this.beginDeparture(v);
            continue;
          }
          if (v.criticalCase) {
            // Too critical to wait for an ambulance: Police evacuate immediately!
            v.phase = 'loading';
            v.phaseTimer = 0;
            v.triageNote = `Critical (${Math.round(alert.windChillC)}°C) · police evacuating directly`;
            alert.triageNote = v.triageNote;
          } else {
            // Stable enough for medical transport: Police stay with beacon on and radio 112 Ambulance!
            v.phase = 'waiting_ambulance';
            v.phaseTimer = 0;
            v.triageNote = 'Police on scene · requested 112 ambulance';
            alert.triageNote = v.triageNote;
            this.dispatchAmbulance(v.trackId, false, v.entryId);
          }
        }
      } else if (v.phase === 'loading') {
        if (this.completedTracks.has(v.trackId)) {
          this.beginDeparture(v);
          continue;
        }
        v.phaseTimer += stepDt;
        if (v.phaseTimer >= 3.8) {
          this.completePickup(v.trackId);
        }
      }

      // 3. Apply 3D transform + subtle suspension pitch
      const gz = groundZ(v.x, v.y);
      v.rig.root.position.set(v.x, v.y, gz);
      v.rig.root.rotation.z = v.heading;

      // 4. Pin crisp status label above vehicle
      const phaseText =
        v.phase === 'en_route'
          ? `en route · ${this.etaSeconds(v)}s`
          : v.phase === 'assessing'
          ? 'assessing'
          : v.phase === 'waiting_ambulance'
          ? 'holding scene'
          : v.phase === 'loading'
          ? 'evacuating'
          : 'departing';
      v.rig.label.querySelector('small')!.textContent = phaseText;
      this.twin.pin(v.rig.label, v.x, v.y, gz + (v.kind === 'ambulance' ? 3.2 : 2.8));
    }
  }
}
