// The panels around the 3D view: weather, Incidents with the Operator's buttons, demo controls.
import { decide, getScenarios, resetDemo, setSpeed, startColdSnap, startScenario, type Incident, type LiveState } from './api';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, text = '', cls = '') => {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
};

const STAGE_NAME = { NORMAL: 'Normal', CHECK_IN: 'Check-in', PATROL_ALERT: 'Patrol Alert' };
const CONCERN_NAME = { IMMOBILE: 'Immobile', WANDERING: 'Wandering' };
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export class Hud {
  private readonly cards = new Map<string, HTMLElement>();
  onFocus: (trackId: string) => void = () => {};

  constructor() {
    $<HTMLSelectElement>('speed').onchange = (e) => this.run(setSpeed(Number((e.target as HTMLSelectElement).value)));
    $('reset').onclick = () => {
      $<HTMLSelectElement>('speed').value = '1'; // the backend also goes back to 1
      this.run(resetDemo());
    };
    $('cold-snap').onclick = () => this.run(startColdSnap());
    this.connected(false);
    this.empty();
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
    $('connection').textContent = ok ? '' : 'No connection to the backend. Trying again…';
  }

  loading(text: string): void {
    $('loading').textContent = text;
  }

  fps(text: string): void {
    $('fps').textContent = text;
  }

  set(s: LiveState): void {
    const rows: [string, string][] = [
      ['Time', clock.format(new Date(s.timestamp))],
      ['Air', `${s.ambient_temp_c.toFixed(1)} °C`],
      ['Wind', `${s.wind_ms.toFixed(1)} m/s from ${Math.round(s.wind_dir_deg)}°`],
    ];
    $('weather').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));

    const seen = new Set(s.active_incidents.map((i) => i.track_id));
    for (const [id, card] of this.cards)
      if (!seen.has(id)) {
        card.remove();
        this.cards.delete(id);
      }
    for (const i of s.active_incidents) this.card(i);
    this.empty();
    if (s.voice_prompts.length && $<HTMLInputElement>('sound').checked)
      for (const v of s.voice_prompts) {
        const u = new SpeechSynthesisUtterance(v.message);
        u.lang = 'fi-FI';
        speechSynthesis.speak(u);
      }
  }

  private card(i: Incident): void {
    let card = this.cards.get(i.track_id);
    if (!card) {
      card = el('article', '', 'incident');
      card.innerHTML =
        '<h2></h2><meter min="0" max="100" low="40" high="75" optimum="0" aria-label="Freeze-Risk Score"></meter><p class="facts"></p><p class="action"></p><div class="buttons"></div>';
      const buttons = card.querySelector('.buttons')!;
      const add = (text: string, f: () => void, cls = '') => {
        const b = el('button', text, cls) as HTMLButtonElement;
        b.type = 'button';
        b.onclick = f;
        buttons.append(b);
      };
      const id = i.track_id;
      add('Send Patrol', () => this.run(decide(id, 'confirm')), 'confirm');
      add('Dismiss', () => this.run(decide(id, 'dismiss')), 'dismiss');
      add('Show', () => this.onFocus(id), 'show');
      this.cards.set(id, card);
      $('incidents').append(card);
    }
    card.dataset.stage = i.stage;
    card.querySelector('h2')!.textContent = `${STAGE_NAME[i.stage]} · ${CONCERN_NAME[i.concern]}`;
    card.querySelector('meter')!.value = i.freeze_risk_score;
    const chill = i.local_wind_chill_c === null ? '' : ` · wind chill ${i.local_wind_chill_c.toFixed(0)} °C`;
    card.querySelector('.facts')!.textContent = `Freeze-Risk ${Math.round(i.freeze_risk_score)} · ${i.posture}${chill} · ${i.nearest_pole_id}`;
    card.querySelector('.action')!.textContent = i.recommended_action;
    const asks = i.stage === 'PATROL_ALERT' && !i.patrol_requested;
    card.querySelector<HTMLElement>('.confirm')!.hidden = !asks;
    card.querySelector<HTMLElement>('.dismiss')!.hidden = !asks;
  }

  private empty(): void {
    const box = $('incidents');
    const note = box.querySelector('.none');
    if (this.cards.size) note?.remove();
    else if (!note) box.append(el('p', 'No Incidents', 'none'));
  }

  private run(p: Promise<void>): void {
    p.catch((e: Error) => {
      $('connection').textContent = `That didn't work: ${e.message}`;
    });
  }
}
