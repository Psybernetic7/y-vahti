// Finds where each street lamp's lights are in the scan, by sliding the lamp's known shape over the splats.
// Usage (from frontend/): node tools/lamps.mjs   ->  ../geodata/lamps.json
import { openSync, readSync, readFileSync, writeFileSync, fstatSync } from 'node:fs';
import proj4 from 'proj4';

const SRC = '../data/raw/realitytwin/RT_Export.ply';
const OUT = '../geodata/lamps.json';
const ROW = 68;
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const fit = json('../geodata/realitytwin-to-epsg3067.json');
const ground = json('../data/derived/viewer/ground.json');
const toWgs = proj4('+proj=utm +zone=35 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs', 'EPSG:4326');

// What each upright is was read from pictures of the splats around it
const FOUR = ['20', '21', '22', '25', '30', '31', '32', '33'];
const TWO = ['07', '10', '12', '14', '16', '19', '50', '52'];
const ONE = ['05', '08', '09', '11'];
// Tram masts: one street light at the end of an arm over the tracks
const MAST = ['34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '48', '49'];
const NOT_LAMPS = {
  flagpole: ['23', '24', '26', '27', '28', '29'],
  tree: ['47', '51'],
  nothing_clear: ['17', '18'],
  unsure: ['01', '02', '03', '04', '06', '13', '15'],
};
// Lamps in the scan that geodata/poles.geojson does not have, in scan-local metres
const EXTRA_TWO = [[-11.25, 101.75], [-9.25, 204.75], [-13.75, 118.75], [-24.75, 199.25], [-21.25, 168.75], [8.75, -30.75], [-16.25, 135.25]];
const EXTRA_ONE = [[57.25, 106.75], [63.75, 113.25], [61.75, 128.25]];

const s2 = fit.a ** 2 + fit.b ** 2;
const at = {};
for (const { properties: p } of json('../geodata/poles.geojson').features) {
  const [de, dn] = [p.e - fit.e0, p.n - fit.n0];
  at[p.pole_id] = [(fit.a * de - fit.b * dn) / s2, (fit.b * de + fit.a * dn) / s2];
}
const lamps = [
  ...[[FOUR, 4], [TWO, 2], [ONE, 1], [MAST, 'mast']].flatMap(([ids, n]) => ids.map((i) => ({ pole_id: `POLE_${i}`, n, near: at[`POLE_${i}`] }))),
  ...EXTRA_TWO.map((near) => ({ pole_id: null, n: 2, near })),
  ...EXTRA_ONE.map((near) => ({ pole_id: null, n: 1, near })),
].map((l) => ({ ...l, splats: [] }));

const BAND = { 4: [9.3, 10], 2: [7.2, 8.1], 1: [4.6, 5.8], mast: [8.6, 10.35] }; // height of the lights above the ground
const floor = (x, y) => ground.z[Math.floor(y - ground.y0) * ground.nx + Math.floor(x - ground.x0)];
const cells = new Map();
for (const l of lamps)
  for (let i = -2; i <= 2; i++)
    for (let j = -2; j <= 2; j++) {
      const k = `${Math.floor(l.near[0]) + i},${Math.floor(l.near[1]) + j}`;
      cells.set(k, [...(cells.get(k) ?? []), l]);
    }
const fd = openSync(SRC, 'r');
const head = Buffer.alloc(4096);
readSync(fd, head, 0, 4096, 0);
const end = head.indexOf('end_header\n') + 'end_header\n'.length;
const total = Math.floor((fstatSync(fd).size - end) / ROW);
const buf = Buffer.alloc(ROW * 200_000);
for (let done = 0; done < total; ) {
  const got = Math.floor(readSync(fd, buf, 0, buf.length, end + done * ROW) / ROW);
  for (let i = 0; i < got; i++) {
    const o = i * ROW, x = buf.readFloatLE(o), y = buf.readFloatLE(o + 4);
    for (const l of cells.get(`${Math.floor(x)},${Math.floor(y)}`) ?? []) {
      const z = buf.readFloatLE(o + 8) - floor(...l.near);
      const leaf = buf.readFloatLE(o + 24) - buf.readFloatLE(o + 32) > 0.6; // clearly more red than blue
      if (z > BAND[l.n][0] && z < BAND[l.n][1] && buf.readFloatLE(o + 36) > -1 && !leaf) l.splats.push([x, y, z]);
    }
  }
  done += got;
}

const mean = (v, k) => v.reduce((s, p) => s + p[k], 0) / v.length;
const lonLat = (x, y) => toWgs.forward([fit.a * x + fit.b * y + fit.e0, -fit.b * x + fit.a * y + fit.n0]).map((v) => +v.toFixed(7));
const middle = (v, k) => v.map((p) => p[k]).sort((a, b) => a - b)[v.length >> 1];
const out = [];
for (const l of lamps) {
  if (l.n === 'mast') {
    const body = l.splats.filter((p) => p[2] < 9.6 && Math.hypot(p[0] - l.near[0], p[1] - l.near[1]) < 1.6);
    const foot = [middle(body, 0), middle(body, 1)];
    const far = (p) => Math.hypot(p[0] - foot[0], p[1] - foot[1]);
    const arm = l.splats.filter((p) => p[2] > 9.7 && far(p) > 0.5 && far(p) < 1.3); // the outer half, where the light is
    const [x, y, z] = [0, 1, 2].map((k) => mean(arm, k));
    out.push({ pole_id: l.pole_id, foot: lonLat(...foot), lights: [[...lonLat(x, y), +z.toFixed(2)]] });
    console.log(l.pole_id, `mast, light ${far([x, y]).toFixed(2)} m out at ${z.toFixed(2)} m, splats ${arm.length}`);
    continue;
  }
  let best = { score: 0 };
  const arms = { 4: [0, 90, 180, 270], 2: [90, 270], 1: [0] }[l.n];
  const reach = { 4: 0.78, 2: 0.545, 1: 0 }[l.n];
  for (let turn = l.n > 1 ? 0 : 10; turn <= (l.n > 1 ? 20 : 10); turn += 2)
    for (let dx = -1.4; dx <= 1.4; dx += 0.05)
      for (let dy = -1.4; dy <= 1.4; dy += 0.05) {
        const heads = arms.map((a) => [l.near[0] + dx + reach * Math.cos(((a + turn) * Math.PI) / 180), l.near[1] + dy + reach * Math.sin(((a + turn) * Math.PI) / 180)]);
        const near = heads.map(([x, y]) => l.splats.filter((p) => Math.hypot(p[0] - x, p[1] - y) < 0.32));
        const score = Math.min(...near.map((v) => v.length)) + near.flat().length / 1000;
        if (score > best.score) best = { score, heads, near, turn };
      }
  const lights = best.near.map((v) => {
    const [x, y, z] = [0, 1, 2].map((k) => mean(v, k));
    return [...lonLat(x, y), +z.toFixed(2)];
  });
  out.push({ pole_id: l.pole_id, lights });
  const c = [0, 1].map((k) => mean(best.heads, k).toFixed(2));
  console.log(l.pole_id ?? '(new)', `centre ${c} heights ${lights.map((h) => h[2])} splats ${best.near.map((v) => v.length)} turn ${best.turn}`);
}
const notes = Object.fromEntries(Object.entries(NOT_LAMPS).map(([k, v]) => [k, v.map((i) => `POLE_${i}`)]));
const about = 'Street lamps in the Reality Twin scan, made by frontend/tools/lamps.mjs. lights: lon, lat and metres above the ground of each light. pole_id is null for lamps that poles.geojson does not have. foot: middle of a tram mast, whose light is on an arm beside it. not_lamps: what the other Poles in poles.geojson look like in the scan.';
writeFileSync(OUT, `{\n "description": ${JSON.stringify(about)},\n "lamps": [\n${out.map((l) => '  ' + JSON.stringify(l)).join(',\n')}\n ],\n "not_lamps": {\n${Object.entries(notes).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n }\n}\n`);
