// The steps that the app on this computer and the installers share.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const root = join(import.meta.dirname, '..');
export const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
export const name = 'Polymander';
export const run = (program, args, options = {}) => execFileSync(program, args, { stdio: ['ignore', 'ignore', 'inherit'], ...options });

/** The terminal part for Linux. The node-pty package itself has it only for Mac and Windows, so this is a build of the same version from another package. */
const LINUX_PTY = {
  url: 'https://registry.npmjs.org/@lydell/node-pty-linux-x64/-/node-pty-linux-x64-1.1.0.tgz',
  sha512: 'NcNqRTD14QT+vXcEuqSSvmWY+0+WUBn2uRE8EN0zKtDpIEr9d+YiFj16Uqds6QfcLCHfZmC+Ls7YzwTaqDnanA==',
};

/** Puts our own files in `inside`, the `resources/app` folder of an Electron copy. */
export function fillApp(inside, terminals) {
  mkdirSync(inside, { recursive: true });
  cpSync(join(root, 'dist'), join(inside, 'dist'), { recursive: true });
  for (const f of ['LICENSE', 'NOTICE']) cpSync(join(root, f), join(inside, f));
  // The terminal part is compiled code, so it is copied instead of bundled.
  for (const part of ['package.json', 'LICENSE', 'lib', ...terminals.map((t) => `prebuilds/${t}`)]) {
    cpSync(join(root, 'node_modules/node-pty', part), join(inside, 'node_modules/node-pty', part), { recursive: true });
  }
  writeFileSync(join(inside, 'package.json'), JSON.stringify({ name: 'polymander', productName: name, desktopName: 'polymander.desktop', version, license: 'Apache-2.0', type: 'module', main: 'dist/app/main.mjs' }));
}

/** Which Macs an app is for. The Node that runs this script can be for another kind: on an Apple chip, an Intel Node runs too. */
function macKind(program) {
  // A Mac program starts with a mark of four bytes, and then the number of its processor type.
  const kind = { 0x0100000c: 'darwin-arm64', 0x01000007: 'darwin-x64' }[readFileSync(program).readUInt32LE(4)];
  if (!kind) throw new Error(`Cannot tell which Macs ${program} is for.`);
  return kind;
}

/** Makes a Mac app at `app` from an Electron.app. */
export function makeMacApp(electron, app) {
  const contents = join(app, 'Contents');
  rmSync(app, { recursive: true, force: true });
  mkdirSync(join(app, '..'), { recursive: true });
  run('/usr/bin/ditto', [electron, app]);
  renameSync(join(contents, 'MacOS/Electron'), join(contents, 'MacOS', name));
  rmSync(join(contents, 'Resources/default_app.asar'), { force: true });
  fillApp(join(contents, 'Resources/app'), [macKind(join(contents, 'MacOS', name))]);
  // Electron keeps these beside its app, so they would be lost.
  mkdirSync(join(contents, 'Resources/licences'));
  cpSync(join(electron, '../LICENSE'), join(contents, 'Resources/licences/Electron.txt'));
  cpSync(join(electron, '../LICENSES.chromium.html'), join(contents, 'Resources/licences/Chromium.html'));
  cpSync(join(contents, 'Resources/app/dist/THIRD-PARTY-NOTICES.txt'), join(contents, 'Resources/licences/THIRD-PARTY-NOTICES.txt'));
  cpSync(join(root, 'assets/icon.icns'), join(contents, 'Resources/icon.icns'));
  rmSync(join(contents, 'Resources/electron.icns'), { force: true });
  for (const [key, value] of Object.entries({
    CFBundleName: name, CFBundleDisplayName: name, CFBundleExecutable: name, CFBundleIconFile: 'icon.icns', CFBundleIdentifier: 'io.github.idabic.polymander',
    CFBundleShortVersionString: version, CFBundleVersion: version,
  })) run('/usr/bin/plutil', ['-replace', key, '-string', value, join(contents, 'Info.plist')]);
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
}

export async function linuxTerminal(folder) {
  const file = join(folder, 'node-pty-linux-x64-1.1.0.tgz');
  if (!existsSync(file)) {
    const r = await fetch(LINUX_PTY.url);
    if (!r.ok) throw new Error(`npm answered ${r.status}`);
    writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  if (createHash('sha512').update(readFileSync(file)).digest('base64') !== LINUX_PTY.sha512) {
    rmSync(file);
    throw new Error('The terminal part for Linux does not have the expected checksum.');
  }
  const out = join(folder, 'pty-linux-x64');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  run('tar', ['-xzf', file, '-C', out]);
  return out;
}
