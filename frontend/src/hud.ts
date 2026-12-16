// Nordic-industrial telemetry HUD, 22s auto-patrol countdown, and live Police / 112 Ambulance dispatch status.
import {
  clearTrack,
  collapseTrack,
  decide,
  getScenarios,
  resetDemo,
  setSpeed,
  startColdSnap,
  startScenario,
  type Incident,
  type LiveState,
} from './api';
import type { IncidentDispatchInfo } from './vehicles';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, text = '', cls = '') => {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
};

const STAGE_NAME = { NORMAL: 'Normal', CHECK_IN: 'Check-in', PATROL_ALERT: 'Patrol alert' };
const CONCERN_NAME = { IMMOBILE: 'Immobile', WANDERING: 'Wandering' };
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Helsinki',
  hour: '2-digit',
  minute: '2-digit',
});

export class Hud {
  private readonly cards = new Map<string, HTMLElement>();
  private lastState: LiveState | null = null;
  onFocus: (trackId: string) => void = () => {};
  onDispatchPolice: (trackId: string) => void = () => {};
  onDispatchAmbulance: (trackId: string) => void = () => {};
  onClearTrack: (trackId: string) => void = () => {};
  onReset: () => void = () => {};
  getDispatchInfo: (trackId: string) => IncidentDispatchInfo | null = () => null;

  constructor() {
    $<HTMLSelectElement>('speed').onchange = (e) => this.run(setSpeed(Number((e.target as HTMLSelectElement).value)));
    $('reset').onclick = () => {
      $<HTMLSelectElement>('speed').value = '1';
      this.onReset();
      this.run(resetDemo());
    };
    $('cold-snap').onclick = () => this.run(startColdSnap());
    this.connected(false);
    this.syncEmpty();
  }

  async loadScenarios(): Promise<void> {
    const buttons = (await getScenarios()).map((name) => {
      const b = el('button', name.replaceAll('_', ' ')) as HTMLButtonElement;
      b.type = 'button';
      b.onclick = () => this.run(startScenario(name));
      return b;
    });
    $('scenarios').replaceChildren(...buttons);
  }

  connected(ok: boolean): void {
    $('connection').textContent = ok ? '' : 'Reconnecting';
    $('conn-dot')?.classList.toggle('offline', !ok);
  }

  loading(text: string): void {
    $('loading').textContent = text;
  }

  fps(text: string): void {
    $('fps').textContent = text;
  }

