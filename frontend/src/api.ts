// The backend's messages, as in schemas/live-state.schema.json. Field names follow GLOSSARY.md.
import type { Period } from './hours';

export type Stage = 'NORMAL' | 'CHECK_IN' | 'PATROL_ALERT';

export type Incident = {
  track_id: string;
  nearest_pole_id: string;
  lon: number;
  lat: number;
  posture: 'standing' | 'walking' | 'sitting' | 'lying';
  concern: 'IMMOBILE' | 'WANDERING';
  freeze_risk_score: number;
  stage: Stage;
  local_wind_chill_c: number | null;
  guided_route: { warm_place_name: string; pole_ids: string[] } | null;
  patrol_requested: boolean;
  recommended_action: string;
};

export type LightCommand = {
  pole_id: string;
  brightness: number;
  color: string;
  mode: 'off' | 'steady' | 'pulse_guide';
  pulse_hz: number | null;
};

export type LiveState = {
  timestamp: string;
  ambient_temp_c: number;
  wind_ms: number;
  wind_dir_deg: number;
  weather_mode: 'fixed' | 'live';
  weather_observed_at: string | null; // null in fixed mode
  cold_map_version: number; // reload the Cold Map only when this moves
  active_incidents: Incident[];
  light_commands: LightCommand[];
  voice_prompts: { pole_id: string; message: string }[];
};

export type AmbientWeather = { temp_c: number; wind_ms: number; wind_dir_deg: number };
/** The Cold Map, as in schemas/cold-map.schema.json: cells in EPSG:3067, row 0 at the south edge, column 0 at the west. */
export type ColdMapGrid = {
  crs: 'EPSG:3067';
  origin_e_m: number; // south-west corner
  origin_n_m: number;
  cell_size_m: number;
  rows: number;
  cols: number;
  wind_chill_c: (number | null)[]; // row-major from the south-west; null inside a building or stall
  version: number;
  weather: AmbientWeather;
};

export type Stall = { stall_id: string; lon: number; lat: number; heading_deg: number; width_m: number; depth_m: number; height_m: number };
export type SensorUnit = {
  unit_id: string;
  mount_id: string; // the Pole or stall it hangs on
  lon: number;
  lat: number;
  height_m: number;
  heading_deg: number;
  range_m: number;
  fov_deg: number;
};
export type SiteLayout = { stalls: Stall[]; sensor_units: SensorUnit[] };
export type WarmPlaceFeature = { properties: { name: string; kind: string; opening_hours: string | null; source: string; e: number; n: number } };
/** A place in data/places/google-places.json, see SETUP.md, step 6. */
export type SavedPlace = {
  name: string;
  kind: string | null;
  lat: number;
  lon: number;
  status: string | null;
  hours: string[] | string | null; // Google's text, or filled in by hand like `Mo-Su 10:00-22:00`
  periods: Period[] | null;
  in_our_warm_places: { source: string } | null;
};

export type PoleFeature = { properties: { pole_id: string; e: number; n: number; height_m: number } };

async function send(path: string, body?: unknown): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res.json();
}

export const getPoles = () => get<{ features: PoleFeature[] }>('/api/poles').then((c) => c.features);
export const getWarmPlaces = () => get<{ features: WarmPlaceFeature[] }>('/api/warm-places').then((c) => c.features);
/** The saved Google places, or none when this computer does not have the file. */
export async function getSavedPlaces(): Promise<{ fetched: string; places: SavedPlace[] } | null> {
  const res = await fetch('/places/google-places.json');
  return res.ok ? res.json() : null;
}
export const getColdMap = () => get<ColdMapGrid>('/api/cold-map');
export const getLayout = () => get<SiteLayout>('/api/layout');
export async function putLayout(layout: SiteLayout): Promise<SiteLayout> {
  const res = await fetch('/api/layout', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(layout) });
  if (res.ok) return res.json();
  const { detail } = await res.json().catch(() => ({ detail: null }));
  throw new Error(typeof detail === 'string' ? detail : `the backend answered ${res.status}`);
}
export const getScenarios = () => get<string[]>('/api/demo/scenarios');
export const startScenario = (name: string) => send('/api/demo/scenario', { name });
export const setSpeed = (speed: number) => send('/api/demo/speed', { speed });
export const resetDemo = () => send('/api/demo/reset');
export const decide = (track_id: string, decision: 'confirm' | 'dismiss') =>
  send('/api/operator/action', { track_id, decision });

/** Live state is a full snapshot every second: replace, never merge. Reconnects on its own. */
export function connectLive(onState: (s: LiveState) => void, onStatus: (connected: boolean) => void): void {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/live`);
  ws.onopen = () => onStatus(true);
  ws.onmessage = (m) => onState(JSON.parse(m.data));
  ws.onclose = () => {
    onStatus(false);
    setTimeout(() => connectLive(onState, onStatus), 2000);
  };
}
