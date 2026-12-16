// Cuts the temporary bridge by the dam out of the raw scan, with the bank up to the box that the square is cropped to.
// Usage (from frontend/): node tools/bridge.mjs   ->  ../data/derived/viewer/bridge.spz
import { execFileSync } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync, rmSync, writeSync } from 'node:fs';

const SRC = '../data/raw/realitytwin/RT_Export.ply';
const OUT = '../data/derived/viewer/bridge.spz';
const TMP = '../data/derived/viewer/_bridge.ply';
const ROW = 68;
// The bank beside the square's box, then around the bridge, in scan-local metres
const AREA = [[159, 185], [178, 185], [173, 195], [169, 206], [175, 210], [235, 231], [232, 242], [158.5, 218], [156, 227], [149, 227], [149, 216], [159, 216]];
const [LOW, HIGH] = [-98.6, -70];

const inside = (x, y) => AREA.reduce((c, [ax, ay], i) => {
  const [bx, by] = AREA[(i + 1) % AREA.length];
  return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !c : c;
}, false);

const fd = openSync(SRC, 'r');
const head = Buffer.alloc(4096);
readSync(fd, head, 0, 4096, 0);
const end = head.indexOf('end_header\n') + 'end_header\n'.length;
const total = Math.floor((fstatSync(fd).size - end) / ROW);
const kept = [];
const buf = Buffer.alloc(ROW * 200_000);
for (let done = 0; done < total; ) {
  const got = Math.floor(readSync(fd, buf, 0, buf.length, end + done * ROW) / ROW);
  for (let i = 0; i < got; i++) {
    const o = i * ROW;
    const [x, y, z] = [0, 4, 8].map((k) => buf.readFloatLE(o + k));
    // Opacity is stored as a logit: -2.2 is 0.1
    if (z > LOW && z < HIGH && buf.readFloatLE(o + 36) > -2.2 && inside(x, y) && !(x < 160 && y < 217)) kept.push(Buffer.from(buf.subarray(o, o + ROW)));
  }
  done += got;
}
const out = openSync(TMP, 'w');
writeSync(out, head.toString('latin1', 0, end).replace(/element vertex \d+/, `element vertex ${kept.length}`), null, 'latin1');
writeSync(out, Buffer.concat(kept));
closeSync(out);
execFileSync(process.execPath, ['node_modules/@playcanvas/splat-transform/bin/cli.mjs', '-w', TMP, OUT], { stdio: 'inherit' });
rmSync(TMP);
console.log(`${kept.length} splats`);
