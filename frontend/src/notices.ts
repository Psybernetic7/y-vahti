// The "Patrol notices" panel: what the planner has been told, newest first, and the next notice planned. The
// backend re-checks the plan against the latest forecast every tick; the viewer only shows its log, and asks for it
// only when the LiveState's notices_version moves (and once on each connect), never on a timer.
import { getNotices, type NoticeKind, type PatrolNotices } from './api';

const SHOWN = 12;
const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text = '', cls = '') => {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hhmm = (iso: string) => clock.format(new Date(iso));

const KIND: Record<NoticeKind, string> = {
  shift_summary: 'Shift summary',
  heads_up: 'Heads-up',
  move_now: 'Move now',
  stand_down: 'Stand down',
  patrol_alert: 'Patrol Alert',
  check_in: 'Check-in',
};

export class Notices {
  private body: PatrolNotices | null = null;
  private shown = ''; // what is on screen, so an unchanged reply doesn't rebuild the list
  private version: number | null = null; // the notices_version last asked for
  private asked = 0; // counts requests, so a slow old reply can't overwrite a newer one

  /** Called every tick with the LiveState's notices_version; asks for the notices only when it has moved. */
  setVersion(version: number): void {
    if (version === this.version) return;
    this.version = version;
    void this.load();
  }

  /** Ask once, whatever the version: on each (re)connect, since a restarted backend counts from 0 again. */
  reload(): void {
    this.version = null;
  }

  private async load(): Promise<void> {
    const asked = ++this.asked;
    let body: PatrolNotices | null = null;
    try {
      body = await getNotices();
    } catch {
      body = null; // no backend: nothing shown rather than something old
    }
    if (asked !== this.asked) return; // a newer request went out meanwhile: its reply wins
    this.body = body;
    this.render();
  }

  private render(): void {
    const b = this.body;
    const key = b ? `${b.sent.length} ${b.sent[0]?.notice_id} ${JSON.stringify(b.planned)} ${b.scenario}` : '';
    if (key === this.shown) return;
    this.shown = key;
    $('notices').hidden = !b || (b.sent.length === 0 && b.planned.length === 0);
    if (!b) return;

    const next = b.planned[0];
    $('notices-next').replaceChildren(
      ...(next
        ? [el('b', `Next: ${KIND[next.kind]} at ${hhmm(next.due_at)}`), el('span', ' · will be re-checked against the latest forecast', 'quiet')]
        : []),
    );
    $('notices-next').title = next?.text ?? '';

    const rows = b.sent.slice(0, SHOWN).map((n) => {
      const row = el('li', '', `notice ${n.kind}`);
      const text = el('p', n.text);
      text.title = 'Click to show it all';
      text.onclick = () => row.classList.toggle('open'); // long ones show three lines until clicked
      row.append(el('span', `${hhmm(n.sent_at)} · ${KIND[n.kind]}`, 'head'), text);
      return row;
    });
    if (b.sent.length > SHOWN) rows.push(el('li', `${b.sent.length - SHOWN} older not shown`, 'notice quiet'));
    $('notices-list').replaceChildren(...rows);

    const a = b.assumptions;
    const mark = a.confirmed ? '' : ': assumed, not confirmed';
    const shift = a.shift_starts_at_scenario_start ? 'Shift start: the cold snap\'s start (demo)' : `Shift start ${a.shift_start_local}`;
    $('notices-assumed').textContent = `${shift}, heads-up ${a.heads_up_lead_min} min before a risk window, market closes ${a.market_closes_local}${mark}.`;
  }
}
