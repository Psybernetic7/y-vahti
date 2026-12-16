// The Cold Map forecast in the viewer: the time slider under the Cold Map, and the "Coming up" panel.
// The forecast comes from FMI in live weather mode, or from the demo's cold-snap scenario; otherwise the viewer
// asks for none.
import { getColdMapForecast, type ColdMapForecast, type ForecastHour, type ZoneHour } from './api';
import type { ColdMap } from './coldmap';

const STEPS = 12; // the slider: Now, then +1 to +12 hours
const RELOAD_MS = 5 * 60 * 1000;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, text = '', cls = '') => {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hhmm = (iso: string) => clock.format(new Date(iso));
const celsius = (v: number) => `${v.toFixed(0).replace('-', '−')} °C`;

/** The coldest of some hours by one of their wind chills; null if none has a value. */
function coldest<T>(hours: T[], value: (h: T) => number | null): T | null {
  let best: T | null = null;
  for (const h of hours) {
    const v = value(h);
    if (v !== null && (best === null || v < (value(best) as number))) best = h;
  }
  return best;
}
const short = (v: number | null) => (v === null ? '?' : celsius(v).replace(' °C', '°'));

export class Forecast {
  private on = false; // the Forecast checkbox
  private live = false; // live weather mode, from the LiveState
  private scenario = false; // the demo's cold snap is running, from the LiveState
  private summary: ColdMapForecast | null = null;
  private timer: number | undefined;
  private loading = false;
  private source = 0; // bumped when the forecast source changes, so a reply for the old one is dropped

  constructor(private readonly coldMap: ColdMap) {
    const toggle = $<HTMLInputElement>('show-forecast');
    toggle.onchange = () => {
      this.on = toggle.checked;
      this.refresh();
    };
    $<HTMLInputElement>('forecast-step').oninput = () => this.pick();
  }

  /** There is a forecast to ask for: FMI's in live weather, or the scenario. */
  private get available(): boolean {
    return this.live || this.scenario;
  }

  /** Called every tick with the weather mode and whether the cold snap runs; asks for a forecast only then. */
  setMode(mode: 'fixed' | 'live', scenario: boolean): void {
    const live = mode === 'live';
    if (live === this.live && scenario === this.scenario) return;
    this.live = live;
    this.scenario = scenario;
    this.summary = null; // another source now, or none
    this.source++;
    this.coldMap.forgetForecastGrids();
    this.refresh();
  }

  /** Whether the Cold Map layer is shown; the forecast only runs under it. */
  set coldMapShown(shown: boolean) {
    if (!shown && this.on) $<HTMLInputElement>('show-forecast').checked = this.on = false;
    this.refresh();
  }

  private refresh(): void {
    const running = this.on && this.available;
    clearInterval(this.timer);
    this.timer = running ? window.setInterval(() => void this.load(), RELOAD_MS) : undefined;
    $('forecast-slider').hidden = !this.on;
    $('coming-up').hidden = !this.on;
    $('forecast-note').textContent = this.on && !this.available ? 'No forecast in demo weather' : '';
    if (running && this.summary === null) void this.load();
    this.render();
    this.pick();
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const source = this.source;
    try {
      const summary = await getColdMapForecast(STEPS + 1); // +12 hours needs 13 hours from the current one
      if (!this.available || source !== this.source) return; // the source changed meanwhile (e.g. the cold snap ended)
      if (summary?.fetched_at !== this.summary?.fetched_at) this.coldMap.forgetForecastGrids();
      this.summary = summary;
      $('forecast-note').textContent = '';
    } catch (e) {
      $('forecast-note').textContent = `No forecast: ${(e as Error).message}`; // keeps the last one
    } finally {
      this.loading = false;
    }
    this.render();
    this.pick();
  }

  /** The slider's hour: Now is the live Cold Map, +1 to +12 the forecast hours after the current one. */
  private pick(): void {
    const slider = $<HTMLInputElement>('forecast-step');
    const hours = this.on && this.available ? (this.summary?.hours ?? []) : [];
    slider.disabled = hours.length < 2;
    slider.max = String(Math.max(Math.min(STEPS, hours.length - 1), 0));
    const step = Math.min(Number(slider.value), Number(slider.max));
    const hour = step > 0 ? hours[step] : undefined;
    $('forecast-time').textContent = hour ? `+${step} h · ${hhmm(hour.time)}` : 'Now';
    $('cold-key-scenario').hidden = !(this.on && this.summary?.scenario);
    this.coldMap.setView(
      hour
        ? { at: hour.time, fixed: true, label: `Forecast for ${hhmm(hour.time)}` }
        : { at: null, fixed: this.on, label: this.on ? 'Now' : '' },
    );
  }

  /** The "Coming up" panel: the square's next 12 hours first, then one row per zone, then the assumptions. */
  private render(): void {
    const f = this.summary;
    $('coming-scenario').hidden = !f?.scenario;
    $('coming-estimate').hidden = !f || f.scenario;
    if (!f) {
      // Only the plain line: nothing left over from an earlier forecast
      for (const id of ['coming-timeline', 'coming-zones', 'coming-assumed']) $(id).replaceChildren();
      $('coming-fetched').textContent = '';
      $('coming-square').textContent = this.available ? 'No forecast yet.' : 'No forecast in demo weather.';
      return;
    }
    const hours = f.hours.slice(0, STEPS);
    const limit = f.assumptions.patrol_response_min;

    const cells = hours.map((h) => {
      const cell = el('li', '', 'hour');
      cell.dataset.band = String(h.band);
      if (h.flagged) cell.classList.add('flagged');
      cell.title = `${hhmm(h.time)}: wind chill ${celsius(h.worst_wind_chill_c)} at the square's most exposed spot, ${celsius(h.median_wind_chill_c)} typical; a patrol must reach someone within ${h.response_needed_min} min${h.flagged ? ` (faster than the assumed ${limit} min)` : ''}`;
      cell.append(el('span', hhmm(h.time).slice(0, 2), 'at'), el('b', celsius(h.worst_wind_chill_c).replace(' °C', '°')));
      if (h.flagged) cell.append(el('span', '!', 'mark'));
      return cell;
    });
    $('coming-timeline').replaceChildren(...cells);

    const first = hours.find((h) => h.flagged);
    $('coming-square').textContent = first
      ? `From ${hhmm(first.time)} a patrol must reach someone at the square's most exposed spot within ${first.response_needed_min} min, faster than the assumed ${limit} min.`
      : this.calm(hours);

    const rows = f.zones.map((z) => {
      const shown = z.hours.slice(0, STEPS);
      const flagged = shown.find((h) => h.flagged);
      const row = el('li');
      row.append(el('span', z.name, 'name'));
      row.append(el('span', flagged ? this.zoneWhen(flagged) : this.zoneCalm(shown), flagged ? 'when flagged' : 'when'));
      return row;
    });
    $('coming-zones').replaceChildren(...rows);
    $('coming-zones').hidden = $('coming-zones-note').hidden = rows.length === 0;

    const a = f.assumptions;
    const offset = `${a.temp_offset_c > 0 ? '+' : ''}${a.temp_offset_c.toFixed(1).replace('-', '−')} °C`;
    const correction = f.scenario
      ? 'No temperature or wind correction: the scenario is the square\'s own weather'
      : `Temperature correction ${offset}, wind ratio ${a.wind_ratio.toFixed(1)}`;
    const targets = a.bands.map((b) => b.response_needed_min).join('/');
    const mark = a.confirmed ? '' : ': assumed, not confirmed';
    $('coming-assumed').replaceChildren(
      el('li', `Patrol response ${a.patrol_response_min} min${mark}`),
      el('li', `Response needed per band ${targets} min${mark}`),
      ...(a.live_alarm_slides ? [el('li', 'Live alarm: times slide between bands; shown here by whole band')] : []),
      el('li', correction),
    );
    $('coming-fetched').textContent = f.scenario
      ? `Scripted cold snap from ${hhmm(f.hours[0]?.time ?? f.computed_at)}`
      : f.fetched_at
        ? `FMI forecast fetched ${hhmm(f.fetched_at)}`
        : '';
  }

  private calm(hours: ForecastHour[]): string {
    const c = coldest(hours, (h) => h.worst_wind_chill_c);
    if (!c) return 'No forecast hours.';
    return `Nothing flagged in the next ${hours.length} hours. Coldest at ${hhmm(c.time)}: wind chill ${celsius(c.worst_wind_chill_c)} at the most exposed spot, a patrol within ${c.response_needed_min} min.`;
  }

  /** A zone's flagged hour: from when, how fast, and its typical and most exposed spots then. */
  private zoneWhen(h: ZoneHour): string {
    return `from ${hhmm(h.time)}, within ${h.response_needed_min} min · typical ${short(h.typical_wind_chill_c)}, most exposed ${short(h.worst_wind_chill_c)}`;
  }

  private zoneCalm(hours: ZoneHour[]): string {
    const c = coldest(hours, (h) => h.typical_wind_chill_c);
    return c
      ? `not flagged · coldest at ${hhmm(c.time)}: typical ${short(c.typical_wind_chill_c)}, most exposed ${short(c.worst_wind_chill_c)}`
      : 'not on the Cold Map';
  }
}
