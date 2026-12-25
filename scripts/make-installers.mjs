// Makes the installers in release/installers: a DMG for each kind of Mac, and a .deb for Kali, Debian and Ubuntu on Intel or AMD.
// Run it on a Mac after `npm run build`. Electron comes from its official releases, and @electron/get compares the checksums.
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadArtifact } from '@electron/get';
import { fillApp, linuxTerminal, makeMacApp, name, root, run, version } from './pack.mjs';

const out = join(root, 'release/installers');
const work = join(root, 'release/.work');
const electron = JSON.parse(readFileSync(join(root, 'node_modules/electron/package.json'), 'utf8')).version;
rmSync(out, { recursive: true, force: true });
rmSync(work, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(work);

async function unpackElectron(platform, arch) {
  const zip = await downloadArtifact({ version: electron, platform, arch, artifactName: 'electron' });
  const folder = join(work, `electron-${platform}-${arch}`);
  run('/usr/bin/ditto', ['-x', '-k', zip, folder]);
  return folder;
}

async function makeDmg(arch, label) {
  const folder = await unpackElectron('darwin', arch);
  const disk = join(work, `dmg-${arch}`);
  makeMacApp(join(folder, 'Electron.app'), join(disk, `${name}.app`), arch);
  symlinkSync('/Applications', join(disk, 'Applications'));
  const file = join(out, `Polymander-${version}-mac-${label}.dmg`);
  run('/usr/bin/hdiutil', ['create', '-quiet', '-volname', name, '-srcfolder', disk, '-fs', 'HFS+', '-format', 'ULFO', file]);
  rmSync(folder, { recursive: true });
  rmSync(disk, { recursive: true });
}

/** What Electron needs. Newer Debian versions renamed some packages, so both names are given. */
const DEPENDS = [
  'libc6 (>= 2.28)', 'libstdc++6', 'libgtk-3-0t64 | libgtk-3-0', 'libnss3', 'libnspr4', 'libasound2t64 | libasound2', 'libatk-bridge2.0-0t64 | libatk-bridge2.0-0',
  'libatk1.0-0t64 | libatk1.0-0', 'libatspi2.0-0t64 | libatspi2.0-0', 'libcups2t64 | libcups2', 'libcairo2', 'libdbus-1-3', 'libexpat1', 'libgbm1', 'libglib2.0-0t64 | libglib2.0-0',
  'libpango-1.0-0', 'libudev1', 'libx11-6', 'libxcb1', 'libxcomposite1', 'libxdamage1', 'libxext6', 'libxfixes3', 'libxkbcommon0', 'libxrandr2',
  'libsecret-tools', 'xdg-utils', 'tar', 'curl',
];

async function makeDeb() {
  const folder = await unpackElectron('linux', 'x64');
  const tree = join(work, 'deb');
  const app = join(tree, 'opt/polymander');
  const docs = join(tree, 'usr/share/doc/polymander');
  mkdirSync(join(app, '..'), { recursive: true });
  cpSync(folder, app, { recursive: true });
  rmSync(join(app, 'resources/default_app.asar'), { force: true });
  cpSync(join(app, 'electron'), join(app, 'polymander'));
  rmSync(join(app, 'electron'));
  const inside = join(app, 'resources/app');
  fillApp(inside, []);
  cpSync(join(await linuxTerminal(work), 'package/pty.node'), join(inside, 'node_modules/node-pty/prebuilds/linux-x64/pty.node'));

  mkdirSync(join(tree, 'usr/bin'), { recursive: true });
  symlinkSync('/opt/polymander/polymander', join(tree, 'usr/bin/polymander'));
  mkdirSync(join(tree, 'usr/share/applications'), { recursive: true });
  writeFileSync(join(tree, 'usr/share/applications/polymander.desktop'), `[Desktop Entry]
Type=Application
Name=${name}
Comment=Chat with models from several AI vendors in panels
Exec=/opt/polymander/polymander
Icon=polymander
Terminal=false
Categories=Utility;Development;
StartupWMClass=polymander
`);
  for (const size of [48, 128, 256, 512]) {
    const icons = join(tree, `usr/share/icons/hicolor/${size}x${size}/apps`);
    mkdirSync(icons, { recursive: true });
    run('/usr/bin/sips', ['-z', String(size), String(size), join(root, 'assets/icon.png'), '--out', join(icons, 'polymander.png')]);
  }
  mkdirSync(docs, { recursive: true });
  writeFileSync(join(docs, 'copyright'), `Polymander, https://github.com/idabic/Polymander
Copyright 2026 Ivan Dabic. Licensed under the Apache License, Version 2.0.
The licence is in /opt/polymander/resources/app/LICENSE, and in /usr/share/common-licenses/Apache-2.0 on Debian.

This package contains Electron and Chromium. Their licences are in
/opt/polymander/LICENSE and /opt/polymander/LICENSES.chromium.html.
The licences of the other libraries and the fonts are in
/opt/polymander/resources/app/dist/THIRD-PARTY-NOTICES.txt.
`);

  // Everything is readable for all users, and programs stay programs.
  const files = [];
  let bytes = 0;
  const walk = (path, inTree) => {
    for (const f of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, f.name);
      if (f.isSymbolicLink()) continue;
      const s = statSync(full);
      if (f.isDirectory()) { chmodSync(full, 0o755); walk(full, `${inTree}${f.name}/`); continue; }
      chmodSync(full, s.mode & 0o100 ? 0o755 : 0o644);
      bytes += s.size;
      files.push(`${createHash('md5').update(readFileSync(full)).digest('hex')}  ${inTree}${f.name}`);
    }
  };
  chmodSync(tree, 0o755);
  walk(tree, '');
  // Chromium's own sandbox helper has to belong to root with this mode. It is used where the system does not allow the newer kind of sandbox.
  chmodSync(join(app, 'chrome-sandbox'), 0o4755);

  const control = join(work, 'control');
  mkdirSync(control);
  writeFileSync(join(control, 'md5sums'), `${files.join('\n')}\n`);
  writeFileSync(join(control, 'control'), `Package: polymander
Version: ${version}
Architecture: amd64
Maintainer: idabic <idabic@users.noreply.github.com>
Installed-Size: ${Math.ceil(bytes / 1024)}
Depends: ${DEPENDS.join(', ')}
Recommends: gnome-keyring | kwalletmanager | keepassxc, fonts-dejavu-core
Section: utils
Priority: optional
Homepage: https://github.com/idabic/Polymander
Description: Chat with models from several AI vendors in panels
 A two-panel commander with a model for each chat. It can also run your own
 Claude Code in a panel, and set up Ollama for models on this computer.
`);
  chmodSync(control, 0o755);
  const pack = (from, to) => run('/usr/bin/tar', ['--format', 'gnutar', '--no-xattrs', '--no-mac-metadata', '--no-acls', '--no-fflags', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root', '-cJf', to, '-C', from, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  pack(tree, join(work, 'data.tar.xz'));
  pack(control, join(work, 'control.tar.xz'));

  // A .deb is a plain `ar` archive with these three files in this order.
  const parts = [Buffer.from('!<arch>\n')];
  for (const [file, data] of [['debian-binary', Buffer.from('2.0\n')], ['control.tar.xz', readFileSync(join(work, 'control.tar.xz'))], ['data.tar.xz', readFileSync(join(work, 'data.tar.xz'))]]) {
    const header = file.padEnd(16) + String(Math.floor(Date.now() / 1000)).padEnd(12) + '0'.padEnd(6) + '0'.padEnd(6) + '100644'.padEnd(8) + String(data.length).padEnd(10) + '`\n';
    parts.push(Buffer.from(header), data, Buffer.from(data.length % 2 ? '\n' : ''));
  }
  writeFileSync(join(out, `polymander_${version}_amd64.deb`), Buffer.concat(parts));
}

await makeDmg('arm64', 'apple-silicon');
await makeDmg('x64', 'intel');
await makeDeb();
if (!process.argv.includes('--keep')) rmSync(work, { recursive: true, force: true });
const sums = readdirSync(out).sort().map((f) => `${createHash('sha256').update(readFileSync(join(out, f))).digest('hex')}  ${f}`);
writeFileSync(join(out, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
console.log(`Made these files in ${out}:\n${sums.join('\n')}`);
