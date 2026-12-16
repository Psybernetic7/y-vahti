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
  forecast_scenario?: boolean; // a scripted demo forecast runs in place of FMI's
  notices_version?: number; // moves whenever the patrol notices change: ask GET /api/notices only then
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

/** One alarm band, as in schemas/cold-map-forecast.schema.json: the live alarm's table too, times for lying still
 * (sitting: three times as long). Placeholders while not confirmed. */
export type AlarmBand = {
  lowest_wind_chill_c: number | null; // null: no lower limit
  check_in_min: number;
  patrol_alert_cap_min: number;
  target_to_reach_min: number;
  response_needed_min: number;
};
export type ForecastHour = {
  time: string;
  weather: AmbientWeather; // after the seam, the temperature offset and the wind ratio
  worst_wind_chill_c: number;
  median_wind_chill_c: number;
  band: number; // index into assumptions.bands
  response_needed_min: number;
  flagged: boolean; // response_needed_min is below assumptions.patrol_response_min
};
/** One zone in one hour; the values are null when the zone has no open cell on the Cold Map.
 * The band, response time and flag follow the zone's typical spot; its most exposed spot is a detail. */
export type ZoneHour = {
  time: string;
  typical_wind_chill_c: number | null; // the zone's median open cell
  worst_wind_chill_c: number | null; // its most exposed open cell
  band: number | null;
  response_needed_min: number | null;
  flagged: boolean;
};
export type ZoneForecast = { zone_id: string; name: string; first_flagged_at: string | null; hours: ZoneHour[] };
/** The Cold Map forecast, as in schemas/cold-map-forecast.schema.json. An estimate. */
export type ColdMapForecast = {
  source: string;
  scenario: boolean; // a scripted demo forecast: not a real forecast
  fetched_at: string | null;
  computed_at: string;
  seam_c: number | null;
  assumptions: {
    confirmed: boolean;
    patrol_response_min: number;
    temp_offset_c: number;
    wind_ratio: number;
    bands: AlarmBand[]; // mildest first
    live_alarm_slides: boolean; // the live alarm slides between band middles; this forecast reports whole bands
  };
  first_flagged_at: string | null;
  hours: ForecastHour[]; // hourly, from the hour nearest computed_at
  zones: ZoneForecast[];
};

/** The ice banner at two levels, as in schemas/ice-banner.schema.json. An estimate. */
export type IceSource = {
  name: string;
  state: 'active' | 'clear' | 'unknown'; // unknown: not read yet, or too old; never read it as OK
  values: Record<string, number | string>;
  fetched_at: string | null;
};
export type IceLevel = 'none' | 'regional' | 'local';
export type IceReason = { level: 'regional' | 'local'; text: string };
export type IceBanner = {
  level: IceLevel; // local: the amber banner; regional: a quiet notice; none: nothing
  reasons: IceReason[]; // local ones first
  since: string | null;
  until: string | null;
  sources: IceSource[];
  note: string;
};

/** The patrol notices for the planner, as in schemas/patrol-notices.schema.json. */
export type NoticeKind = 'shift_summary' | 'heads_up' | 'move_now' | 'stand_down' | 'patrol_alert' | 'check_in';
export type Notice = {
  notice_id: number;
  kind: NoticeKind;
  sent_at: string; // engine clock
  due_at: string | null; // when the plan had it due; null for live alerts
  text: string; // plain words, Helsinki time
  window_start: string | null;
  window_end: string | null;
  zone_ids: string[];
  pole_id: string | null;
  track_id: string | null;
};
export type PlannedNotice = { kind: NoticeKind; due_at: string; text: string; window_start: string | null; window_end: string | null; zone_ids: string[] };
export type PatrolNotices = {
  computed_at: string;
  forecast_source: string | null;
  scenario: boolean;
  shift_start: string | null;
  sent: Notice[]; // newest first, never rewritten
  planned: PlannedNotice[]; // soonest first; re-checked against the latest forecast before each goes out
  assumptions: {
    confirmed: boolean;
    shift_start_local: string;
    shift_hours: number;
    shift_starts_at_scenario_start: boolean;
    heads_up_lead_min: number;
    market_closes_local: string;
    quiet_until_local: string;
    patrol_response_min: number | null;
  };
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
/** The Cold Map of the forecast hour within half an hour of `at` (an ISO time with its zone). */
export const getColdMapAt = (at: string) => get<ColdMapGrid>(`/api/cold-map?at=${encodeURIComponent(at)}`);
/** The forecast, or null when the backend has none (404: demo weather, or nothing fetched from FMI yet). */
export async function getColdMapForecast(hours: number): Promise<ColdMapForecast | null> {
  const res = await fetch(`/api/cold-map/forecast?hours=${hours}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`/api/cold-map/forecast answered ${res.status}`);
  return res.json();
}
export const getIce = () => get<IceBanner>('/api/ice');
export const getNotices = () => get<PatrolNotices>('/api/notices');
export const startColdSnap = () => send('/api/demo/cold-snap');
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
export const setDemoTime = (hour: number) => send('/api/demo/time', { hour });
export const spawnInteractive = (lon: number, lat: number, mode: 'guided' | 'collapsed') =>
  send('/api/demo/spawn', { lon, lat, mode });
export const collapseTrack = (track_id: string) => send('/api/demo/collapse-track', { track_id });
export const clearTrack = (track_id: string) => send('/api/demo/clear-track', { track_id });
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
