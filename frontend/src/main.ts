import * as THREE from 'three';
import type { PhotoSource } from './aerial';
import {
  connectLive,
  getPoles,
  getSavedPlaces,
  getWarmPlaces,
  setDemoTime,
  spawnInteractive,
} from './api';
import { ColdMap } from './coldmap';
import { Editor } from './editor';
import { Forecast } from './forecast';
import { groundZ, loadGround, toLonLat } from './geo';
import { Hud } from './hud';
import { Ice } from './ice';
import { Lights } from './lights';
import { Notices } from './notices';
import { Places } from './places';
import { Tracks } from './tracks';
import { Twin } from './twin';
import { ResponseFleet } from './vehicles';

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const query = new URLSearchParams(location.search);

const hud = new Hud();
await loadGround().catch((e: Error) => hud.loading(e.message));
const canvas = document.getElementById('scene') as HTMLCanvasElement;
const twin = new Twin(canvas);
const labelsEl = document.getElementById('labels')!;
const tracks = new Tracks(twin, labelsEl);
const fleet = new ResponseFleet(twin, labelsEl);
fleet.onDispatchError = (msg) => hud.loading(msg);
hud.getDispatchInfo = (id) => fleet.statusFor(id);
hud.onDispatchPolice = (id) => fleet.dispatchPolice(id, true);
hud.onDispatchAmbulance = (id) => fleet.dispatchAmbulance(id, true);
hud.onClearTrack = (id) => fleet.releaseTrack(id);
hud.onReset = () => fleet.reset();
const coldMap = new ColdMap(twin);
const forecast = new Forecast(coldMap);
const ice = new Ice();
const notices = new Notices();

let forecastSource = '';
let lights: Lights | null = null;
let places: Places | null = null;
let spawnMode: 'guided' | 'collapsed' | null = null;
let lastServerDate = new Date();
if (import.meta.env.DEV) Object.assign(window, { twin, tracks, getLights: () => lights });

/* ============================================================================
   OPTION A: COLLAPSIBLE LEFT BLADE DOCK
============================================================================ */
const blades = [...document.querySelectorAll<HTMLElement>('.blade')];
const closeBlades = () => {
  for (const b of blades) {
    b.classList.remove('open');
    b.querySelector('.blade-tab')?.setAttribute('aria-expanded', 'false');
  }
};
for (const b of blades) {
  const tab = b.querySelector<HTMLButtonElement>('.blade-tab')!;
  tab.onclick = (e) => {
    e.stopPropagation();
    const wasOpen = b.classList.contains('open');
    closeBlades();
    if (!wasOpen) {
      b.classList.add('open');
      tab.setAttribute('aria-expanded', 'true');
    }
  };
}
canvas.addEventListener('pointerdown', () => {
  if (!spawnMode) closeBlades();
});

/* ============================================================================
   HORIZON TIME-OF-DAY SCRUBBING RULER (18:00 -> 07:00)
   Syncs BOTH 3D Night Darkness AND real Backend Clock (Warm Place open hours!)
============================================================================ */
const timeRuler = input('time-ruler');
const rulerClock = document.getElementById('ruler-clock')!;
const rulerPhase = document.getElementById('ruler-phase')!;
const rulerOpenCount = document.getElementById('ruler-open-count')!;
const rulerNeedle = document.getElementById('ruler-needle')!;
const rulerTicks = document.getElementById('ruler-ticks')!;

// Build 53 tactile precision ticks (every 15 min from 18:00 to 07:00)
const hourPips: HTMLElement[] = [];
for (let i = 0; i <= 52; i++) {
  const tick = document.createElement('div');
  const isHour = i % 4 === 0;
  tick.className = isHour ? 'ruler-tick major' : 'ruler-tick';
  if (isHour) {
    const pip = document.createElement('span');
    pip.className = 'open-pip';
    tick.append(pip);
    hourPips.push(pip);
  }
  rulerTicks.append(tick);
}

function sliderValToHour(val: number): number {
  return (18 + val) % 24;
}

