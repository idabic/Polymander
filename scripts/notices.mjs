// Collects the licences of everything that esbuild put in the bundles, so that every copy of the app carries them.
import { existsSync, readFileSync, readdirSync } from 'node:fs';

/** Packages that do not ship their licence text. It comes from their own repository. */
const MISSING = { standardwebhooks: 'assets/licences/standardwebhooks.txt' };

export function notices(metafiles) {
  // node-pty is copied into the app and not bundled, so esbuild does not list it.
  const packages = new Set(['node-pty']);
  for (const { outputs } of metafiles) {
    for (const input of Object.values(outputs).flatMap((o) => Object.keys(o.inputs))) {
      const name = /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)?.[1];
      if (name) packages.add(name);
    }
  }
  const parts = [...packages].sort().map((name) => {
    const folder = `node_modules/${name}`;
    const { version, license } = JSON.parse(readFileSync(`${folder}/package.json`, 'utf8'));
    const files = readdirSync(folder).filter((f) => /^(licen[sc]e|notice|copying)/i.test(f)).map((f) => `${folder}/${f}`);
    if (!files.length && existsSync(MISSING[name] ?? '')) files.push(MISSING[name]);
    if (!files.length) throw new Error(`${name} has no licence file. Add its text to assets/licences.`);
    return `${'='.repeat(78)}\n${name} ${version} (${license})\n${'='.repeat(78)}\n\n${files.map((f) => readFileSync(f, 'utf8').trim()).join('\n\n')}\n`;
  });
  return `Polymander contains the software and fonts below. Their licences follow.\nElectron and Chromium have their own licence files beside this one, or in the main folder of the app on Linux.\n\n${parts.join('\n')}`;
}
