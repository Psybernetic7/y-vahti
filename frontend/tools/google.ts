// Google's satellite map, fetched by the dev server so the key never reaches the page.
// Every call is counted in .google-calls.json and refused above a daily limit, so a mistake can't run up a bill.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

/** Calls a day. Google gives 100,000 map tiles a month for free. */
const LIMIT = 1000;
const CALLS = resolve(import.meta.dirname, '../.google-calls.json'); // tools/pull-places.mjs counts its searches here too
const TILES = 'https://tile.googleapis.com';
const SQUARE = { lat: 61.4981, lon: 23.7605 };

class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const today = () => new Date().toLocaleDateString('sv');
function callsToday(): { day: string; map: number } {
  const saved = existsSync(CALLS) ? JSON.parse(readFileSync(CALLS, 'utf8')) : {};
  return saved.day === today() ? saved : { day: today(), map: 0 };
}

export function google(key: string): Plugin {
  async function call(url: string, init?: RequestInit): Promise<Response> {
    if (!key) throw new Refused(403, 'Google needs GOOGLE_MAPS_KEY in frontend/.env.local');
    const calls = callsToday();
    if (calls.map >= LIMIT) throw new Refused(429, `Today's limit of ${LIMIT} Google calls is reached`);
    writeFileSync(CALLS, JSON.stringify({ ...calls, map: calls.map + 1 }));
    const r = await fetch(url, init);
    if (!r.ok && r.status !== 304) throw new Refused(r.status, `Google refused the request (${r.status})`);
    return r;
  }

  // One session serves all tiles for two weeks. It comes with the credit line that Google wants on the page.
  let session: Promise<{ token: string; expires: number; copyright: string }> | null = null;
  async function startSession() {
    const r = await call(`${TILES}/v1/createSession?key=${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapType: 'satellite', language: 'en-US', region: 'FI' }),
    });
    const { session: token, expiry } = await r.json();
    const { lat, lon } = SQUARE;
    const view = `zoom=16&north=${lat + 0.01}&south=${lat - 0.01}&east=${lon + 0.02}&west=${lon - 0.02}`;
    const info = await call(`${TILES}/tile/v1/viewport?session=${token}&key=${key}&${view}`);
    return { token, expires: Number(expiry) * 1000, copyright: (await info.json()).copyright as string };
  }
  async function currentSession() {
    if (session && (await session).expires < Date.now() + 60_000) session = null;
    session ??= startSession().catch((e) => {
      session = null;
      throw e;
    });
    return session;
  }

  return {
    name: 'yovahti-google',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '', 'http://localhost');
        try {
          const tile = url.pathname.match(/^\/aerial\/google\/(\d+)\/(\d+)\/(\d+)\.jpg$/); // zoom, row, column
          if (tile) {
            const [, zoom, row, col] = tile;
            const { token } = await currentSession();
            const seen = req.headers['if-none-match'];
            const r = await call(`${TILES}/v1/2dtiles/${zoom}/${col}/${row}?session=${token}&key=${key}`, seen ? { headers: { 'If-None-Match': seen } } : {});
            res.statusCode = r.status;
            // The browser may keep a tile for as long as Google says, a day at present; nothing is saved here
            for (const h of ['content-type', 'cache-control', 'etag']) if (r.headers.has(h)) res.setHeader(h, r.headers.get(h)!);
            return res.end(Buffer.from(await r.arrayBuffer()));
          }
          if (url.pathname === '/google/credit') {
            const { copyright } = await currentSession();
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            return res.end(JSON.stringify({ copyright, calls: callsToday().map }));
          }
        } catch (e) {
          res.statusCode = e instanceof Refused ? e.status : 502;
          return res.end(e instanceof Refused ? e.message : 'Google could not be reached');
        }
        next();
      });
    },
  };
}