function formatHour(h: number): string {
  const hh = Math.floor(h) % 24;
  const mm = Math.round((h % 1) * 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function nightDarknessForHour(h: number): number {
  // Smooth Nordic winter darkness curve: 18:00 twilight (0.58) -> 22:00..05:00 deep night (0.9) -> 07:00 dawn (0.45)
  if (h >= 21 || h < 5) return 0.9;
  if (h >= 18) return 0.58 + ((h - 18) / 3) * 0.32;
  return Math.max(0.42, 0.9 - ((h - 5) / 2) * 0.45);
}

function phaseLabelForHour(h: number): string {
  if (h >= 18 && h < 21) return 'Evening market';
  if (h >= 21 && h < 24) return 'Closing hours';
  if (h >= 0 && h < 5) return 'Deep night';
  return 'Early morning';
}

function refreshRulerPips(): void {
  if (!places) return;
  for (let i = 0; i < hourPips.length; i++) {
    const h = (18 + i) % 24;
    const sample = new Date(lastServerDate);
    // Approximate UTC offset for Helsinki winter (+2h) for quick visual pip count
    sample.setUTCHours((h - 2 + 24) % 24, 0, 0, 0);
    const open = places.openCountAt(sample);
    hourPips[i].className = open >= 4 ? 'open-pip' : open >= 1 ? 'open-pip low' : 'open-pip none';
  }
}

let timeSendTimer: number | null = null;
function applyRulerVisual(val: number, sendToBackend: boolean): void {
  const pct = (val / 13) * 100;
  rulerNeedle.style.left = `${pct}%`;
  const h = sliderValToHour(val);
  rulerClock.textContent = formatHour(h);
  rulerPhase.textContent = phaseLabelForHour(h);

  const darkness = nightDarknessForHour(h);
  twin.setNight(darkness);
  input('night').value = String(darkness);

  if (places) {
    const sample = new Date(lastServerDate);
    sample.setUTCHours((Math.floor(h) - 2 + 24) % 24, Math.round((h % 1) * 60), 0, 0);
    const open = places.openCountAt(sample);
    rulerOpenCount.textContent = `${open} warm place${open === 1 ? '' : 's'} open`;
  }

  if (sendToBackend) {
    if (timeSendTimer !== null) window.clearTimeout(timeSendTimer);
    timeSendTimer = window.setTimeout(() => {
      setDemoTime(h).catch(() => {});
    }, 110);
  }
}

timeRuler.oninput = () => applyRulerVisual(Number(timeRuler.value), true);
applyRulerVisual(Number(timeRuler.value), false);

/* ============================================================================
   INTERACTIVE CLICK-TO-SPAWN PERSON DIRECTLY ON KESKUSTORI
============================================================================ */
const spawnBanner = document.getElementById('spawn-banner')!;
const spawnBannerText = document.getElementById('spawn-banner-text')!;
const spawnGuidedBtn = document.getElementById('spawn-guided') as HTMLButtonElement;
const spawnCollapsedBtn = document.getElementById('spawn-collapsed') as HTMLButtonElement;

function setSpawnMode(mode: 'guided' | 'collapsed' | null): void {
  spawnMode = mode;
  document.body.classList.toggle('spawn-armed', mode !== null);
  spawnBanner.hidden = mode === null;
  if (mode === 'guided') {
    spawnBannerText.textContent = 'Click Keskustori ground to place a guided walker';
    closeBlades();
  } else if (mode === 'collapsed') {
    spawnBannerText.textContent = 'Click Keskustori ground to place a collapsed person';
    closeBlades();
  }
}

spawnGuidedBtn.onclick = () => setSpawnMode(spawnMode === 'guided' ? null : 'guided');
spawnCollapsedBtn.onclick = () => setSpawnMode(spawnMode === 'collapsed' ? null : 'collapsed');
document.getElementById('spawn-cancel')!.onclick = () => setSpawnMode(null);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    setSpawnMode(null);
    closeBlades();
  }
});

// Raycast 3D click onto Keskustori ground plane to spawn at exact spot!
const raycaster = new THREE.Raycaster();
let downX = 0;
let downY = 0;
canvas.addEventListener('pointerdown', (e) => {
  downX = e.clientX;
  downY = e.clientY;
});
canvas.addEventListener('pointerup', (e) => {
  if (!spawnMode) return;
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
  const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, twin.camera);
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -groundZ(20, 60));
  const hit = new THREE.Vector3();
  if (raycaster.ray.intersectPlane(groundPlane, hit)) {
    const [lon, lat] = toLonLat([hit.x, -hit.z]);
    const mode = spawnMode;
    setSpawnMode(null);
    spawnInteractive(lon, lat, mode).catch((err: Error) => hud.loading(err.message));
  }
});

/* ============================================================================
   VIEW LAYER CONTROLS (ALL EXISTING TEAMMATE MODULES PRESERVED)
============================================================================ */
input('night').oninput = () => twin.setNight(Number(input('night').value));
input('show-scan').onchange = () => {
  if (!twin.scan) return;
  twin.scan.visible = input('show-scan').checked;
  twin.showGround();
};

const ground = document.getElementById('ground') as HTMLSelectElement;
ground.onchange = async () => {
  const source = ground.value === 'map' ? null : (ground.value as PhotoSource);
  if (source) hud.loading('Loading aerial photo…');
  try {
    await twin.setAerial(source);
    hud.loading('');
  } catch (e) {
    ground.value = 'map';
    await twin.setAerial(null);
    hud.loading((e as Error).message);
  }
  for (const s of ['city', 'mapbox', 'google']) document.getElementById(`${s}-credit`)!.hidden = ground.value !== s;
  if (ground.value === 'google') await showGoogleCredit();
};

