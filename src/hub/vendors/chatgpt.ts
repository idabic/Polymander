// A ChatGPT plan, through OpenAI's public "Sign in with ChatGPT" flow for open-source apps.
// Written from the public protocol pages, which are listed in docs/chatgpt-sign-in.md. It contains no code
// from OpenAI's own kit, because that kit's licence allows noncommercial use only.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type JWTVerifyGetKey, createRemoteJWKSet, jwtVerify } from 'jose';
import type { ModelInfo } from '../../shared/types.ts';
import { UserError, errorCode, explain } from '../errors.ts';
import type { SecretStore } from '../secrets.ts';
import { openAiClient } from './openai.ts';
import { FailedReply, streamResponse } from './responses.ts';
import type { ChatPart, ChatRequest, SignIn, VendorModule } from './types.ts';

const SECRET = 'chatgpt.account';
const FIRST_CLIENT = 'dynamic_agent_client';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const WAIT = 10 * 60_000;

export interface Endpoints { issuer: string; authorize: string; token: string; revoke: string; jwks: string; api: string }
const OPENAI: Endpoints = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  api: 'https://api.openai.com/v1',
};

interface Tokens { access: string; refresh: string; id: string; expiresAt: number; scopes: string[] }
/** Kept in the password store of the system. After signing out the tokens go, and the registration stays for the next sign-in. */
interface Saved { clientId: string; subject: string; email: string; tokens?: Tokens }
interface TokenReply { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number; scope?: string; error?: unknown }

const DEAD_SESSION = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const random = (): string => randomBytes(32).toString('base64url');
const expiry = (seconds = 3600): number => Date.now() + seconds * 1000;

