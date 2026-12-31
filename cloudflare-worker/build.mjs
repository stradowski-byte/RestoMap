import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workerSafetyPath = path.resolve(__dirname, 'src/urlSafety.worker.ts');
const distOut = path.resolve(__dirname, 'dist/worker.js');
const publicOut = path.resolve(__dirname, '../public/menumapa-worker.js');

await esbuild.build({
  entryPoints: [path.resolve(__dirname, 'src/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser', 'import', 'module', 'default'],
  outfile: distOut,
  minify: true,
  plugins: [
    {
      name: 'alias-url-safety-worker',
      setup(build) {
        build.onResolve({ filter: /^\.\/urlSafety$/ }, (args) => {
          if (args.resolveDir.endsWith('/server') || args.resolveDir.endsWith('\\server')) {
            return { path: workerSafetyPath };
          }
          return null;
        });
      },
    },
  ],
});

// Also publish a downloadable copy (pure parser code, zero secrets) with the static PWA
fs.mkdirSync(path.dirname(publicOut), { recursive: true });
fs.copyFileSync(distOut, publicOut);

console.log('Cloudflare Worker bundled -> cloudflare-worker/dist/worker.js & public/menumapa-worker.js');
