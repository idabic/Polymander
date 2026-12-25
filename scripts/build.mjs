// Bundles the hub, the app and the window into dist/.
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { notices } from './notices.mjs';

rmSync('dist', { recursive: true, force: true });

const node = {
  bundle: true, platform: 'node', target: 'node24', external: ['electron', 'node-pty'], legalComments: 'none', metafile: true, logLevel: 'warning',
};
// Some packages still call require(), which ES modules do not have by themselves.
const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" };

const built = await Promise.all([
  build({ ...node, format: 'esm', banner, entryPoints: ['src/hub/main.ts'], outfile: 'dist/hub/hub.mjs' }),
  build({ ...node, format: 'esm', banner, entryPoints: ['src/app/main.ts'], outfile: 'dist/app/main.mjs' }),
  build({ ...node, format: 'cjs', entryPoints: ['src/app/preload.ts'], outfile: 'dist/app/preload.cjs' }),
  build({
    bundle: true, platform: 'browser', target: 'chrome140', format: 'esm', metafile: true, logLevel: 'warning',
    entryPoints: ['src/window/window.ts', 'src/window/window.css'], outdir: 'dist/window',
    loader: { '.woff2': 'file', '.woff': 'file' }, assetNames: 'fonts/[name]',
  }),
]);
writeFileSync('dist/THIRD-PARTY-NOTICES.txt', notices(built.map((b) => b.metafile)));
cpSync('src/window/index.html', 'dist/window/index.html');
cpSync('assets/icon-small.png', 'dist/window/logo.png');
cpSync('assets/icon.png', 'dist/app/icon.png');
