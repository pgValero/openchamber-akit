import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { parseManifestJson } from '@openchamber/sdk/schemas';

await build({
  entryPoints: ['src/panel.js'],
  outfile: 'panel/main.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  loader: { '.svg': 'text' },
});

await build({
  entryPoints: ['src/service.js'],
  outfile: 'service/main.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
});

const parsed = parseManifestJson(await readFile('package.json', 'utf8'));
if (!parsed.ok) {
  console.error(`package.json: ${parsed.code}: ${parsed.message}`);
  process.exit(1);
}
console.log('Built panel/main.js and service/main.js; manifest is valid.');
