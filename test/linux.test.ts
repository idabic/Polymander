// The parts that only Linux uses, tested with stand-ins so that they run on a Mac too.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { zstdCompressSync } from 'node:zlib';
import { HubClient } from '../src/client/hub-client.ts';
import { LocalModels } from '../src/hub/local-models.ts';
import { KeyringSecrets } from '../src/hub/secrets.ts';
import { startHub } from '../src/hub/server.ts';
import { socketPath } from '../src/shared/paths.ts';

const TOOL = join(import.meta.dirname, 'fake-secret-tool.sh');
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'aic-linux-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the keyring keeps long values, replaces and deletes them, and never puts them in an argument', async (t) => {
  process.env.FAKE_KEYRING = folder(t);
  t.after(() => { delete process.env.FAKE_KEYRING; });
  const secrets = new KeyringSecrets('test', TOOL);
  const long = `ž "quotes"\n ${'x'.repeat(50_000)}`;
  assert.equal(await secrets.get('a'), null);
  await secrets.set('a', long);
  assert.equal(await secrets.get('a'), long);
  await secrets.set('a', 'short');
  assert.equal(await secrets.get('a'), 'short');
  await secrets.delete('a');
  await secrets.delete('a');
  assert.equal(await secrets.get('a'), null);
});

test('without a keyring the hub says why it does not start, and with one it keeps the chats', async (t) => {
  const dir = folder(t);
  for (const program of [TOOL, '/no/such/program']) {
    await assert.rejects(startHub({ dir, secrets: new KeyringSecrets('test', program) }), /keyring of this desktop is locked or not running/);
  }
  process.env.FAKE_KEYRING = folder(t);
  t.after(() => { delete process.env.FAKE_KEYRING; });
  for (const chats of [0, 1]) {
    const hub = await startHub({ dir, secrets: new KeyringSecrets('test', TOOL), vendors: () => [] });
    const client = await HubClient.open(socketPath(dir));
    assert.equal((await client.call('getState', {})).chats.length, chats);
    await client.call('createChat', {});
    client.close();
    await hub.close();
  }
});

test('Ollama for Linux is downloaded, compared with its checksum, unpacked in the home folder and started', async (t) => {
  const dir = folder(t);
  mkdirSync(join(dir, 'in/bin'), { recursive: true });
  mkdirSync(join(dir, 'in/lib'));
  writeFileSync(join(dir, 'in/bin/ollama'), 'x'.repeat(100_000), { mode: 0o755 });
  const archive = zstdCompressSync(execFileSync('tar', ['-c', '-f', '-', '-C', join(dir, 'in'), 'bin', 'lib'], { stdio: ['ignore', 'pipe', 'ignore'] }));
  let sum = 'f'.repeat(64);
  let running = false;
  const server = createServer((req, res) => {
    if (req.url === '/file') return void res.end(archive);
    if (req.url === '/release') {
      return void res.end(JSON.stringify({ assets: ['amd64', 'arm64'].map((a) => ({ name: `ollama-linux-${a}.tar.zst`, size: archive.length, digest: `sha256:${sum}`, browser_download_url: `${host}/file` })) }));
    }
    if (!running) return void req.socket.destroy();
    res.end('{"models":[]}');
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = join(dir, 'share/ollama');
  const launched: string[] = [];
  const local = new LocalModels({ system: 'linux', host, release: `${host}/release`, folders: [home], commands: [], free: async () => 5e10, launch: async (p) => { launched.push(p); running = true; } });
  t.after(() => { local.close(); server.closeAllConnections(); server.close(); });
  const until = async (ok: (s: Awaited<ReturnType<LocalModels['state']>>) => boolean) => {
    for (let i = 0; i < 300; i++) { const s = await local.state(); if (ok(s)) return s; await pause(20); }
    throw new Error(JSON.stringify(await local.state()));
  };
  await local.install();
  assert.match((await until((s) => s.problem !== '')).problem, /damaged or was changed/);
  assert.deepEqual(readdirSync(join(dir, 'share')), []);
  sum = createHash('sha256').update(archive).digest('hex');
  await local.install();
  await until((s) => s.program === 'running');
  assert.deepEqual(launched, [join(home, 'bin/ollama')]);
  assert.ok(existsSync(join(home, 'lib')));
  assert.deepEqual(readdirSync(join(dir, 'share')), ['ollama']);
});
