// Ground heights around the square, from the National Land Survey's 2 m elevation model. That model has no bridges,
// so their outlines come from OpenStreetMap, to be drawn as decks (src/bridges.ts).
// Usage (from frontend/): node tools/terrain.mjs   ->  ../geodata/terrain.json
// Needs NLS_API_KEY in .env.local (free, from https://omatili.maanmittauslaitos.fi/). Only for making the file again.
import { readFileSync, writeFileSync } from 'node:fs';
import proj4 from 'proj4';
import sharp from 'sharp';

const OUT = '../geodata/terrain.json';
const X0 = -1150, Y0 = -1000, STEP = 5, N = 461; // scan-local metres, the same area as the photo and the street map

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const fit = json('../geodata/realitytwin-to-epsg3067.json');
const toEN = (x, y) => [fit.a * x + fit.b * y + fit.e0, -fit.b * x + fit.a * y + fit.n0];
const fromEN = (e, n) => {
  const [de, dn, s] = [e - fit.e0, n - fit.n0, fit.a ** 2 + fit.b ** 2];
  return [(fit.a * de - fit.b * dn) / s, (fit.b * de + fit.a * dn) / s];
};
const key = /^NLS_API_KEY=(.*)$/m.exec(readFileSync('.env.local', 'utf8'))?.[1].trim();
if (!key) throw new Error('NLS_API_KEY is missing in .env.local');

