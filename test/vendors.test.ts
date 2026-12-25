// Every real vendor module against a small local server that answers in that vendor's format.
import assert from 'node:assert/strict';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { MemorySecrets } from '../src/hub/secrets.ts';
import { ChatGpt } from '../src/hub/vendors/chatgpt.ts';
import { Claude } from '../src/hub/vendors/claude.ts';
import { Ollama } from '../src/hub/vendors/ollama.ts';
import { OpenAiVendor } from '../src/hub/vendors/openai.ts';
import { OpenRouter } from '../src/hub/vendors/openrouter.ts';
import type { ChatPart, Spend, VendorModule } from '../src/hub/vendors/types.ts';

type Answer = (req: IncomingMessage, res: ServerResponse, body: string) => void;

async function serve(t: TestContext, answer: Answer): Promise<string> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => answer(req, res, body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const json = (res: ServerResponse, value: unknown, status = 200): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};
const sse = (res: ServerResponse, events: Record<string, unknown>[], named = true, end = ''): void => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`${named ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`);
  res.end(end);
};

const turns = [{ role: 'user' as const, text: 'one' }, { role: 'assistant' as const, text: 'two' }, { role: 'user' as const, text: 'three' }];
async function chat(v: VendorModule, model: string): Promise<{ text: string; spend: Spend | undefined; cut: string }> {
  const parts: ChatPart[] = [];
  for await (const p of v.chat({ model, turns, signal: new AbortController().signal })) parts.push(p);
  return {
    text: parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
    spend: parts.findLast((p) => p.type === 'spend')?.spend,
    cut: parts.find((p) => p.type === 'cut')?.note ?? '',
  };
}
const key = async (): Promise<string> => 'test-key-123';

