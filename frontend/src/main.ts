import type { PhotoSource } from './aerial';
import { connectLive, getPoles, getSavedPlaces, getWarmPlaces } from './api';
import { ColdMap } from './coldmap';
import { Editor } from './editor';
import { Forecast } from './forecast';
import { Ice } from './ice';
import { Notices } from './notices';
import { loadGround } from './geo';
import { Hud } from './hud';
import { Lights } from './lights';
import { Places } from './places';
import { Tracks } from './tracks';
import { Twin } from './twin';

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const query = new URLSearchParams(location.search);

const hud = new Hud();
await loadGround().catch((e: Error) => hud.loading(e.message));
const twin = new Twin(document.getElementById('scene') as HTMLCanvasElement);
const tracks = new Tracks(twin, document.getElementById('labels')!);
const coldMap = new ColdMap(twin);
const forecast = new Forecast(coldMap);
const ice = new Ice();
const notices = new Notices();
// The top middle column stops above the demo bar, however many rows the bar wraps to
const demoBar = document.getElementById('demo')!;
new ResizeObserver(() => document.documentElement.style.setProperty('--demo-top', `${demoBar.getBoundingClientRect().top}px`)).observe(demoBar);
window.addEventListener('resize', () => document.documentElement.style.setProperty('--demo-top', `${demoBar.getBoundingClientRect().top}px`));
let forecastSource = ''; // the weather mode and scenario last seen, to ask for the ice banner again on a change
let lights: Lights | null = null;
let places: Places | null = null;
if (import.meta.env.DEV) Object.assign(window, { twin, tracks, getLights: () => lights });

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

/** The credit line that Google asks for, and how many calls its photo has taken today. */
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
hud.onFocus = (id) => {
  const at = tracks.position(id);
  if (!at) return;
  const offset = twin.camera.position.clone().sub(twin.controls.target).setLength(45);
  twin.controls.target.copy(at);
  twin.camera.position.copy(at).add(offset);
};

let frames = 0;
twin.onFrame(() => void frames++);
setInterval(() => {
  hud.fps(`${frames} frames/s`);
  frames = 0;
}, 1000);

/** Poles, Warm Places and the layout editor, once the backend answers. */
async function addSite(): Promise<void> {
  if (lights) return;
  const [poles, warm, saved] = await Promise.all([getPoles(), getWarmPlaces(), getSavedPlaces()]);
  if (lights) return;
  lights = new Lights(twin, poles);
  places = new Places(twin, lights, warm, saved?.places ?? [], document.getElementById('labels')!);
  if (saved) document.getElementById('hours-credit')!.textContent = `Opening hours: Google Maps, ${new Date(saved.fetched).toLocaleDateString('en-GB')}`;
  input('show-businesses').disabled = !saved;
  showPlaces();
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

connectLive(
  (s) => {
    hud.set(s);
    tracks.set(s.active_incidents, s.voice_prompts);
    lights?.set(s);
    places?.set(s);
    coldMap.set(s.cold_map_version);
    forecast.setMode(s.weather_mode, s.forecast_scenario ?? false);
    notices.setVersion(s.notices_version ?? 0);
    ice.setNow(s.timestamp);
    const source = `${s.weather_mode} ${s.forecast_scenario ?? false}`;
    if (source !== forecastSource) {
      if (forecastSource) ice.reload();
      forecastSource = source;
    }
  },
  (ok) => {
    hud.connected(ok);
    if (!ok) return;
    notices.reload(); // the first LiveState after a (re)connect asks for the notices
    hud.loadScenarios().catch(() => {});
    addSite().catch((e: Error) => hud.loading(e.message));
  },
);

// The 3-million-splat scan loads in a third of the time; ?scan=full gets all 8.3 million
try {
  const t0 = performance.now();
  const file = query.get('scan') === 'full' ? 'square.spz' : 'square-fast.spz';
  await twin.loadScan(file, (share) => hud.loading(share < 1 ? `Loading scan ${Math.round(share * 100)} %` : 'Preparing scan…'));
  console.info(`scan ready after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  await twin.loadTiles((done, total) => hud.loading(`Loading city buildings ${done} of ${total}`));
  console.info(`all loaded after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  hud.loading('');
  await twin.loadStreets(); // also what stays when the photo does not load, e.g. offline
  if (ground.value === 'city') ground.dispatchEvent(new Event('change')); // the ground to start with
} catch (e) {
  hud.loading(`Could not load the 3D model: ${(e as Error).message}`);
}
