// Builds the extension into dist/:
//   - React pages (side panel, options) with Vite
//   - service worker (ES module) and content scripts (classic IIFE scripts) with esbuild
//   - manifest.json and icons copied as-is
// Usage: node scripts/build.mjs [--watch]
import { build as viteBuild } from 'vite';
import * as esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  target: 'chrome125',
  sourcemap: true,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
};

const entries = [
  { entryPoints: [join(root, 'src/host/service-worker.ts')], outfile: join(dist, 'service-worker.js'), format: 'esm' },
  { entryPoints: [join(root, 'src/content/page-tools.ts')], outfile: join(dist, 'content/page-tools.js'), format: 'iife' },
  { entryPoints: [join(root, 'src/content/overlay.ts')], outfile: join(dist, 'content/overlay.js'), format: 'iife' },
];

async function copyStatic() {
  await mkdir(dist, { recursive: true });
  await cp(join(root, 'manifest.json'), join(dist, 'manifest.json'));
  await cp(join(root, 'public/icons'), join(dist, 'icons'), { recursive: true });
}

await rm(dist, { recursive: true, force: true });
await copyStatic();

if (watch) {
  for (const entry of entries) {
    const ctx = await esbuild.context({ ...common, ...entry });
    await ctx.watch();
  }
  await viteBuild({ configFile: join(root, 'vite.config.ts'), build: { watch: {} }, mode: 'development' });
} else {
  await Promise.all(entries.map((entry) => esbuild.build({ ...common, ...entry })));
  await viteBuild({ configFile: join(root, 'vite.config.ts'), logLevel: 'warn' });
  console.log('Built extension into dist/');
}
