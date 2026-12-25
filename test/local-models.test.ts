import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { LocalModels, fitFor, verify } from '../src/hub/local-models.ts';
import { Ollama } from '../src/hub/vendors/ollama.ts';
import type { LocalState } from '../src/shared/types.ts';
import { FakeOllama } from './fake-ollama.ts';

async function setUp(t: TestContext): Promise<{ fake: FakeOllama; local: LocalModels; until: (ok: (s: LocalState) => boolean) => Promise<LocalState>; seen: LocalState[] }> {
  const fake = await new FakeOllama().open();
  const local = new LocalModels({ ...fake.options, host: fake.host });
  const seen: LocalState[] = [];
  local.onState = (s) => seen.push(s);
  t.after(() => { local.close(); fake.close(); });
  const until = async (ok: (s: LocalState) => boolean): Promise<LocalState> => {
    for (let i = 0; i < 300; i++) {
      const s = await local.state();
      if (ok(s)) return s;
      await pause(20);
    }
    throw new Error(`Never happened: ${JSON.stringify(await local.state())}`);
  };
  return { fake, local, until, seen };
}
const leftovers = (): string[] => readdirSync(tmpdir()).filter((f) => f.startsWith('polymander-'));

test('Ollama is downloaded, checked, put in place and started, with progress', async (t) => {
  const { fake, local, until, seen } = await setUp(t);
  assert.equal((await local.state()).program, 'missing');
  fake.finish = false;
  await local.install();
  const half = await until((s) => (s.install?.done ?? 0) > 0);
  assert.equal(half.program, 'installing');
  assert.ok(half.install!.done < half.install!.total);
  fake.finish = true;
  await until((s) => s.program === 'running');
  assert.ok(existsSync(join(fake.apps, 'Ollama.app/Contents/fake')));
  assert.deepEqual(fake.launched, [join(fake.apps, 'Ollama.app')]);
  assert.ok(seen.some((s) => s.program === 'starting'));
  // Stopped is not the same as missing.
  fake.running = false;
  assert.equal((await local.state()).program, 'stopped');
  await assert.rejects(new Ollama(fake.host, fake.options).check(), /installed but not running/);
});

test('a cancelled or wrongly signed download leaves nothing behind', async (t) => {
  const before = leftovers();
  const { fake, local, until } = await setUp(t);
  await assert.rejects(new Ollama(fake.host, fake.options).check(), /not installed/);
  fake.finish = false;
  await local.install();
  await until((s) => (s.install?.done ?? 0) > 0);
  local.cancelInstall();
  assert.equal((await until((s) => s.program === 'missing')).problem, '');
  fake.finish = true;
  fake.signed = false;
  await local.install();
  assert.match((await until((s) => s.problem !== '')).problem, /not signed by Ollama/);
  assert.deepEqual([existsSync(join(fake.apps, 'Ollama.app')), fake.launched.length], [false, 0]);
  assert.deepEqual(leftovers(), before);
});

test('the real signature check refuses an app that is not from Ollama', async (t) => {
  const { fake } = await setUp(t);
  await assert.rejects(verify(join(fake.dir, 'zip/Ollama.app')));
  await assert.rejects(verify('/System/Applications/Calculator.app'));
});

test('models: advice for this computer, download with progress, cancel, errors, remove', async (t) => {
  const { fake, local, until } = await setUp(t);
  fake.running = true;
  const first = await local.state();
  assert.deepEqual([first.suggested[0]?.name, first.suggested[0]?.fit], ['qwen3.5:4b', 'good']);
  assert.equal(first.suggested.find((m) => m.name === 'gemma4:e2b')?.fit, 'tight');
  assert.equal(first.suggested.at(-1)?.fit, 'big');

  fake.finish = false;
  await local.pull('qwen3.5:4b');
  const [d] = (await until((s) => s.downloads[0]?.step === 'downloading')).downloads;
  assert.deepEqual([d?.done, d?.total], [1.65e9, 3.3e9]);
  local.cancelPull('qwen3.5:4b');
  assert.deepEqual([(await until((s) => !s.downloads.length)).problem, fake.cancelled], ['', ['qwen3.5:4b']]);

  fake.finish = true;
  await local.pull('ollama pull qwen3.5:4b');
  const done = await until((s) => s.models.length === 1);
  assert.equal(done.models[0]?.label, 'Qwen 3.5, 4B');
  assert.ok(!done.suggested.some((m) => m.name === 'qwen3.5:4b'));

  assert.deepEqual([(await local.lookUp('tiny')).name, (await local.lookUp('tiny')).fit], ['tiny:latest', 'good']);
  await local.pull('tiny');
  assert.match((await until((s) => s.problem !== '')).problem, /the disk is on fire/);
  await assert.rejects(local.pull('nosuch:1b'), /no model called nosuch:1b/);
  await assert.rejects(local.lookUp('../../etc'), /Write the name/);
  await assert.rejects(local.lookUp('gpt-oss:120b-cloud'), /cloud/);
  fake.freeSpace = 5e9;
  await assert.rejects(local.pull('qwen3.5:9b'), /not enough free disk space/);
  assert.deepEqual((await local.state()).downloads, []);

  await local.remove('qwen3.5:4b');
  assert.deepEqual((await local.state()).models, []);
});

test('an Ollama that is there already is started and never replaced', async (t) => {
  const { fake, local, until } = await setUp(t);
  mkdirSync(join(fake.apps, 'Ollama.app'));
  await local.install();
  await until((s) => s.program === 'running');
  assert.ok(!existsSync(join(fake.apps, 'Ollama.app/Contents')));
});

test('the advice grows with the memory of the Mac', () => {
  const gemma = 18.7e9;
  assert.deepEqual([16, 32, 64].map((n) => fitFor(gemma, n * 2 ** 30)), ['big', 'tight', 'good']);
});
