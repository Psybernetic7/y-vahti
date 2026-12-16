// Works out ground height on a 1 m grid around the Poles from the scan, so items sit on the paving.
// Usage (from frontend/): node tools/ground.mjs   ->  ../data/derived/viewer/ground.json
import { openSync, readSync, writeFileSync, fstatSync } from 'node:fs';

const SRC = '../data/raw/realitytwin/RT_Export.ply';
const OUT = '../data/derived/viewer/ground.json';
const X0 = -85, Y0 = -49, NX = 245, NY = 266; // same area as the splat crop
const ROW = 68;

const fd = openSync(SRC, 'r');
const head = Buffer.alloc(4096);
readSync(fd, head, 0, 4096, 0);
const end = head.indexOf('end_header\n') + 'end_header\n'.length;
const total = Math.floor((fstatSync(fd).size - end) / ROW);

const cells = Array.from({ length: NX * NY }, () => []);
const buf = Buffer.alloc(ROW * 200_000);
for (let done = 0; done < total; ) {
  const got = Math.floor(readSync(fd, buf, 0, buf.length, end + done * ROW) / ROW);
  for (let i = 0; i < got; i++) {
    const o = i * ROW;
    const cx = Math.floor(buf.readFloatLE(o) - X0), cy = Math.floor(buf.readFloatLE(o + 4) - Y0);
    if (cx < 0 || cy < 0 || cx >= NX || cy >= NY || buf.readFloatLE(o + 36) < 0) continue; // outside, or mostly see-through
    cells[cy * NX + cx].push(buf.readFloatLE(o + 8));
  }
  done += got;
}

// A low percentile per cell ignores trees and people above the paving; the median filter then drops odd cells
const low = cells.map((z) => (z.length < 10 ? NaN : z.sort((a, b) => a - b)[Math.floor(z.length * 0.1)]));
const median = (v) => v.sort((a, b) => a - b)[v.length >> 1];
const all = median(low.filter(Number.isFinite));
const out = low.map((_, i) => {
  const cx = i % NX, cy = (i / NX) | 0, near = [];
  for (let r = 2; r <= 12 && near.length < 5; r += 5)
    for (let y = Math.max(0, cy - r); y <= Math.min(NY - 1, cy + r); y++)
      for (let x = Math.max(0, cx - r); x <= Math.min(NX - 1, cx + r); x++)
        if (Number.isFinite(low[y * NX + x])) near.push(low[y * NX + x]);
  return Math.round((near.length ? median(near) : all) * 100) / 100;
});
// seen: 1 where the scan has the spot, 0 where the height is only filled in from around it
const seen = low.map((z) => (Number.isFinite(z) ? 1 : 0)).join('');
writeFileSync(OUT, JSON.stringify({ x0: X0, y0: Y0, nx: NX, ny: NY, step: 1, median: all, z: out, seen }));
console.log(`${total} splats, median ground z ${all.toFixed(2)}, empty cells ${low.filter(Number.isNaN).length}`);