export class ChatGpt implements VendorModule {
  readonly id = 'chatgpt';
  readonly label = 'ChatGPT';
  readonly via = 'ChatGPT plan';
  readonly auth = 'signin';
  readonly billing = 'plan';
  readonly helpUrl = 'https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites';
  readonly usageUrl = 'https://chatgpt.com/settings/usage';
  readonly signIn: SignIn = { start: () => this.#start(), cancel: () => this.#attempt?.abort(), signOut: () => this.#signOut() };

  #secrets: SecretStore;
  #hostId: () => string;
  #urls: Endpoints;
  #keys: JWTVerifyGetKey;
  #attempt: AbortController | null = null;
  #refreshing: Promise<string> | null = null;

  /** `hostId` returns an identifier that stays the same for this installation. */
  constructor(secrets: SecretStore, hostId: () => string, urls: Endpoints = OPENAI) {
    this.#secrets = secrets;
    this.#hostId = hostId;
    this.#urls = urls;
    this.#keys = createRemoteJWKSet(new URL(urls.jwks));
  }

  static newHostId(): string { return `urn:uuid:${randomUUID()}`; }

  async #load(): Promise<Saved | null> {
    const raw = await this.#secrets.get(SECRET);
    return raw ? (JSON.parse(raw) as Saved) : null;
  }
  #save({ clientId, subject, email }: Saved, tokens?: Tokens): Promise<void> {
    return this.#secrets.set(SECRET, JSON.stringify({ clientId, subject, email, tokens } satisfies Saved));
  }

  async configured(): Promise<boolean> { return Boolean((await this.#load())?.tokens); }

  async check(): Promise<string> {
    await this.listModels();
    return `Signed in as ${(await this.#load())?.email || 'your account'}`;
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const r = await fetch(`${this.#urls.api}/models`, { headers: { authorization: `Bearer ${await this.#access()}` }, signal: AbortSignal.timeout(30_000) });
      const body = (await r.json().catch(() => ({}))) as { models?: { slug: string; display_name?: string; visibility?: string }[] };
      if (!r.ok) throw Object.assign(new Error('request failed'), { status: r.status, error: body });
      return (body.models ?? []).filter((m) => m.visibility === 'list').map((m) => ({ vendor: this.id, id: m.slug, label: m.display_name || m.slug, note: 'uses your plan' }));
    } catch (e) {
      throw this.#explain(e);
    }
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatPart> {
    try {
      const client = openAiClient(await this.#access(), this.#urls.api, 0);
      yield* streamResponse(client, this.label, request, () => ({ billing: 'plan', costUsd: null }));
    } catch (e) {
      throw this.#explain(e);
    }
  }

  #explain(e: unknown): UserError {
    if (e instanceof UserError) return e;
    switch (errorCode(e)) {
      case 'subscription_sharing_usage_limit_exceeded':
        return new UserError('You reached a usage limit of your ChatGPT plan, or the limit set for this app. Open Settings (F9) and choose Manage usage.');
      case 'subscription_sharing_user_not_eligible':
        return new UserError('This ChatGPT account cannot use its plan in other apps. It needs ChatGPT Plus or Pro, or permission from its workspace.');
      case 'subscription_sharing_usage_unavailable':
      case 'subscription_sharing_user_unavailable':
        return new UserError('OpenAI could not check your ChatGPT plan just now. Try again in a moment.');
      case 'subscription_sharing_invalid_user':
        return new UserError('OpenAI did not accept the ChatGPT sign-in. Sign in again in Settings (F9).');
    }
    if ((e as { status?: number } | null)?.status === 401) return new UserError('The ChatGPT sign-in is no longer valid. Sign in again in Settings (F9).');
    if (e instanceof FailedReply) return new UserError(`ChatGPT could not finish the reply. ${e.message}`);
    return explain(e, this.label);
  }

  // Tokens

  async #access(): Promise<string> {
    const saved = await this.#load();
    if (!saved?.tokens) throw new UserError('You are not signed in with ChatGPT yet. Sign in under Settings (F9).');
    if (saved.tokens.expiresAt - Date.now() > 5 * 60_000) return saved.tokens.access;
    // The refresh token changes on every use, so two chats must never refresh at the same time.
    this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async #refresh(): Promise<string> {
    const saved = await this.#load();
    if (!saved?.tokens) throw new UserError('You are not signed in with ChatGPT yet. Sign in under Settings (F9).');
    // Another chat may have finished a refresh just before this one started.
    if (saved.tokens.expiresAt - Date.now() > 5 * 60_000) return saved.tokens.access;
    const { ok, status, body } = await this.#post(this.#urls.token, {
      grant_type: 'refresh_token', client_id: saved.clientId, refresh_token: saved.tokens.refresh, resource: this.#urls.api,
    });
    if (!ok) {
      const code = typeof body.error === 'string' ? body.error : errorCode(body);
      if (DEAD_SESSION.has(code)) {
        await this.#save(saved);
        throw new UserError('The ChatGPT sign-in has ended. Sign in again in Settings (F9).');
      }
      throw Object.assign(new Error('refresh failed'), { status, error: body });
    }
    if (!body.access_token) throw new UserError('OpenAI sent an incomplete answer while renewing the ChatGPT sign-in. Try again.');
    await this.#save(saved, {
      access: body.access_token,
      refresh: body.refresh_token ?? saved.tokens.refresh,
      id: body.id_token ?? saved.tokens.id,
      expiresAt: expiry(body.expires_in),
      scopes: body.scope?.split(' ') ?? saved.tokens.scopes,
    });
    return body.access_token;
  }

  async #post(url: string, form: Record<string, string>): Promise<{ ok: boolean; status: number; body: TokenReply }> {
    const r = await fetch(url, { method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(30_000) });
    return { ok: r.ok, status: r.status, body: (await r.json().catch(() => ({}))) as TokenReply };
  }

  // Sign-in

  async #start(): Promise<{ url: string; finished: Promise<{ first: boolean }> }> {
    this.#attempt?.abort();
    const attempt = new AbortController();
    this.#attempt = attempt;
    const saved = await this.#load();
    const state = random();
    const nonce = random();
    const verifier = random();

    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth/callback`;

    const query: Record<string, string> = {
      client_id: saved?.clientId ?? FIRST_CLIENT,
      ext_agent_host_id: this.#hostId(),
      response_type: 'code',
      redirect_uri: redirect,
      scope: SCOPES,
      resource: this.#urls.api,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    };
    if (!saved) query.agent_name_hint = 'Polymander';
    if (saved?.email) query.login_hint = saved.email;
    if (saved?.tokens) query.id_token_hint = saved.tokens.id;

    const finish = async (): Promise<{ first: boolean }> => {
      try {
        const answer = await this.#callback(server, state, attempt.signal);
        const clientId = answer.get('client_id') ?? saved?.clientId;
        if (!clientId || clientId === FIRST_CLIENT) throw new UserError('OpenAI did not finish registering the app. Try to sign in again.');
        if (saved && clientId !== saved.clientId) throw new UserError('The sign-in came back for a different registration, so it was not used.');
        await this.#exchange(answer.get('code') ?? '', clientId, verifier, redirect, nonce, saved);
        return { first: !saved };
      } catch (e) {
        throw explain(e, this.label);
      } finally {
        if (this.#attempt === attempt) this.#attempt = null;
      }
    };
    return { url: `${this.#urls.authorize}?${new URLSearchParams(query)}`, finished: finish() };
  }

  #callback(server: Server, state: string, cancelled: AbortSignal): Promise<URLSearchParams> {
    let timer: NodeJS.Timeout | undefined;
    return new Promise<URLSearchParams>((resolve, reject) => {
      timer = setTimeout(() => reject(new UserError('The ChatGPT sign-in was not finished within 10 minutes.')), WAIT);
      const cancel = (): void => reject(new UserError('The ChatGPT sign-in was cancelled.'));
      if (cancelled.aborted) cancel();
      cancelled.addEventListener('abort', cancel, { once: true });

      server.on('request', (req, res) => {
        const at = new URL(req.url ?? '/', 'http://127.0.0.1');
        const page = (status: number, text: string): void => {
          res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' });
          res.end(`<!doctype html><meta charset="utf-8"><title>Polymander</title><body style="font:16px -apple-system,sans-serif;margin:20vh auto;max-width:30em;text-align:center"><p>${text}</p>`);
        };
        if (req.method !== 'GET' || at.pathname !== '/auth/callback') return page(404, 'Nothing here.');
        // Any page in the browser can call this address, so a wrong state is ignored instead of ending the attempt.
        if (at.searchParams.get('state') !== state) return page(400, 'This sign-in does not belong to the current attempt.');
        const error = at.searchParams.get('error');
        if (error) {
          page(200, 'ChatGPT was not connected. You can close this tab.');
          return reject(new UserError(error === 'access_denied' ? 'You did not allow Polymander to use your ChatGPT plan.' : 'OpenAI did not complete the ChatGPT sign-in. Try again.'));
        }
        if (!at.searchParams.get('code')) return page(400, 'The sign-in answer was incomplete.');
        page(200, 'You can close this tab and go back to Polymander.');
        resolve(at.searchParams);
      });
    }).finally(() => {
      clearTimeout(timer);
      server.close();
    });
  }

  async #exchange(code: string, clientId: string, verifier: string, redirect: string, nonce: string, before: Saved | null): Promise<void> {
    const { ok, body } = await this.#post(this.#urls.token, {
      grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: this.#urls.api,
    });
    if (!ok || !body.access_token || !body.refresh_token || !body.id_token) throw new UserError('OpenAI did not complete the ChatGPT sign-in. Try again.');

    const unverified = 'The ChatGPT sign-in could not be verified, so it was not used.';
    const { payload } = await jwtVerify(body.id_token, this.#keys, { issuer: this.#urls.issuer, audience: clientId, requiredClaims: ['sub', 'exp', 'nonce'] })
      .catch(() => { throw new UserError(unverified); });
    if (payload.nonce !== nonce) throw new UserError(unverified);
    if (before && before.subject !== payload.sub) throw new UserError('That was a different ChatGPT account than before, so it was not used.');

    const who: Saved = { clientId, subject: String(payload.sub), email: typeof payload.email === 'string' ? payload.email : '' };
    const scopes = body.scope?.split(' ') ?? [];
    if (!scopes.includes(PLAN_SCOPE)) {
      await this.#save(who);
      throw new UserError('You signed in, but did not allow Polymander to use your ChatGPT plan. Sign in again and allow it.');
    }
    await this.#save(who, { access: body.access_token, refresh: body.refresh_token, id: body.id_token, expiresAt: expiry(body.expires_in), scopes });
  }

  async #signOut(): Promise<string> {
    this.#attempt?.abort();
    await this.#refreshing?.catch(() => {});
    const saved = await this.#load();
    if (!saved?.tokens) return '';
    const ended = await this.#post(this.#urls.revoke, { token: saved.tokens.refresh, token_type_hint: 'refresh_token', client_id: saved.clientId })
      .then((r) => r.ok, () => false);
    await this.#save(saved);
    return ended ? '' : 'You are signed out on this computer, but OpenAI did not confirm it. You can also disconnect Polymander in the ChatGPT settings.';
  }
}
