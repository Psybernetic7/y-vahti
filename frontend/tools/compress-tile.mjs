// Makes a browser-sized copy of one Reality Twin building tile. Never writes to the original.
// Usage (from frontend/): node tools/compress-tile.mjs keskustori_tile3.glb
// Needs KTX-Software (ktx) on PATH or in C:\Program Files\KTX-Software\bin.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld } from '@gltf-transform/functions';
import sharp from 'sharp';

const RAW = resolve('../data/raw/realitytwin');
const OUT = resolve('../data/derived/viewer');
const SQUARE = [37, 84]; // middle of the Poles, Reality Twin local x, y
const NEAR_M = 350; // pieces closer than this keep more texture detail
const NEAR_PX = 1024;
const FAR_PX = 512;

const name = process.argv[2];
if (!name) throw new Error('Which tile? e.g. keskustori_tile3.glb');
mkdirSync(OUT, { recursive: true });
const tmp = resolve(OUT, `_tmp_${name}`);
const tmp2 = resolve(OUT, `_tmp2_${name}`);
const out = resolve(OUT, name);
const t0 = performance.now();
const log = (m) => console.log(`${((performance.now() - t0) / 1000).toFixed(1)}s  ${m}`);

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(resolve(RAW, name));
log(`read ${name}`);

const four = (v) => Math.max(4, Math.round(v / 4) * 4); // KTX2 blocks are 4x4
let near = 0;
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  // World bounds are in Reality Twin local metres, with the file's root rotation applied (z up)
  const { min, max } = getBounds(node);
  const dx = Math.max(min[0] - SQUARE[0], 0, SQUARE[0] - max[0]);
  const dy = Math.max(min[1] - SQUARE[1], 0, SQUARE[1] - max[1]);
  const isNear = Math.hypot(dx, dy) < NEAR_M;
  near += isNear ? 1 : 0;
  const limit = isNear ? NEAR_PX : FAR_PX;
  for (const prim of mesh.listPrimitives()) {
    const tex = prim.getMaterial()?.getBaseColorTexture();
    if (!tex) continue;
    const [w, h] = tex.getSize();
    const k = Math.min(1, limit / Math.max(w, h));
    const png = await sharp(tex.getImage()).removeAlpha().resize(four(w * k), four(h * k), { fit: 'fill' }).png({ compressionLevel: 1 }).toBuffer();
    tex.setImage(new Uint8Array(png)).setMimeType('image/png');
  }
}
log(`resized textures; ${near} pieces near the square`);

// Unlit materials don't use normals or tangents, so prune() drops them
await doc.transform(dedup(), weld(), prune({ keepAttributes: false }));
await io.write(tmp, doc);
log(`wrote temporary copy, ${(statSync(tmp).size / 1e6).toFixed(0)} MB`);

const env = { ...process.env, PATH: `C:\\Program Files\\KTX-Software\\bin${delimiter}${process.env.PATH}` };
const cli = resolve('node_modules/@gltf-transform/cli/bin/cli.js');
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'ignore', 'inherit'] });
run('etc1s', tmp, tmp2, '--quality', '200');
log('compressed textures to KTX2');
run('meshopt', tmp2, out, '--level', 'medium');
rmSync(tmp);
rmSync(tmp2);
log(`done: ${out}, ${(statSync(out).size / 1e6).toFixed(1)} MB (original ${(statSync(resolve(RAW, name)).size / 1e6).toFixed(0)} MB)`);
