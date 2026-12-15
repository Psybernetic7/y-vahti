import { connectLive, getPoles, getWarmPlaces } from './api';
import { Editor } from './editor';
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
let lights: Lights | null = null;
let places: Places | null = null;
if (import.meta.env.DEV) Object.assign(window, { twin, tracks, getLights: () => lights });

input('night').oninput = () => twin.setNight(Number(input('night').value));
input('show-scan').onchange = () => twin.scan && (twin.scan.visible = input('show-scan').checked);
input('show-tiles').onchange = () => (twin.tiles.visible = input('show-tiles').checked);
input('show-poles').onchange = () => lights && (lights.group.visible = input('show-poles').checked);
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
  const [poles, warm] = await Promise.all([getPoles(), getWarmPlaces()]);
  if (lights) return;
  lights = new Lights(twin, poles);
  places = new Places(twin, lights, warm, document.getElementById('labels')!);
  await new Editor(twin, lights).load();
}

input('show-places').onchange = () => places && (places.showAll = input('show-places').checked);

connectLive(
  (s) => {
    hud.set(s);
    tracks.set(s.active_incidents, s.voice_prompts);
    lights?.set(s);
    places?.set(s);
  },
  (ok) => {
    hud.connected(ok);
    if (!ok) return;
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
  await twin.loadStreets();
} catch (e) {
  hud.loading(`Could not load the 3D model: ${(e as Error).message}`);
}
