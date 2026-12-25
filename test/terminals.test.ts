// Claude Code panels, with a stand-in program. The real Claude Code is never started here.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { HubClient } from '../src/client/hub-client.ts';
import { MemorySecrets } from '../src/hub/secrets.ts';
import { startHub } from '../src/hub/server.ts';
import { socketPath } from '../src/shared/paths.ts';

const FAKE = join(import.meta.dirname, 'fake-claude.sh');

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'aic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'my project'));
  return dir;
}

async function open(t: TestContext, dir: string, find: () => Promise<string | null>, secrets = new MemorySecrets(), installClaude: string[] = ['/usr/bin/false']) {
  const hub = await startHub({ dir, secrets, vendors: () => [], findClaude: find, installClaude });
  const client = await HubClient.open(socketPath(dir));
  let closed = false;
  const close = async (): Promise<void> => { if (!closed) { closed = true; client.close(); await hub.close(); } };
  t.after(close);
  const shows = async (id: string, words: RegExp): Promise<string> => {
    for (let i = 0; i < 400; i++) {
      const { output } = await client.call('getTerminal', { id });
      if (words.test(output)) return output;
      await pause(20);
    }
    throw new Error(`Not on the screen: ${words}\n${(await client.call('getTerminal', { id })).output}`);
  };
  return { client, close, shows };
}

test('Claude Code runs in a real terminal, in the chosen folder and with a clean environment', async (t) => {
  const dir = folder(t);
  process.env.CLAUDECODE = '1';
  t.after(() => { delete process.env.CLAUDECODE; });
  const { client, close, shows } = await open(t, dir, async () => FAKE);
  let streamed = '';
  client.onEvent = (e) => {
    if (e.event !== 'terminalOutput') return;
    assert.equal(e.data.at, streamed.length);
    streamed += e.data.data;
  };
  const { id, name, state } = await client.call('openTerminal', { folder: join(dir, 'my project'), cols: 91, rows: 33 });
  assert.deepEqual([name, state], ['my project', 'running']);
  await shows(id, /FAKE CLAUDE args=\[\] folder=\[my project\] node=\[\] nested=\[\] tty=\[yes\]/);
  await client.call('terminalInput', { id, data: 'size\r' });
  await shows(id, /33 91/);
  await client.call('terminalResize', { id, cols: 120, rows: 40 });
  await client.call('terminalInput', { id, data: 'size\r' });
  await shows(id, /40 120/);
  assert.equal((await client.call('getTerminal', { id })).output, streamed);

  await client.call('terminalInput', { id, data: 'quit\r' });
  await shows(id, /Press Enter to start it, or C to continue/);
  assert.equal((await client.call('getState', {})).terminals[0]?.state, 'ended');
  await client.call('startTerminal', { id, continueLast: true });
  await shows(id, /args=\[--continue\]/);

  await client.call('terminalInput', { id, data: 'PRIVATE-WORDS\r' });
  await shows(id, /got PRIVATE-WORDS/);
  await close();
  // What is typed and shown in the terminal is never written to disk.
  for (const f of readdirSync(dir, { withFileTypes: true })) if (f.isFile()) assert.ok(!readFileSync(join(dir, f.name)).includes('PRIVATE'), f.name);
});

test('panels come back after a restart, and closing one ends the program', async (t) => {
  const dir = folder(t);
  const secrets = new MemorySecrets();
  const one = await open(t, dir, async () => FAKE, secrets);
  const { id } = await one.client.call('openTerminal', { folder: join(dir, 'my project') });
  await one.shows(id, /FAKE CLAUDE/);
  await one.close();

  const two = await open(t, dir, async () => FAKE, secrets);
  const [again] = (await two.client.call('getState', {})).terminals;
  assert.deepEqual([again?.id, again?.state], [id, 'ended']);
  await two.client.call('startTerminal', { id });
  await two.shows(id, /FAKE CLAUDE/);
  await two.client.call('closeTerminal', { id });
  assert.deepEqual((await two.client.call('getState', {})).terminals, []);
  await assert.rejects(two.client.call('getTerminal', { id }), /closed/);
});

test('a missing Claude Code or folder gives a clear answer', async (t) => {
  const dir = folder(t);
  let program: string | null = null;
  const { client, shows } = await open(t, dir, async () => program);
  await assert.rejects(client.call('openTerminal', { folder: join(dir, 'nowhere') }), /folder does not exist/);
  await assert.rejects(client.call('openTerminal', { folder: 'relative' }), /folder does not exist/);
  const t1 = await client.call('openTerminal', { folder: join(dir, 'my project') });
  assert.equal(t1.state, 'missing');
  await shows(t1.id, /not installed on this computer/);
  program = FAKE;
  assert.equal((await client.call('startTerminal', { id: t1.id })).state, 'running');
  await shows(t1.id, /FAKE CLAUDE/);
});

test('there is a projects folder from the first start, and it comes back only when it is opened', async (t) => {
  const dir = folder(t);
  const secrets = new MemorySecrets();
  const one = await open(t, dir, async () => FAKE, secrets);
  const { projects } = await one.client.call('getState', {});
  assert.equal(projects, join(dir, 'projects'));
  assert.ok(existsSync(projects));
  await one.close();
  rmSync(projects, { recursive: true });
  const two = await open(t, dir, async () => FAKE, secrets);
  assert.ok(!existsSync(projects));
  const { id } = await two.client.call('openTerminal', { folder: projects });
  await two.shows(id, /folder=\[projects\]/);
  assert.ok(existsSync(projects));
});

test('Claude Code is installed in the panel and starts there, and a failure can be tried again', async (t) => {
  const dir = folder(t);
  const program = join(dir, 'claude');
  const { client, shows } = await open(t, dir, async () => (existsSync(program) ? program : null), undefined, [join(import.meta.dirname, 'fake-install.sh'), program]);
  const work = join(dir, 'my project');
  const { id } = await client.call('openTerminal', { folder: work });
  const other = await client.call('openTerminal', { folder: work });
  await shows(id, /not installed on this computer yet[^]*Press Enter to install it here/);

  writeFileSync(`${program}.fail`, '');
  await client.call('installClaude', { id });
  await shows(id, /FAKE INSTALLER tty=\[yes\][^]*Download failed[^]*did not finish/);
  assert.equal((await client.call('getTerminal', { id })).terminal.state, 'missing');
  rmSync(`${program}.fail`);

  // Control C stops it, and only one panel installs at a time.
  writeFileSync(`${program}.wait`, '');
  await client.call('installClaude', { id });
  await assert.rejects(client.call('installClaude', { id: other.id }), /in another panel already/);
  await shows(id, /FAKE INSTALLER/);
  await client.call('terminalInput', { id, data: '\x03' });
  await shows(id, /did not finish/);
  rmSync(`${program}.wait`);

  await client.call('installClaude', { id });
  await shows(id, /FAKE CLAUDE args=\[\] folder=\[my project\]/);
  assert.equal((await client.call('getTerminal', { id })).terminal.state, 'running');
  // Asking again does nothing while Claude Code runs.
  await client.call('installClaude', { id });
  assert.equal((await client.call('getTerminal', { id })).terminal.state, 'running');
});
