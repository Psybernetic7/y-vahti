// The City of Tampere's aerial photo, fetched by the dev server. Every piece that loads is also saved in
// data/derived/city-photo/ (gitignored), and from then on the saved copy is used, so a reload asks the city nothing.
// With CITY_PHOTO=online in the environment, the service comes first and the saved copy is only the backup.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

const WMS =
  'https://georaster.tampere.fi/geoserver/ows?service=WMS&version=1.3.0&request=GetMap&layers=georaster:tampere_2025_3878&styles=&crs=EPSG:3857&format=image/jpeg';
const FOLDER = resolve(import.meta.dirname, '../../data/derived/city-photo');
const WAIT_MS = 10_000;
const ONLINE_FIRST = process.env.CITY_PHOTO === 'online';

async function online(query: string): Promise<Buffer> {
  const r = await fetch(`${WMS}&${query}`, { signal: AbortSignal.timeout(WAIT_MS) });
  // The service reports its errors as XML with status 200
  if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) throw new Error(`The city's service answered ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export function city(): Plugin {
  return {
    name: 'yovahti-city-photo',
    configureServer(server) {
      server.middlewares.use('/aerial/city', async (req, res) => {
        const asked = new URL(req.url ?? '', 'http://localhost').searchParams;
        const box = (asked.get('bbox') ?? '').split(',').map(Number);
        const size = [asked.get('width'), asked.get('height')].map(Number);
        if (box.length !== 4 || ![...box, ...size].every(Number.isFinite) || size.some((s) => s < 1 || s > 4096)) {
          res.statusCode = 400;
          return res.end('Needs bbox, width and height');
        }
        const metres = box.map((m) => m.toFixed(2));
        const file = join(FOLDER, `${metres.join('_')}_${size.join('x')}.jpg`);
        let picture = !ONLINE_FIRST && existsSync(file) ? readFileSync(file) : null;
        let from = 'saved copy';
        if (!picture)
          try {
            picture = await online(`bbox=${metres}&width=${size[0]}&height=${size[1]}`);
            from = 'online';
            mkdirSync(FOLDER, { recursive: true });
            writeFileSync(file, picture);
          } catch (e) {
            if (!existsSync(file)) {
              res.statusCode = 502;
              return res.end(`The city's aerial photo did not load, and there is no saved copy: ${(e as Error).message}`);
            }
            picture = readFileSync(file);
          }
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Photo-From', from);
        res.end(picture);
      });
    },
  };
}
