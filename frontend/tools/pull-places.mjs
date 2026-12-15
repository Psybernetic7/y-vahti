// Asks Google once for our Warm Places and the businesses around them, for deciding which ones to use.
// Usage (from frontend/): node tools/pull-places.mjs   ->  ../data/places/google-places.json
// Takes 14 calls, at most 30 a day. Keeps what was filled in by hand in an earlier file: use_as_warm_place,
// and everything about our places that Google does not know. The file is for this computer only, see SETUP.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const OUT = '../data/places/google-places.json';
const CALLS = '.google-calls.json'; // the same counter as tools/google.ts
const LIMIT = 30;
const SQUARE = { lat: 61.4981, lon: 23.7605 };
const KINDS = ['restaurant', 'cafe', 'bar', 'bakery', 'night_club', 'store', 'shopping_mall', 'pharmacy', 'lodging', 'bank', 'museum', 'performing_arts_theater'];
const FIELDS = ['id', 'displayName', 'location', 'primaryTypeDisplayName', 'businessStatus', 'regularOpeningHours.weekdayDescriptions', 'regularOpeningHours.periods'];
const GENERIC = ['hotel', 'hotelli', 'grand', 'kebab', 'house', 'pizzeria', 'tampere']; // words that don't tell two places apart

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const key = /^GOOGLE_MAPS_KEY=(.*)$/m.exec(existsSync('.env.local') ? readFileSync('.env.local', 'utf8') : '')?.[1].trim();
if (!key) throw new Error('GOOGLE_MAPS_KEY is missing in .env.local');
const warm = json('../geodata/warm-places.geojson').features.map((f) => ({ ...f.properties, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));

const callsToday = () => {
  const day = new Date().toLocaleDateString('sv');
  const saved = existsSync(CALLS) ? json(CALLS) : {};
  return { map: 0, places: 0, ...(saved.day === day ? saved : { day }) };
};

async function nearby(types, { lat, lon }, radius) {
  const calls = callsToday();
  writeFileSync(CALLS, JSON.stringify({ ...calls, places: calls.places + 1 }));
  const r = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS.map((f) => `places.${f}`).join() },
    body: JSON.stringify({ languageCode: 'en', includedTypes: types, rankPreference: 'DISTANCE', locationRestriction: { circle: { center: { latitude: lat, longitude: lon }, radius } } }),
  });
  if (!r.ok) throw new Error(`Google refused the request (${r.status}), nothing saved`);
  return (await r.json()).places ?? [];
}

const named = warm.filter((p) => p.kind !== 'taxi');
const needed = 2 + named.length;
if (callsToday().places + needed > LIMIT) throw new Error(`This takes ${needed} calls, more than today's limit allows. Try again tomorrow.`);

const ranks = await nearby(['taxi_stand'], { ...SQUARE, lat: SQUARE.lat + 0.001 }, 700);
const businesses = await nearby(KINDS, SQUARE, 250);
for (const p of named) businesses.push(...(await nearby(KINDS, p, 150))); // the place itself and its neighbours
const found = new Map([...ranks, ...businesses].map((f) => [f.id, f]));

const metres = (p, f) => Math.hypot((p.lat - f.location.latitude) * 111_320, (p.lon - f.location.longitude) * 111_320 * Math.cos((p.lat * Math.PI) / 180));
const words = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !GENERIC.includes(w));
/** Google's listing of one of our Warm Places: close by, and for a named place with a word in common. */
const listing = (p) =>
  (p.kind === 'taxi' ? ranks.filter((f) => metres(p, f) < 60) : [...found.values()].filter((f) => metres(p, f) < 150 && words(f.displayName.text).some((w) => words(p.name).includes(w))))
    .sort((a, b) => metres(p, a) - metres(p, b))[0];
const ours = new Map(warm.flatMap((p) => (listing(p) ? [[listing(p).id, p]] : [])));

const earlier = existsSync(OUT) ? json(OUT).places : [];
const decided = new Map(earlier.map((p) => [p.place_id, p.use_as_warm_place]));
const places = [...found.values()].map((f) => {
  const own = ours.get(f.id);
  return {
    place_id: f.id,
    name: f.displayName.text,
    kind: f.primaryTypeDisplayName?.text ?? null,
    lat: f.location.latitude,
    lon: f.location.longitude,
    status: f.businessStatus ?? null,
    hours: f.regularOpeningHours?.weekdayDescriptions ?? null, // text; by hand: "24/7" or like "Mo-Su 10:00-22:00"
    periods: f.regularOpeningHours?.periods ?? null, // the same hours for programs; day 0 is Sunday
    in_our_warm_places: own ? { name: own.name, source: own.source, our_hours: own.opening_hours } : null,
    use_as_warm_place: decided.get(f.id) ?? null,
  };
});
// Our places that Google does not know keep only their name and place, for filling in by hand
for (const p of warm.filter((p) => !listing(p))) {
  const filledIn = earlier.find((e) => !e.place_id && e.in_our_warm_places?.source === p.source);
  places.push(
    filledIn ?? {
      place_id: null,
      name: p.name,
      kind: p.kind,
      lat: p.lat,
      lon: p.lon,
      status: null,
      hours: null,
      periods: null,
      in_our_warm_places: { name: p.name, source: p.source, our_hours: p.opening_hours },
      use_as_warm_place: null,
    },
  );
}
places.sort((a, b) => Number(!!b.in_our_warm_places) - Number(!!a.in_our_warm_places) || a.name.localeCompare(b.name));

const deleteBy = new Date();
deleteBy.setDate(deleteBy.getDate() + 30);
mkdirSync('../data/places', { recursive: true });
writeFileSync(
  OUT,
  JSON.stringify(
    {
      source: 'Google Places API (New)',
      fetched: new Date().toISOString(),
      note: "For review on this computer only: never commit or share. Google's terms allow keeping place_id for good and coordinates for 30 days, but not names or opening hours. Set use_as_warm_place to true or false.",
      delete_by: deleteBy.toLocaleDateString('sv'),
      places,
    },
    null,
    2,
  ),
);
console.log(`${places.length} places saved to ${OUT} with ${needed} calls; ${ours.size} of our ${warm.length} Warm Places found`);