// The elevation model, on whole 2 m steps of EPSG:3067
const far = X0 + STEP * (N - 1), top = Y0 + STEP * (N - 1);
const corners = [[X0, Y0], [far, Y0], [X0, top], [far, top]].map(([x, y]) => toEN(x, y));
const [e0, n0] = [0, 1].map((k) => Math.floor((Math.min(...corners.map((c) => c[k])) - 10) / 2) * 2);
const [e1, n1] = [0, 1].map((k) => Math.ceil((Math.max(...corners.map((c) => c[k])) + 10) / 2) * 2);
const r = await fetch(
  `https://avoin-karttakuva.maanmittauslaitos.fi/ortokuvat-ja-korkeusmallit/wcs/v2?service=WCS&version=2.0.1&request=GetCoverage&CoverageID=korkeusmalli_2m&SUBSET=E(${e0},${e1})&SUBSET=N(${n0},${n1})&format=image/tiff&geotiff:compression=None`,
  { headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` } },
);
if (!r.ok || !r.headers.get('content-type')?.startsWith('image/tiff')) throw new Error(`The elevation service answered ${r.status}`);
const { data, info } = await sharp(Buffer.from(await r.arrayBuffer())).raw({ depth: 'float' }).toBuffer({ resolveWithObject: true });
const px = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
const metres = (e1 - e0) / info.width;
function model(x, y) {
  const [e, n] = toEN(x, y);
  const c = (e - e0) / metres - 0.5, w = (n1 - n) / metres - 0.5;
  const [i, k] = [Math.floor(c), Math.floor(w)];
  const at = (a, b) => px[(b * info.width + a) * info.channels];
  return (at(i, k) * (1 - c + i) + at(i + 1, k) * (c - i)) * (1 - w + k) + (at(i, k + 1) * (1 - c + i) + at(i + 1, k + 1) * (c - i)) * (w - k);
}

// The scan and the model disagree by a constant: the height in the geodata file is good to 1.5 m only
const ground = json('../data/derived/viewer/ground.json');
const gaps = [];
for (let x = 0; x < 110; x += 2) for (let y = 0; y < 60; y += 2) gaps.push(ground.z[Math.floor(y - ground.y0) * ground.nx + Math.floor(x - ground.x0)] - model(x, y));
gaps.sort((a, b) => a - b);
const shift = gaps[gaps.length >> 1];

const z = new Float64Array(N * N);
for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) z[k * N + i] = model(X0 + i * STEP, Y0 + k * STEP) + shift;

// Bridges: flat decks from bank to bank. OpenStreetMap has the outline of most; the others get a strip along their way.
const toTm35 = proj4('EPSG:4326', '+proj=utm +zone=35 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
const BOX = '(61.489,23.738,61.510,23.783)';
const osm = await fetch('https://overpass-api.de/api/interpreter', {
  method: 'POST',
  headers: { 'User-Agent': 'terrain-script/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
  body: `data=${encodeURIComponent(`[out:json][timeout:60];(way["man_made"="bridge"]${BOX};way["bridge"]["highway"]${BOX};way["bridge"]["railway"]${BOX};);out tags geom;`)}`,
});
if (!osm.ok) throw new Error(`Overpass answered ${osm.status}`);
const WIDTH = { footway: 4, cycleway: 4, path: 4, service: 6, rail: 5, tram: 4 };
const apart = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]);
const inside = ([x, y], ring) => ring.reduce((c, [ax, ay], i) => {
  const [bx, by] = ring[(i + 1) % ring.length];
  return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !c : c;
}, false);
const all = (await osm.json()).elements.map((w) => ({ tags: w.tags, line: w.geometry.map((p) => fromEN(...toTm35.forward([p.lon, p.lat]))) }));
const usable = all.filter((w) => w.line.every(([x, y]) => x > X0 + 10 && x < far - 10 && y > Y0 + 10 && y < top - 10));
const outlines = usable.filter((w) => w.tags.man_made).map((w) => w.line.slice(0, -1));
const ways = usable.filter((w) => !w.tags.man_made && !['steps', 'proposed'].includes(w.tags.highway) && apart(w.line[0], w.line.at(-1)) > 8);
const middle = (line) => (line.length > 2 ? line[line.length >> 1] : [(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2]);
const OVER = 5; // metres that a deck reaches onto the bank, because the ground grid rounds the bank off

// Opened in summer 2026, after the city's aerial photo, which shows water there: the temporary bridge beside the dam
// (until 2028) and two others. They get a plain surface.
const isNew = (tags) => /Väliaikainen silta/.test(tags.note ?? '') || ['Vesitehtaansilta', 'Särkänsilta'].includes(tags.name);

const bridges = [];
/** The outline with a height for every corner, sloping evenly from a to b, the ends of the bridge. */
function deck(ring, a, b, tags) {
  const long = apart(a, b);
  const [ux, uy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  const at = ring.map(([x, y]) => (x - a[0]) * ux + (y - a[1]) * uy);
  const [first, last] = [Math.min(...at), Math.max(...at)];
  // The bank is the highest ground just behind each end, in the middle of the bridge
  const bank = (from, way) => Math.max(...[0, 1.5, 3].map((d) => model(a[0] + ux * (from + way * (OVER + d)), a[1] + uy * (from + way * (OVER + d))))) + shift;
  const [za, zb] = [bank(first, -1), bank(last, 1)];
  const corners = ring.map(([x, y], i) => {
    const push = at[i] - first < long * 0.15 ? -OVER : last - at[i] < long * 0.15 ? OVER : 0;
    const t = (at[i] - first) / (last - first);
    return [x + ux * push, y + uy * push, za + (zb - za) * t].map((v) => Math.round(v * 100) / 100);
  });
  bridges.push({ plain: isNew(tags), corners });
}
for (const ring of outlines) {
  const along = ways.filter((w) => inside(middle(w.line), ring)).sort((p, q) => apart(q.line[0], q.line.at(-1)) - apart(p.line[0], p.line.at(-1)))[0];
  if (along) deck(ring, along.line[0], along.line.at(-1), along.tags);
}
for (const { line, tags } of ways) {
  if (outlines.some((ring) => inside(middle(line), ring))) continue;
  const half = (parseFloat(tags.width) || WIDTH[tags.highway ?? tags.railway] || 9) / 2;
  const side = (s) => line.map((p, i) => {
    const [q, r] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
    const d = apart(q, r);
    return [p[0] - ((r[1] - q[1]) / d) * half * s, p[1] + ((r[0] - q[0]) / d) * half * s];
  });
  deck([...side(1), ...side(-1).reverse()], line[0], line.at(-1), tags);
}

const [low, high] = z.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
writeFileSync(
  OUT,
  JSON.stringify(
    {
      description: 'Ground height around Keskustori on a grid in scan-local metres: z = low + value / 100, rows from south to north. Values are little-endian 16-bit numbers in base64. bridges: the corners of each deck, x, y, z, and whether it is newer than the aerial photo (plain). Made by frontend/tools/terrain.mjs.',
      attribution: 'Contains data from the National Land Survey of Finland Elevation model 2 m 12/2026 (CC BY 4.0). Bridges: © OpenStreetMap contributors (ODbL).',
      x0: X0,
      y0: Y0,
      step: STEP,
      n: N,
      low,
      bridges,
      z: Buffer.from(Uint16Array.from(z, (v) => Math.round((v - low) * 100)).buffer).toString('base64'),
    },
    null,
    1,
  ),
);
const iqr = gaps[Math.floor(gaps.length * 0.75)] - gaps[Math.floor(gaps.length * 0.25)];
console.log(`heights ${low.toFixed(1)} to ${high.toFixed(1)}, ${bridges.length} bridges (${bridges.filter((b) => b.plain).length} newer than the photo); scan minus model ${shift.toFixed(2)} m, middle half within ${iqr.toFixed(2)} m`);