async function showGoogleCredit(): Promise<void> {
  const r = await fetch('/google/credit');
  if (!r.ok) return hud.loading(await r.text());
  const { copyright, calls } = await r.json();
  document.getElementById('google-copyright')!.textContent = copyright;
  document.getElementById('google-calls')!.textContent = `Google calls today: ${calls}`;
}

input('show-tiles').onchange = () => twin.showBuildings(input('show-tiles').checked);
input('show-poles').onchange = () => lights && (lights.group.visible = input('show-poles').checked);
input('show-cold-map').onchange = () => {
  coldMap.visible = input('show-cold-map').checked;
  forecast.coldMapShown = input('show-cold-map').checked;
};

const focusTrack = (id: string) => {
  const at = tracks.position(id);
  if (!at) return;
  const offset = twin.camera.position.clone().sub(twin.controls.target).setLength(45);
  twin.controls.target.copy(at);
  twin.camera.position.copy(at).add(offset);
};
hud.onFocus = focusTrack;
tracks.onSelect = focusTrack;

let frames = 0;
twin.onFrame(() => void frames++);
setInterval(() => {
  hud.fps(`${frames} fps`);
  frames = 0;
}, 1000);

async function addSite(): Promise<void> {
  if (lights) return;
  const [poles, warm, saved] = await Promise.all([getPoles(), getWarmPlaces(), getSavedPlaces()]);
  if (lights) return;
  lights = new Lights(twin, poles);
  places = new Places(twin, lights, warm, saved?.places ?? [], document.getElementById('labels')!);
  if (saved)
    document.getElementById('hours-credit')!.textContent = `Hours: Google Maps, ${new Date(saved.fetched).toLocaleDateString('en-GB')}`;
  input('show-businesses').disabled = !saved;
  showPlaces();
  refreshRulerPips();
  applyRulerVisual(Number(timeRuler.value), false);
  const editor = new Editor(twin, lights);
  editor.onSaved = () => coldMap.reload();
  await editor.load();
}

function showPlaces(): void {
  if (!places) return;
  places.showAll = input('show-places').checked;
  places.showBusinesses = input('show-businesses').checked;
  document.getElementById('hours-credit')!.hidden = !places.showAll && !places.showBusinesses;
}
input('show-places').onchange = input('show-businesses').onchange = showPlaces;

function syncIntelBadge(): void {
  const hasAny =
    !document.getElementById('ice')!.hidden ||
    !document.getElementById('ice-notice')!.hidden ||
    !document.getElementById('notices')!.hidden ||
    !document.getElementById('coming-up')!.hidden;
  document.getElementById('intel-empty')!.hidden = hasAny;
  document.getElementById('intel-badge')!.classList.toggle('alert', hasAny);
}

connectLive(
  (s) => {
    lastServerDate = new Date(s.timestamp);
    fleet.syncIncidents(s.active_incidents, input('auto-112')?.checked ?? false);
    // Filter out any track already picked up by Police/Ambulance while clear-track is in flight
    const liveIncidents = s.active_incidents.filter((i) => !fleet.isCompleted(i.track_id));
    hud.set({ ...s, active_incidents: liveIncidents });
    tracks.set(liveIncidents, s.voice_prompts);
    lights?.set(s);
    places?.set(s);
    coldMap.set(s.cold_map_version);
    forecast.setMode(s.weather_mode, s.forecast_scenario ?? false);
    notices.setVersion(s.notices_version ?? 0);
    ice.setNow(s.timestamp);
    if (places) {
      const open = places.openCountAt(lastServerDate);
      rulerOpenCount.textContent = `${open} warm place${open === 1 ? '' : 's'} open`;
    }
    syncIntelBadge();
    const source = `${s.weather_mode} ${s.forecast_scenario ?? false}`;
    if (source !== forecastSource) {
      if (forecastSource) ice.reload();
      forecastSource = source;
    }
  },
  (ok) => {
    hud.connected(ok);
    if (!ok) return;
    // Start demo clock at 03:15 Helsinki night to match the Horizon Ruler!
    setDemoTime(sliderValToHour(Number(timeRuler.value))).catch(() => {});
    notices.reload();
    hud.loadScenarios().catch(() => {});
    addSite().catch((e: Error) => hud.loading(e.message));
  },
);

try {
  const t0 = performance.now();
  const file = query.get('scan') === 'full' ? 'square.spz' : 'square-fast.spz';
  await twin.loadScan(file, (share) =>
    hud.loading(share < 1 ? `Loading scan ${Math.round(share * 100)}%` : 'Preparing scan…'),
  );
  console.info(`scan ready after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  await twin.loadTiles((done, total) => hud.loading(`Loading city ${done}/${total}`));
  console.info(`all loaded after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  hud.loading('');
  await twin.loadStreets();
  if (ground.value === 'city') ground.dispatchEvent(new Event('change'));
} catch (e) {
  hud.loading(`Could not load the 3D model: ${(e as Error).message}`);
}
