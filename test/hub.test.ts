// The hub over its real socket, with fake vendors.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { HubClient } from '../src/client/hub-client.ts';
import { redact } from '../src/hub/errors.ts';
import { history } from '../src/hub/hub.ts';
import { MemorySecrets, KeychainSecrets, type SecretStore } from '../src/hub/secrets.ts';
import { startHub } from '../src/hub/server.ts';
import { Claude } from '../src/hub/vendors/claude.ts';
import { keyName } from '../src/hub/vendors/index.ts';
import type { VendorModule } from '../src/hub/vendors/types.ts';
import { socketPath } from '../src/shared/paths.ts';
import type { HubEvent } from '../src/shared/protocol.ts';
import type { ChatSummary, Message } from '../src/shared/types.ts';
import { FakeVendor } from './fake-vendor.ts';
import { forgetKey } from './forget-key.ts';

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'aic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function open(t: TestContext, dir: string, vendors: VendorModule[], secrets: SecretStore = new MemorySecrets()) {
  const hub = await startHub({ dir, secrets, vendors: () => vendors });
  const client = await HubClient.open(socketPath(dir));
  const events: HubEvent[] = [];
  const watchers = new Set<() => void>();
  client.onEvent = (e) => { events.push(e); for (const w of watchers) w(); };
  /** Waits until the hub has sent an event that fits. */
  const until = (fits: (e: HubEvent) => boolean): Promise<HubEvent> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { watchers.delete(look); reject(new Error('The event did not come')); }, 5000);
    const look = (): void => {
      const e = events.find(fits);
      if (e) { clearTimeout(timer); watchers.delete(look); resolve(e); }
    };
    watchers.add(look);
    look();
  });
  const ended = async (chatId: string, count: number): Promise<Message> => {
    await until((e) => e.event === 'chat' && e.data.id === chatId && e.data.state !== 'writing' && events.filter((x) => x.event === 'message' && x.data.chatId === chatId && x.data.role === 'assistant' && x.data.state !== 'writing').length >= count);
    return (await client.call('getChat', { chatId })).messages.at(-1)!;
  };
  let closed = false;
  const close = async (): Promise<void> => { if (!closed) { closed = true; client.close(); await hub.close(); } };
  t.after(close);
  return { client, events, until, ended, close };
}

const ref = (vendor: string, n: string) => ({ vendor, model: `${vendor}-${n}`, label: `${vendor} ${n}` });

test('a chat streams, and the next model sees the earlier messages', async (t) => {
  const { client, events, ended } = await open(t, folder(t), [new FakeVendor('red', 'Red'), new FakeVendor('blue', 'Blue', 'plan')]);
  const chat = await client.call('createChat', { model: ref('red', 'one') });
  await client.call('send', { chatId: chat.id, text: 'What is the capital of France?' });
  const first = await ended(chat.id, 1);
  assert.equal(first.state, 'done');
  assert.equal(first.costUsd, 0.0125);
  const streamed = events.filter((e) => e.event === 'delta').map((e) => (e.data as { text: string }).text).join('');
  assert.equal(streamed, first.text);

  await client.call('setChatModel', { chatId: chat.id, model: ref('blue', 'two') });
  await client.call('send', { chatId: chat.id, text: 'And of Spain?' });
  const second = await ended(chat.id, 2);
  assert.match(second.text, /blue-two\*\* saw 3 messages/);
  assert.match(second.text, /user: What is the capital of France\?/);
  assert.match(second.text, /assistant: \*\*red-one/);
  assert.equal(second.costUsd, null);

  const { chats } = await client.call('getState', {});
  assert.equal(chats[0]!.title, 'What is the capital of France?');
  assert.equal(chats[0]!.costUsd, 0.0125);
  assert.equal(chats[0]!.unpricedTokens, 120);
});

