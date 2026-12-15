// Opening hours in words, such as "open until 05:00". Reads the same simple forms of OpenStreetMap's
// opening_hours as backend/src/yovahti/warm_places.py: `24/7`, or rules like `Mo-Th 10:00-23:00` joined
// by `;` (replaces earlier rules for its days) or `,` (adds to them). Also reads Google's `periods`.

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const DAY = 1440; // minutes
const WEEK = 7 * DAY;
const RULE = /^((?:PH|[A-Z][a-z](?:-[A-Z][a-z])?)(?:,(?:PH|[A-Z][a-z](?:-[A-Z][a-z])?))*) (\d\d):(\d\d)-(\d\d):(\d\d)$/;
const helsinki = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

type Span = [number, number]; // opens and closes, in minutes from Monday 00:00
type Moment = { day: number; hour: number; minute: number }; // day 0 is Sunday
export type Period = { open: Moment; close?: Moment }; // no close: always open

/** The week's opening times, or null if the text is not one of the forms above. */
function parse(text: string): Span[] | null {
  if (text.trim() === '24/7') return [[0, WEEK]];
  const week: Span[][] = DAYS.map(() => []);
  const parts = text.trim().split(/(?<=\d)\s*([;,])\s*/);
  for (let i = 0; i < parts.length; i += 2) {
    const m = RULE.exec(parts[i]);
    if (!m) return null;
    const opens = Number(m[2]) * 60 + Number(m[3]);
    let closes = Number(m[4]) * 60 + Number(m[5]);
    if (closes <= opens) closes += DAY;
    for (const item of m[1].split(',')) {
      if (item === 'PH') continue; // no public holiday calendar here
      const [first, last] = item.split('-').map((d) => DAYS.indexOf(d));
      if (first < 0 || last < 0) return null;
      for (let k = 0; k <= ((last ?? first) - first + 7) % 7; k++) {
        const day = (first + k) % 7;
        if (parts[i - 1] !== ',') week[day] = [];
        week[day].push([day * DAY + opens, day * DAY + closes]);
      }
    }
  }
  return week.flat();
}

function fromPeriods(periods: Period[]): Span[] {
  const at = (m: Moment) => ((m.day + 6) % 7) * DAY + m.hour * 60 + m.minute;
  return periods.map(({ open, close }): Span => {
    if (!close) return [0, WEEK];
    return [at(open), at(close) > at(open) ? at(close) : at(close) + WEEK];
  });
}

const clock = (minute: number) => [Math.floor((minute % DAY) / 60), minute % 60].map((n) => String(n).padStart(2, '0')).join(':');

/** Whether a place is open at `now`, and until or from when. `open` is null when the hours are not known. */
export function openingNow(hours: string | Period[] | null, now: Date): { open: boolean | null; words: string } {
  const spans = typeof hours === 'string' ? parse(hours) : hours && fromPeriods(hours);
  if (!spans?.length) return { open: null, words: 'hours not known' };
  const part = Object.fromEntries(helsinki.formatToParts(now).map((p) => [p.type, p.value]));
  const minute = DAYS.indexOf(part.weekday.slice(0, 2)) * DAY + Number(part.hour) * 60 + Number(part.minute);

  // Last week, this week and next week in a row, with times that touch joined together
  const joined: Span[] = [];
  for (const [a, b] of [-WEEK, 0, WEEK].flatMap((w) => spans.map(([a, b]): Span => [a + w, b + w])).sort((p, q) => p[0] - q[0])) {
    const last = joined.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else joined.push([a, b]);
  }
  const current = joined.find(([a, b]) => a <= minute && minute < b);
  if (current) return { open: true, words: current[1] - minute >= WEEK ? 'open all day and night' : `open until ${clock(current[1])}` };
  const next = joined.find(([a]) => a > minute)![0];
  const sameDay = Math.floor(next / DAY) === Math.floor(minute / DAY);
  return { open: false, words: `closed, opens ${sameDay ? '' : `${DAYS[Math.floor(next / DAY) % 7]} `}${clock(next)}` };
}
