// Makes release/Polymander.app from the Electron copy in node_modules, for this Mac. See make-installers.mjs for other computers.
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeMacApp, name, root } from './pack.mjs';

const target = join(root, 'release', `${name}.app`);
// Built beside the old app and put in its place at the end, because the old one may be open.
// `--keep` leaves it here, to test it first.
const app = join(root, 'release/.new', `${name}.app`);
const previous = join(root, 'release/.previous');

makeMacApp(join(root, 'node_modules/electron/dist/Electron.app'), app, process.arch);
if (process.argv.includes('--keep')) console.log(`Made ${app}`);
else {
  if (existsSync(target)) {
    rmSync(join(previous, `${name}.app`), { recursive: true, force: true });
    mkdirSync(previous, { recursive: true });
    renameSync(target, join(previous, `${name}.app`));
  }
  renameSync(app, target);
  console.log(`Made ${target}. If the app is open, quit it and open it again.`);
}
