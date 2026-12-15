import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const BACKEND = process.env.YOVAHTI_BACKEND ?? 'http://127.0.0.1:8000';

// Big files stay out of git and out of the bundle: /twin/ is the gitignored data folder, /basis/ comes with three
const FOLDERS: Record<string, string> = {
  '/twin/': resolve(import.meta.dirname, '../data/derived/viewer'),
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
  plugins: [serveFolders()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: ['..'] }, // geodata/ is imported from the repo root
    proxy: {
      '/api': BACKEND,
      '/ws': { target: BACKEND, ws: true },
    },
  },
});
