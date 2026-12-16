import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { city } from './tools/city';
import { google } from './tools/google';

const BACKEND = process.env.YOVAHTI_BACKEND ?? 'http://127.0.0.1:8000';

// The keys for the aerial photos live in .env.local, which git ignores. Only this server ever sees them.
const KEYS = loadEnv('', import.meta.dirname, ['MAPBOX_', 'GOOGLE_']);

// Big files stay out of git and out of the bundle: /twin/ and /places/ are in the gitignored data folder, /basis/ comes with three
const FOLDERS: Record<string, string> = {
  '/twin/': resolve(import.meta.dirname, '../data/derived/viewer'),
  '/places/': resolve(import.meta.dirname, '../data/places'),
  '/basis/': resolve(import.meta.dirname, 'node_modules/three/examples/jsm/libs/basis'),
};
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };

function serveFolders(): Plugin {
  return {
    name: 'yovahti-folders',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent((req.url ?? '').split('?')[0]);
        const prefix = Object.keys(FOLDERS).find((p) => url.startsWith(p));
        if (!prefix) return next();
        const root = FOLDERS[prefix];
        const file = normalize(join(root, url.slice(prefix.length)));
        if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404;
          return res.end('Not found');
        }
        res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
        res.setHeader('Content-Length', statSync(file).size);
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveFolders(), city(), google(KEYS.GOOGLE_MAPS_KEY ?? '')],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: ['..'] }, // geodata/ is imported from the repo root
    proxy: {
      '/api': BACKEND,
      '/ws': { target: BACKEND, ws: true },
      '/aerial/mapbox': {
        target: 'https://api.mapbox.com',
        changeOrigin: true,
        // Single pictures: without a credit card Mapbox blocks its tiles but allows 5000 of these a month
        rewrite: (path) => `${path.replace('/aerial/mapbox', '/styles/v1/mapbox/satellite-v9/static')}/1280x1280@2x?attribution=false&access_token=${KEYS.MAPBOX_TOKEN ?? ''}`,
      },
    },
  },
});
