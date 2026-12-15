// Surfaces for the market huts, painted once in a canvas when the first hut is drawn: weatherboard,
// snow and tent cloth. They are near white and seamless, and the hut's corner colours tint them, so
// one texture serves every paint colour. No lights are needed: like the scan, the shading is baked in.
import * as THREE from 'three';

/** Value noise that repeats every `px` by `py` cells, so the textures tile without a seam. */
function lattice(seed: number): (x: number, y: number, px: number, py: number) => number {
  const hash = (x: number, y: number) => {
    let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (x, y, px, py) => {
    const [x0, y0] = [Math.floor(x), Math.floor(y)];
    const [tx, ty] = [ease(x - x0), ease(y - y0)];
    const [a, b] = [((x0 % px) + px) % px, ((y0 % py) + py) % py];
    const [c, d] = [(a + 1) % px, (b + 1) % py];
    const top = hash(a, b) + (hash(c, b) - hash(a, b)) * tx;
    const bottom = hash(a, d) + (hash(c, d) - hash(a, d)) * tx;
    return top + (bottom - top) * ty;
  };
}

/** Fractal noise in 0..1 over u, v in 0..1, with `fx` by `fy` cells in the coarsest layer. */
function fbm(seed: number, layers: number): (u: number, v: number, fx: number, fy: number) => number {
  const n = lattice(seed);
  return (u, v, fx, fy) => {
    let [sum, amp, total] = [0, 1, 0];
    for (let i = 0; i < layers; i++) {
      const k = 2 ** i;
      sum += amp * n(u * fx * k, v * fy * k, fx * k, fy * k);
      total += amp;
      amp *= 0.5;
    }
    return sum / total;
  };
}

function paint(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  [c.width, c.height] = [w, h];
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, gr, b] = pixel(x, y);
      const i = (y * w + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r * 255));
      img.data[i + 1] = Math.max(0, Math.min(255, gr * 255));
      img.data[i + 2] = Math.max(0, Math.min(255, b * 255));
      img.data[i + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

const smooth = (a: number, b: number, t: number) => {
  const k = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

/** Painted horizontal weatherboard, BOARDS boards tall: each board shades the top of the one below,
 * its lower lip catches the light, and the paint shows grain, knots, butt joints, nails and wear. */
export const BOARDS = 4;
export function weatherboard(): THREE.CanvasTexture {
  const [W, H] = [1024, 64 * BOARDS];
  const grain = fbm(11, 4);
  const fine = fbm(12, 2);
  const wear = fbm(13, 5);
  const roll = lattice(14);
  const boards = Array.from({ length: BOARDS }, (_, i) => ({
    tone: 0.93 + 0.09 * roll(i, 1, 99, 99),
    joint: Math.floor(roll(i, 2, 99, 99) * W),
    knots: [0, 1].map((k) => ({ x: roll(i, 3 + k, 99, 99) * W, y: 0.35 + 0.4 * roll(i, 5 + k, 99, 99), on: roll(i, 7 + k, 99, 99) < 0.6 })),
  }));
  return paint(W, H, (x, y) => {
    const board = boards[Math.floor(y / 64)];
    const t = (y % 64) / 64; // 0 at the top edge of a board, 1 at its lip
    const [u, v] = [x / W, y / H];
    let l = 0.86 * board.tone;
    l += 0.2 * (grain(u, v, 4, 6 * BOARDS * 4) - 0.5); // long streaks along the board
    l += 0.06 * Math.sin((v * BOARDS * 9 + 3 * grain(u, v, 3, BOARDS * 2)) * Math.PI * 2); // growth rings under the paint
    l += 0.07 * (fine(u, v, 128, 32 * BOARDS) - 0.5);
    for (const k of board.knots) {
      if (!k.on) continue;
      const r = Math.hypot((x - k.x) / 9, (t - k.y) * 64 / 4);
      if (r < 2.4) l *= 0.82 + 0.18 * smooth(0.4, 2.4, r) + 0.04 * Math.sin(r * 6);
    }
    const worn = smooth(0.62, 0.75, wear(u, v, 5, 3 * BOARDS)) * (0.3 + 0.7 * smooth(0.6, 1, t)); // paint worn off near the lip
    l *= 1 - 0.5 * smooth(0.18, 0, t); // in the shadow of the board above
    if (t > 0.86 && t < 0.955) l *= 1.07; // lip in the light
    if (t > 0.955) l *= 0.38; // the gap
    const dx = Math.abs(((x - board.joint + W * 1.5) % W) - W / 2);
    if (dx < 1.2) l *= 0.45; // butt joint
    if ((dx > 5 && dx < 8 && Math.abs(t - 0.62) < 0.035) || (x % 205 < 3 && Math.abs(t - 0.62) < 0.035)) l *= 0.5; // nails
    // Bare wood where the paint is gone is greyer and warmer than the paint it tints
    return [l * (1 + 0.12 * worn), l * (0.97 + 0.08 * worn), l * (0.93 + 0.04 * worn)];
  });
}

/** Settled snow: soft drifts, wind streaks, a fine crust and a few glints. */
export function snow(): THREE.CanvasTexture {
  const S = 512;
  const drift = fbm(21, 4);
  const streak = fbm(22, 3);
  const crust = fbm(23, 2);
  const glint = lattice(24);
  return paint(S, S, (x, y) => {
    const [u, v] = [x / S, y / S];
    let l = 0.8 + 0.34 * (drift(u, v, 3, 3) - 0.5);
    // Faint wind ripples, slanted and bent so they do not read as a metal roof
    const ripple = Math.sin((v * 9 + u * 3 + 4 * drift(u, v, 2, 2) + 1.5 * streak(u, v, 4, 4)) * Math.PI * 2);
    l += 0.025 * ripple * smooth(0.5, 0.75, streak(u, v, 3, 3));
    l += 0.05 * (streak(u, v, 2, 14) - 0.5);
    l += 0.09 * (crust(u, v, 96, 96) - 0.5);
    if (crust(u, v, 256, 256) > 0.9) l *= 0.75; // grit and needles blown onto it
    if (glint(x, y, S, S) > 0.9975) l = 1;
    const blue = 1 + 0.12 * (0.85 - l); // the hollows take more of the sky
    return [l * 0.97, l * 0.99, l * Math.min(1.1, blue)];
  });
}

/** Tent canvas: welded panels about a metre wide, with sagging folds between the frame. */
export const PANELS = 4;
export function cloth(): THREE.CanvasTexture {
  const S = 512;
  const fold = fbm(31, 3);
  const weave = fbm(32, 2);
  const dirt = fbm(33, 4);
  return paint(S, S, (x, y) => {
    const [u, v] = [x / S, y / S];
    const p = (u * PANELS) % 1; // across a panel
    let l = 0.9 - 0.08 * Math.pow(Math.sin(p * Math.PI), 2) * (0.6 + 0.8 * fold(u, v, PANELS * 2, 2));
    l += 0.04 * (weave(u, v, 128, 128) - 0.5);
    l -= 0.1 * smooth(0.55, 1, v) * dirt(u, v, 6, 4); // splashes at the foot, which is the canvas bottom
    if (p < 0.012 || p > 0.988) l *= 0.7; // the weld
    else if (p < 0.025 || p > 0.975) l *= 1.05;
    return [l, l * 0.99, l * 0.96];
  });
}