  set(s: LiveState): void {
    this.lastState = s;
    const rows: [string, string][] = [
      ['Time', clock.format(new Date(s.timestamp))],
      ['Air', `${s.ambient_temp_c.toFixed(1)}°C`],
      ['Wind', `${s.wind_ms.toFixed(1)} m/s`],
    ];
    $('weather').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));

    const seen = new Set(s.active_incidents.map((i) => i.track_id));
    for (const [id, card] of this.cards) {
      if (!seen.has(id)) {
        card.remove();
        this.cards.delete(id);
      }
    }

    for (const i of s.active_incidents) {
      this.card(i);
    }
    this.syncEmpty();

    if (s.voice_prompts.length && $<HTMLInputElement>('sound').checked) {
      for (const v of s.voice_prompts) {
        const u = new SpeechSynthesisUtterance(v.message);
        u.lang = 'fi-FI';
        speechSynthesis.speak(u);
      }
    }
  }

  private card(i: Incident): void {
    let card = this.cards.get(i.track_id);
    if (!card) {
      card = el('article', '', 'incident');
      card.innerHTML =
        '<div class="incident-head">' +
        '  <div class="incident-title"><span class="stage-dot"></span><h2></h2></div>' +
        '  <span class="risk-score"></span>' +
        '</div>' +
        '<div class="risk-bar"><div class="risk-bar-fill"></div></div>' +
        '<dl class="meta-grid">' +
        '  <div><dt>Pole</dt><dd class="f-pole"></dd></div>' +
        '  <div><dt>Posture</dt><dd class="f-posture"></dd></div>' +
        '  <div><dt>Wind chill</dt><dd class="f-chill"></dd></div>' +
        '</dl>' +
        '<div class="route-row" hidden><span class="meta-k">Route</span><span class="route-val"></span></div>' +
        '<div class="beacon-lock" hidden><span class="beacon-dot"></span><span class="lock-text"></span></div>' +
        '<div class="auto-timer" hidden><span class="auto-text"></span><div class="auto-bar"><div class="auto-bar-fill"></div></div></div>' +
        '<p class="action"></p>' +
        '<div class="buttons"></div>';

      const buttons = card.querySelector('.buttons')!;
      const add = (text: string, f: () => void, cls = '') => {
        const b = el('button', text, cls) as HTMLButtonElement;
        b.type = 'button';
        b.onclick = f;
        buttons.append(b);
      };
      const id = i.track_id;
      add(
        'Send patrol',
        () => {
          this.onDispatchPolice(id);
          if (this.lastState) this.set(this.lastState);
        },
        'confirm',
      );
      add(
        'Call 112',
        () => {
          this.onDispatchAmbulance(id);
          if (this.lastState) this.set(this.lastState);
        },
        'call-112',
      );
      add(
        'Force clear',
        () => {
          this.onClearTrack(id);
          this.run(clearTrack(id));
        },
        'clear-rescued',
      );
      add('Collapse', () => this.run(collapseTrack(id)), 'sim-collapse');
      add('Focus', () => this.onFocus(id), 'show');
      add(
        'False alarm',
        () => {
          this.onClearTrack(id);
          this.run(decide(id, 'dismiss'));
        },
        'dismiss',
      );

      this.cards.set(id, card);
      $('incidents').append(card);
    }

    card.dataset.stage = i.stage;
    card.querySelector('h2')!.textContent = `${STAGE_NAME[i.stage]} · ${CONCERN_NAME[i.concern]}`;
    card.querySelector('.risk-score')!.textContent = `${Math.round(i.freeze_risk_score)}/100`;
    (card.querySelector('.risk-bar-fill') as HTMLElement).style.width = `${Math.min(100, Math.round(i.freeze_risk_score))}%`;

    card.querySelector('.f-pole')!.textContent = i.nearest_pole_id;
    card.querySelector('.f-posture')!.textContent = i.posture;
    card.querySelector('.f-chill')!.textContent =
      i.local_wind_chill_c === null ? '—' : `${i.local_wind_chill_c.toFixed(0)}°C`;

    const routeRow = card.querySelector<HTMLElement>('.route-row')!;
    if (i.guided_route) {
      card.querySelector('.route-val')!.textContent =
        `${i.guided_route.warm_place_name} · ${i.guided_route.pole_ids.length} poles`;
      routeRow.hidden = false;
    } else {
      routeRow.hidden = true;
    }

    const info = this.getDispatchInfo(i.track_id);
    const hasPolice = Boolean(info?.policeStatus);
    const hasAmbulance = Boolean(info?.ambulanceStatus);
    const dispatched = Boolean(info?.dispatched) || i.patrol_requested;

    // Live rescue beacon + vehicle status strip
    const beaconLock = card.querySelector<HTMLElement>('.beacon-lock')!;
    const lockText = card.querySelector<HTMLElement>('.lock-text')!;
    if (i.concern === 'IMMOBILE') {
      let msg = `${i.nearest_pole_id} beacon locked on for snow/fog visibility`;
      if (hasAmbulance && info?.ambulanceStatus === 'loading') {
        msg = '112 paramedics loading patient · clearing beacon on departure';
      } else if (hasAmbulance && info?.ambulanceStatus === 'en_route') {
        const prefix = hasPolice ? 'Police requested 112 · ambulance' : '112 Ambulance';
        msg = `${prefix} en route (${info.ambulanceEtaS ?? 1}s) · ${i.nearest_pole_id} beacon locked`;
      } else if (hasPolice && info?.policeStatus === 'loading') {
        msg = info.triageNote ?? 'Critical cold · police evacuating directly';
      } else if (hasPolice && info?.policeStatus === 'assessing') {
        msg = `Police on scene at ${i.nearest_pole_id} · assessing patient`;
      } else if (hasPolice && info?.policeStatus === 'en_route') {
        msg = `Police patrol en route (${info.policeEtaS ?? 1}s) · ${i.nearest_pole_id} beacon locked`;
      } else if (info?.triageNote) {
        msg = info.triageNote;
      }
      lockText.textContent = msg;
      beaconLock.hidden = false;
    } else if (dispatched) {
      lockText.textContent = `Patrol dispatched to ${i.nearest_pole_id}`;
      beaconLock.hidden = false;
    } else {
      beaconLock.hidden = true;
    }

    // 22-second unresponsive auto-patrol countdown bar
    const autoBox = card.querySelector<HTMLElement>('.auto-timer')!;
    if (info?.autoCountdownS !== null && info?.autoCountdownS !== undefined && !dispatched && i.concern === 'IMMOBILE') {
      card.querySelector('.auto-text')!.textContent =
        info.autoCountdownS > 0
          ? `No response · auto-dispatching police in ${info.autoCountdownS}s`
          : 'Auto-dispatching police patrol';
      (card.querySelector('.auto-bar-fill') as HTMLElement).style.width = `${Math.min(100, (info.autoCountdownS / 22) * 100)}%`;
      autoBox.hidden = false;
    } else {
      autoBox.hidden = true;
    }

    card.querySelector('.action')!.textContent =
      info?.triageNote && i.concern === 'IMMOBILE' ? info.triageNote : i.recommended_action;

    const canSendPatrol = i.stage === 'PATROL_ALERT' && !hasPolice && !hasAmbulance;
    const canCall112 = i.concern === 'IMMOBILE' && !hasAmbulance && info?.policeStatus !== 'loading';
    card.querySelector<HTMLElement>('.confirm')!.hidden = !canSendPatrol;
    card.querySelector<HTMLElement>('.call-112')!.hidden = !canCall112;
    card.querySelector<HTMLElement>('.clear-rescued')!.hidden = !(dispatched && i.concern === 'IMMOBILE');
    card.querySelector<HTMLElement>('.sim-collapse')!.hidden = i.concern === 'IMMOBILE';
    card.querySelector<HTMLElement>('.dismiss')!.hidden = i.stage !== 'PATROL_ALERT' || dispatched;
  }

  private syncEmpty(): void {
    $('incidents').dataset.empty = this.cards.size === 0 ? 'true' : 'false';
  }

  private run(p: Promise<void>): void {
    p.catch((e: Error) => {
      $('connection').textContent = `Error: ${e.message}`;
    });
  }
}
