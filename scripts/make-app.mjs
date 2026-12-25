// Makes release/Polymander.app from the Electron copy in node_modules, for this Mac. See make-installers.mjs for other computers.
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeMacApp, name, root, run } from './pack.mjs';

const target = join(root, 'release', `${name}.app`);
// Built beside the old app and put in its place at the end, because the old one may be open.
// `--keep` leaves it here, to test it first.
const app = join(root, 'release/.new', `${name}.app`);
const previous = join(root, 'release/.previous');

makeMacApp(join(root, 'node_modules/electron/dist/Electron.app'), app);
// Opens a terminal with the parts inside the new app, because a wrong part shows only then.
run(join(app, 'Contents/MacOS', name), ['-e', `
  const pty = require(process.argv[1]).spawn('/bin/echo', ['it works'], {});
  let text = '';
  pty.onData((d) => { text += d; });
  pty.onExit(() => process.exit(text.includes('it works') ? 0 : 1));
`, join(app, 'Contents/Resources/app/node_modules/node-pty')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20000 });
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