test('stopping keeps the partial text, and other chats go on', async (t) => {
  const { client, until, ended } = await open(t, folder(t), [new FakeVendor('red', 'Red')]);
  const a = await client.call('createChat', { model: ref('red', 'one') });
  const b = await client.call('createChat', { model: ref('red', 'one') });
  await client.call('send', { chatId: a.id, text: 'slow one' });
  await client.call('send', { chatId: b.id, text: 'slow two' });
  await until((e) => e.event === 'delta' && e.data.chatId === a.id && e.data.text === 'word5 ');
  await assert.rejects(client.call('send', { chatId: a.id, text: 'again' }), /still writing/);

  // A window that opens a chat in the middle of a reply gets all of its text.
  const live = (await client.call('getChat', { chatId: a.id })).messages.at(-1)!;
  assert.equal(live.state, 'writing');
  assert.match(live.text, /^word1 .*word5 /);

  await client.call('stop', { chatId: a.id });
  const m = await ended(a.id, 1);
  assert.equal(m.state, 'stopped');
  assert.match(m.text, /^word1 word2 /);
  assert.equal((await client.call('getChat', { chatId: a.id })).chat.costIncomplete, true);
  const state = (await client.call('getState', {})).chats.find((c: ChatSummary) => c.id === b.id);
  assert.equal(state?.state, 'writing');
});

test('problems are shown in the chat and the partial text stays', async (t) => {
  const red = new FakeVendor('red', 'Red');
  const { client, ended } = await open(t, folder(t), [red]);
  const chat = await client.call('createChat', { model: ref('red', 'one') });
  await client.call('send', { chatId: chat.id, text: 'fail please' });
  const failed = await ended(chat.id, 1);
  assert.deepEqual([failed.state, failed.text], ['error', 'Some words']);
  assert.match(failed.note, /did not accept the key/);

  await client.call('send', { chatId: chat.id, text: 'cut please' });
  assert.equal((await ended(chat.id, 2)).state, 'cut');

  red.offline = true;
  await client.call('send', { chatId: chat.id, text: 'hello' });
  assert.equal((await ended(chat.id, 3)).note, 'Red is not running.');
  const { models, problems } = await client.call('listModels', { refresh: true });
  assert.deepEqual([models.length, problems[0]?.message], [0, 'Red is not running.']);
});

test('chats, settings and layout are still there after a restart', async (t) => {
  const dir = folder(t);
  const secrets = new MemorySecrets();
  const layout = { listWidth: 30, listHidden: true, panes: [{ chatId: 'x', size: 2 }, { chatId: null, size: 1 }] };
  const one = await open(t, dir, [new FakeVendor('red', 'Red')], secrets);
  const chat = await one.client.call('createChat', { model: ref('red', 'one') });
  await one.client.call('setSettings', { theme: 'grey', defaultModel: ref('red', 'two'), layout });
  await one.client.call('send', { chatId: chat.id, text: 'slow story' });
  await one.until((e) => e.event === 'delta' && e.data.text === 'word3 ');
  await one.close();

  const two = await open(t, dir, [new FakeVendor('red', 'Red')], secrets);
  const state = await two.client.call('getState', {});
  assert.deepEqual(state.settings, { theme: 'grey', defaultModel: ref('red', 'two'), layout });
  const { messages } = await two.client.call('getChat', { chatId: chat.id });
  assert.equal(messages[1]?.state, 'stopped');
  assert.match(messages[1]!.text, /^word1 word2 word3 /);
  await two.client.call('deleteChat', { chatId: chat.id });
  await assert.rejects(two.client.call('getChat', { chatId: chat.id }), /no longer exists/);
});

/** Everything that is in the files of the hub, as text. */
const onDisk = (dir: string): string => readdirSync(dir).filter((f) => f.includes('sqlite')).map((f) => readFileSync(join(dir, f)).toString('latin1')).join();

test('chats and settings are encrypted on the disk, also while a reply is being written', async (t) => {
  const dir = folder(t);
  const { client, until, ended, close } = await open(t, dir, [new FakeVendor('red', 'Red')]);
  const chat = await client.call('createChat', { model: ref('red', 'one') });
  await client.call('setSettings', { theme: 'grey' });
  await client.call('send', { chatId: chat.id, text: 'slow PRIVATEQUESTION' });
  await until((e) => e.event === 'delta' && e.data.text === 'word3 ');
  await client.call('stop', { chatId: chat.id });
  await ended(chat.id, 1);
  for (const when of ['open', 'closed']) {
    if (when === 'closed') await close();
    const files = onDisk(dir);
    assert.ok(files.length > 1000);
    for (const secret of ['PRIVATEQUESTION', 'word1', 'You stopped', 'grey']) assert.ok(!files.includes(secret), `${secret} while ${when}`);
  }
});