const claudeEvents = (reason: string): Record<string, unknown>[] => [
  { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-6', stop_reason: null, usage: { input_tokens: 1000, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 100 } },
  { type: 'message_stop' },
];

test('Claude: models, chat, price, early end and wrong key', async (t) => {
  let sent: { messages?: unknown; max_tokens?: number } = {};
  let reason = 'end_turn';
  const url = await serve(t, (req, res, body) => {
    if (req.headers.authorization !== 'Bearer test-key-123') return json(res, { type: 'error', error: { type: 'authentication_error', message: 'invalid key' } }, 401);
    const model = { type: 'model', id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', created_at: '2026-01-01T00:00:00Z', max_tokens: 128_000, max_input_tokens: 1_000_000 };
    if (req.url?.startsWith('/v1/models')) return json(res, req.url.includes('opus') ? model : { data: [model], has_more: false, first_id: 'a', last_id: 'a' });
    sent = JSON.parse(body);
    sse(res, claudeEvents(reason));
  });
  const claude = new Claude(key, url);
  assert.deepEqual(await claude.listModels(), [{ vendor: 'claude', id: 'claude-opus-5-6', label: 'Claude Opus 5.6' }]);
  const r = await chat(claude, 'claude-opus-5-6');
  assert.equal(r.text, 'Hello');
  assert.deepEqual(r.spend?.usage, { input: 1000, output: 100 });
  assert.ok(Math.abs(r.spend!.costUsd! - (1000 * 4 + 100 * 20) / 1e6) < 1e-9);
  assert.deepEqual(sent.messages, turns.map((x) => ({ role: x.role, content: x.text })));
  reason = 'refusal';
  assert.match((await chat(claude, 'claude-opus-5-6')).cut, /declined/);
  await assert.rejects(new Claude(async () => 'wrong', url).check(), /Claude did not accept the key/);
  await assert.rejects(chat(new Claude(key, 'http://127.0.0.1:9'), 'claude-opus-5-6'), /Could not reach Claude/);
});

const response = (status: string): Record<string, unknown> => ({ id: 'r', object: 'response', status, output: [], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55, input_tokens_details: { cached_tokens: 10 } } });
const openAiEvents = [
  { type: 'response.content_part.added', part: { type: 'output_text', text: '' } },
  { type: 'response.output_text.delta', delta: 'Hi ' },
  { type: 'response.output_text.delta', delta: 'there' },
  { type: 'response.completed', response: response('completed') },
];

test('OpenAI: only chat models, chat, wrong key and a broken connection', async (t) => {
  let broken = false;
  const url = await serve(t, (req, res) => {
    if (req.headers.authorization !== 'Bearer test-key-123') return json(res, { error: { message: 'Incorrect API key provided: test*key', code: 'invalid_api_key' } }, 401);
    if (req.url?.endsWith('/models')) return json(res, { object: 'list', data: [{ id: 'gpt-x', created: 1 }, { id: 'gpt-y', created: 2 }, { id: 'gpt-y-2026-01-01', created: 2 }, { id: 'gpt-image-2', created: 3 }, { id: 'whisper-1', created: 4 }] });
    sse(res, broken ? openAiEvents.slice(0, 2) : openAiEvents);
  });
  const openai = new OpenAiVendor(key, `${url}/v1`);
  assert.deepEqual((await openai.listModels()).map((m) => m.id), ['gpt-y', 'gpt-x']);
  const r = await chat(openai, 'gpt-y');
  assert.equal(r.text, 'Hi there');
  assert.deepEqual(r.spend, { usage: { input: 50, output: 5 }, billing: 'usd', costUsd: null });
  broken = true;
  await assert.rejects(chat(openai, 'gpt-y'), /connection to OpenAI ended/);
  await assert.rejects(new OpenAiVendor(async () => 'wrong', `${url}/v1`).check(), /OpenAI did not accept the key/);
});

const chunks = (extra: object): Record<string, unknown>[] => [
  { choices: [{ index: 0, delta: { role: 'assistant', content: 'Good ' } }] },
  { choices: [{ index: 0, delta: { content: 'day' }, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, ...extra } },
];

test('OpenRouter: the key check, prices in the list and the reported cost', async (t) => {
  const url = await serve(t, (req, res) => {
    if (req.url?.endsWith('/models')) return json(res, { data: [{ id: 'a/b', name: 'A: B', pricing: { prompt: '0.000002', completion: '0.00001' }, architecture: { output_modalities: ['text'] } }, { id: 'a/img', name: 'Img', architecture: { output_modalities: ['image'] } }] });
    if (req.headers.authorization !== 'Bearer test-key-123') return json(res, { error: { message: 'No auth', code: 401 } }, 401);
    if (req.url?.endsWith('/key')) return json(res, { data: {} });
    sse(res, chunks({ cost: 0.00042 }), false, 'data: [DONE]\n\n');
  });
  const router = new OpenRouter(key, url);
  assert.equal(await router.check(), 'Connected');
  assert.deepEqual(await router.listModels(), [{ vendor: 'openrouter', id: 'a/b', label: 'A: B', note: '$2 in, $10 out per million tokens' }]);
  const r = await chat(router, 'a/b');
  assert.deepEqual([r.text, r.spend?.costUsd], ['Good day', 0.00042]);
  await assert.rejects(new OpenRouter(async () => 'wrong', url).check(), /did not accept the key/);
});

test('Ollama: installed models, a free chat, and a clear message when it is not running', async (t) => {
  const url = await serve(t, (req, res) => {
    if (req.url === '/api/tags') return json(res, { models: [{ name: 'llama:8b', details: { parameter_size: '8B' } }, { name: 'big:cloud' }] });
    sse(res, chunks({}), false, 'data: [DONE]\n\n');
  });
  const ollama = new Ollama(url);
  assert.deepEqual((await ollama.listModels()).map((m) => m.note), ['8B, on this computer', "runs in Ollama's cloud, not on this computer"]);
  assert.deepEqual((await chat(ollama, 'llama:8b')).spend, { usage: { input: 7, output: 3 }, billing: 'free', costUsd: 0 });
  await assert.rejects(chat(new Ollama('http://127.0.0.1:9', { folders: [], commands: [] }), 'llama:8b'), /Ollama is not installed on this computer/);
  await assert.rejects(new Ollama('http://127.0.0.1:9', { folders: ['/'], commands: ['/bin/ls'] }).check(), /installed but not running/);
});

test('ChatGPT plan: sign-in, chat, one refresh for two chats, limits and sign-out', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const forms: URLSearchParams[] = [];
  let nonce = '';
  let limit = false;
  let base = '';
  let seconds = 60; // Shorter than the renewal margin, so the first request must renew it.
  const url = await serve(t, (req, res, body) => {
    const form = new URLSearchParams(body);
    if (req.url === '/jwks') return void exportJWK(publicKey).then((k) => json(res, { keys: [{ ...k, alg: 'RS256', kid: 'k' }] }));
    if (req.url === '/token' || req.url === '/revoke') forms.push(form);
    if (req.url === '/revoke') return json(res, {});
    if (req.url === '/token') {
      return void new SignJWT({ nonce, email: 'someone@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(base).setAudience('client-1').setSubject('user-1').setIssuedAt().setExpirationTime('1h').sign(privateKey)
        .then((id_token) => json(res, { access_token: `access-${forms.length}`, refresh_token: `refresh-${forms.length}`, id_token, expires_in: seconds, scope: 'openid chatgpt.tokens.use.direct' }));
    }
    if (req.headers.authorization !== 'Bearer access-2') return json(res, { error: { message: 'bad token' } }, 401);
    if (req.url === '/api/models') return json(res, { models: [{ slug: 'gpt-plan', display_name: 'GPT Plan', visibility: 'list' }, { slug: 'hidden', visibility: 'hide' }] });
    if (limit) return json(res, { error: { message: 'limit', code: 'subscription_sharing_usage_limit_exceeded' } }, 429);
    sse(res, openAiEvents);
  });
  base = url;
  const secrets = new MemorySecrets();
  const gpt = new ChatGpt(secrets, () => 'urn:uuid:test', { issuer: url, authorize: `${url}/authorize`, token: `${url}/token`, revoke: `${url}/revoke`, jwks: `${url}/jwks`, api: `${url}/api` });
  assert.equal(await gpt.configured(), false);

  const { url: address, finished } = await gpt.signIn.start();
  const q = new URL(address).searchParams;
  assert.equal(q.get('client_id'), 'dynamic_agent_client');
  assert.equal(q.get('code_challenge_method'), 'S256');
  nonce = q.get('nonce')!;
  const comeBack = (state: string): Promise<Response> => fetch(`${q.get('redirect_uri')}?${new URLSearchParams({ state, code: 'c', client_id: 'client-1' })}`);
  assert.equal((await comeBack('forged')).status, 400);
  assert.equal((await comeBack(q.get('state')!)).status, 200);
  assert.deepEqual(await finished, { first: true });
  assert.equal(forms[0]?.get('client_id'), 'client-1');
  assert.ok(forms[0]?.get('code_verifier'));

  seconds = 3600;
  const [models, reply] = await Promise.all([gpt.listModels(), chat(gpt, 'gpt-plan')]);
  assert.deepEqual(models.map((m) => m.label), ['GPT Plan']);
  assert.equal(reply.text, 'Hi there');
  assert.deepEqual([reply.spend?.billing, reply.spend?.costUsd], ['plan', null]);
  assert.equal(forms.filter((f) => f.get('grant_type') === 'refresh_token').length, 1);

  limit = true;
  await assert.rejects(chat(gpt, 'gpt-plan'), /usage limit of your ChatGPT plan/);
  assert.equal(await gpt.signIn.signOut(), '');
  assert.equal(forms.at(-1)?.get('token'), 'refresh-2');
  assert.equal(await gpt.configured(), false);
  await assert.rejects(chat(gpt, 'gpt-plan'), /not signed in with ChatGPT/);
});