const OLD = `
CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, vendor TEXT NOT NULL, model TEXT NOT NULL, model_label TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;
CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, note TEXT NOT NULL, vendor TEXT NOT NULL, model TEXT NOT NULL, model_label TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, billing TEXT NOT NULL, cost_usd REAL, created_at INTEGER NOT NULL) STRICT;
CREATE INDEX messages_by_chat ON messages(chat_id, seq);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
PRAGMA user_version = 1;`;

/** A chat file as the version before encryption left it. */
function oldFile(dir: string): string[] {
  const db = new DatabaseSync(join(dir, 'commander.sqlite'));
  db.exec(`PRAGMA journal_mode = WAL; ${OLD}`);
  const texts = ['PLAINTEXT ž 你好 👋', '', `PLAINTEXT ${'long '.repeat(20_000)}`, 'PLAINTEXT cut'];
  db.prepare('INSERT INTO chats VALUES (?, ?, ?, ?, ?, ?)').run('c1', 'PLAINTEXT title', 'red', 'red-one', 'red one', 5);
  texts.forEach((text, i) => db.prepare('INSERT INTO messages VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(`m${i}`, 'c1', i % 2 ? 'assistant' : 'user', text, i === 3 ? 'writing' : 'done', i === 1 ? 'PLAINTEXT note' : '', 'red', 'red-one', 'red one', i % 2 ? 100 : null, i % 2 ? 20 : null, 'api', i % 2 ? 0.5 : null, i));
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('theme', '"grey"');
  db.close();
  return texts;
}

test('chats from before the encryption are carried over whole, and no readable copy is left', async (t) => {
  const dir = folder(t);
  const texts = oldFile(dir);
  assert.ok(onDisk(dir).includes('PLAINTEXT'));
  const secrets = new MemorySecrets();
  for (const round of [1, 2]) {
    const { client, close } = await open(t, dir, [new FakeVendor('red', 'Red')], secrets);
    const state = await client.call('getState', {});
    assert.equal(state.settings.theme, 'grey');
    assert.deepEqual([state.chats[0]!.title, state.chats[0]!.costUsd, state.chats[0]!.updatedAt], ['PLAINTEXT title', 1, 5], `round ${round}`);
    const { messages } = await client.call('getChat', { chatId: 'c1' });
    assert.deepEqual(messages.map((m) => m.text), texts);
    assert.deepEqual(messages.map((m) => m.note), ['', 'PLAINTEXT note', '', 'The app closed while this reply was being written.']);
    assert.ok(!onDisk(dir).includes('PLAINTEXT'), `round ${round}`);
    await close();
    assert.ok(!onDisk(dir).includes('PLAINTEXT'), `round ${round}, closed`);
  }
});

test('when the password store fails, old chats stay as they were', async (t) => {
  const dir = folder(t);
  oldFile(dir);
  const locked: SecretStore = { get: async () => null, set: async () => { throw new Error('locked'); }, delete: async () => {} };
  const forgets: SecretStore = { ...locked, set: async () => {} };
  await assert.rejects(startHub({ dir, secrets: locked, vendors: () => [] }), /locked/);
  await assert.rejects(startHub({ dir, secrets: forgets, vendors: () => [] }), /did not save the key/);
  const { client } = await open(t, dir, []);
  assert.equal((await client.call('getChat', { chatId: 'c1' })).messages.length, 4);
});

test('without the right key the app says so, and neither changes the file nor makes a new key', async (t) => {
  const dir = folder(t);
  const file = join(dir, 'commander.sqlite');
  const secrets = new MemorySecrets();
  const one = await open(t, dir, [], secrets);
  await one.client.call('createChat', {});
  await one.close();
  copyFileSync(file, `${file}.copy`);
  let made = 0;
  const other = (key: string | null): SecretStore => ({ get: async () => key, set: async () => { made++; }, delete: async () => { made++; } });
  for (const key of [null, Buffer.alloc(32).toString('base64'), 'short']) {
    await assert.rejects(startHub({ dir, secrets: other(key), vendors: () => [] }), /does not have the right key/);
  }
  assert.equal(made, 0);
  assert.deepEqual(readFileSync(file), readFileSync(`${file}.copy`));
  const two = await open(t, dir, [], secrets);
  assert.equal((await two.client.call('getState', {})).chats.length, 1);
});

test('a key is in the secret store only: not in the files, answers, events or logs', async (t) => {
  const dir = folder(t);
  const secrets = new MemorySecrets();
  const key = 'sk-ant-test-THISISNOTAREALKEY0123456789';
  const logged: string[] = [];
  t.mock.method(console, 'error', (...a: unknown[]) => { logged.push(a.join(' ')); });
  // Nothing listens on port 9, so the check fails without leaving this computer.
  const { client, events, close } = await open(t, dir, [new Claude(() => secrets.get(keyName('claude')), 'http://127.0.0.1:9')], secrets);
  const answer = await client.call('saveKey', { vendor: 'claude', key: ` ${key}\n` });
  assert.equal(await secrets.get('claude.key'), key);
  assert.equal(answer.state, 'error');
  assert.match(answer.detail, /Could not reach Claude/);
  const chat = await client.call('createChat', { model: { vendor: 'claude', model: 'm', label: 'm' } });
  await client.call('send', { chatId: chat.id, text: 'hello' });
  await client.call('stop', { chatId: chat.id });
  await close();
  assert.ok(!JSON.stringify([answer, events, logged]).includes('THISISNOT'));
  for (const f of readdirSync(dir, { withFileTypes: true })) if (f.isFile()) assert.ok(!readFileSync(join(dir, f.name)).includes('THISISNOT'), f.name);
  assert.equal(statSync(join(dir, 'commander.sqlite')).mode & 0o077, 0);
  assert.equal(redact(`bad key ${key} and Bearer abc.def`), 'bad key [key] and Bearer [token]');
});

test('only this user can open the socket, and a folder has one hub', async (t) => {
  const dir = folder(t);
  await open(t, dir, []);
  assert.equal(statSync(socketPath(dir)).mode & 0o077, 0);
  assert.equal(statSync(dir).mode & 0o077, 0);
  await assert.rejects(startHub({ dir, secrets: new MemorySecrets(), vendors: () => [] }), /already running/);
});

test('history joins two messages in a row from the same side', () => {
  const m = (role: 'user' | 'assistant', text: string): Message => ({ role, text }) as Message;
  assert.deepEqual(history([m('user', 'a'), m('assistant', ''), m('user', 'b'), m('assistant', 'c')]), [{ role: 'user', text: 'a\n\nb' }, { role: 'assistant', text: 'c' }]);
});

test('the hub runs as its own program without a window', async (t) => {
  const dir = folder(t);
  const child = spawn(process.execPath, [join(import.meta.dirname, '../src/hub/main.ts')], { env: { ...process.env, POLYMANDER_HOME: dir }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => child.stdout.once('data', r));
  const client = await HubClient.open(socketPath(dir));
  const { accounts } = await client.call('getState', {});
  assert.deepEqual(accounts.map((a) => a.vendor), ['claude', 'openai', 'chatgpt', 'openrouter', 'ollama']);
  client.close();
  child.kill('SIGTERM');
  assert.equal(await new Promise((r) => child.once('exit', r)), 0);
  await forgetKey(dir);
});

test('the Keychain keeps long values, replaces and deletes them', { skip: process.platform !== 'darwin' }, async (t) => {
  const secrets = new KeychainSecrets(`Polymander test ${process.pid}`);
  t.after(() => secrets.delete('test'));
  const long = `ž "quotes" ${'x'.repeat(5000)}`;
  assert.equal(await secrets.get('test'), null);
  await secrets.set('test', long);
  assert.equal(await secrets.get('test'), long);
  await secrets.set('test', 'short');
  assert.equal(await secrets.get('test'), 'short');
  await secrets.delete('test');
  assert.equal(await secrets.get('test'), null);
});
