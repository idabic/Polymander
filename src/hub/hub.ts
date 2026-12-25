// The hub: chats, accounts and settings. It knows vendors only through the VendorModule interface.
import { randomUUID } from 'node:crypto';
import type { EventName, Events, Method, Methods } from '../shared/protocol.ts';
import { PROTOCOL } from '../shared/protocol.ts';
import type { Account, ChatSummary, Layout, Message, ModelInfo, ModelList, ModelRef, Settings } from '../shared/types.ts';
import { UserError, explain, redact } from './errors.ts';
import type { LocalModels } from './local-models.ts';
import type { SecretStore } from './secrets.ts';
import type { Store } from './store.ts';
import { type ClaudeSetup, Terminals } from './terminals.ts';
import { keyName } from './vendors/index.ts';
import type { ChatPart, Turn, VendorModule } from './vendors/types.ts';

type Handlers = { [M in Method]: (params: Methods[M]['params']) => Promise<Methods[M]['result']> | Methods[M]['result'] };
export type Emit = <E extends EventName>(event: E, data: Events[E]) => void;

const NEW_TITLE = 'New chat';
const MODELS_FRESH = 10 * 60_000;
const SAVE_EVERY = 1000;
const MAX_TEXT = 2_000_000;

export class Hub {
  #store: Store;
  #secrets: SecretStore;
  #vendors: Map<string, VendorModule>;
  #emit: Emit;
  #accounts = new Map<string, Account>();
  #models = new Map<string, { at: number; list: ModelInfo[] }>();
  #terminals: Terminals;
  #replies = new Map<string, { message: Message; stop: AbortController; finished: Promise<void> }>();

  constructor(store: Store, secrets: SecretStore, vendors: VendorModule[], emit: Emit, claude: ClaudeSetup) {
    this.#store = store;
    this.#secrets = secrets;
    this.#vendors = new Map(vendors.map((v) => [v.id, v]));
    this.#emit = emit;
    this.#terminals = new Terminals(store, emit, claude);
    for (const v of vendors) {
      this.#accounts.set(v.id, blankAccount(v));
      if (!v.local) continue;
      v.local.onState = (s) => emit('local', s);
      v.local.onModels = () => void this.#check(v);
    }
  }

  /** Looks at every account that is set up. Slow vendors do not hold up the others. */
  async start(): Promise<void> {
    await Promise.all([...this.#vendors.values()].map((v) => this.#check(v)));
  }

  async close(): Promise<void> {
    this.#terminals.close();
    const running = [...this.#replies.values()];
    for (const r of running) r.stop.abort();
    await Promise.all(running.map((r) => r.finished));
    for (const v of this.#vendors.values()) { v.signIn?.cancel(); v.local?.close(); }
  }

  async call(method: Method, params: unknown): Promise<unknown> {
    const handler = Object.hasOwn(this.#handlers, method) ? (this.#handlers[method] as (p: unknown) => unknown) : null;
    if (!handler) throw new UserError('The hub does not know this request.');
    return handler(typeof params === 'object' && params !== null ? params : {});
  }

  #handlers: Handlers = {
    hello: ({ protocol }) => {
      if (protocol !== PROTOCOL) throw new UserError('The window and the hub are different versions. Quit Polymander completely and open it again.');
      return { protocol: PROTOCOL, pid: process.pid };
    },
    getState: () => ({ accounts: [...this.#accounts.values()], chats: this.#store.chats(), terminals: this.#terminals.list(), settings: this.#store.settings(), projects: this.#terminals.projects }),
    getChat: ({ chatId }) => {
      // A reply that is being written is saved once a second, so the copy in memory is newer.
      const live = this.#replies.get(chatId)?.message;
      return { chat: this.#chat(chatId), messages: this.#store.messages(chatId).map((m) => (m.id === live?.id ? live : m)) };
    },
    createChat: ({ model }) => {
      const id = randomUUID();
      this.#store.addChat(id, NEW_TITLE, model ? modelRef(model) : (this.#store.settings().defaultModel ?? { vendor: '', model: '', label: 'No model yet' }));
      return this.#changed(id);
    },
    deleteChat: async ({ chatId }) => {
      this.#chat(chatId);
      const reply = this.#replies.get(chatId);
      reply?.stop.abort();
      await reply?.finished;
      this.#store.deleteChat(chatId);
      this.#emit('chatDeleted', { chatId });
      return null;
    },
    setChatModel: ({ chatId, model }) => {
      this.#chat(chatId);
      this.#store.setModel(chatId, modelRef(model));
      return this.#changed(chatId);
    },
    send: ({ chatId, text }) => {
      this.#send(chatId, text);
      return null;
    },
    stop: async ({ chatId }) => {
      const reply = this.#replies.get(chatId);
      reply?.stop.abort();
      await reply?.finished;
      return null;
    },
    listModels: ({ refresh }) => this.#listModels(Boolean(refresh)),
    saveKey: async ({ vendor, key }) => {
      const v = this.#vendor(vendor);
      if (v.auth !== 'key') throw new UserError(`${v.label} does not use an API key.`);
      const clean = typeof key === 'string' ? key.trim() : '';
      if (!/^[\x21-\x7e]{8,1000}$/.test(clean)) throw new UserError('That does not look like an API key. Copy the whole key and paste it again.');
      await this.#secrets.set(keyName(v.id), clean);
      return this.#check(v);
    },
    removeAccount: async ({ vendor }) => {
      const v = this.#vendor(vendor);
      let warning = '';
      if (v.auth === 'key') await this.#secrets.delete(keyName(v.id));
      if (v.signIn) warning = await v.signIn.signOut();
      return { account: await this.#check(v), warning };
    },
    checkAccount: ({ vendor }) => this.#check(this.#vendor(vendor)),
    startSignIn: async ({ vendor }) => {
      const v = this.#vendor(vendor);
      if (!v.signIn) throw new UserError(`${v.label} does not use a browser sign-in.`);
      const { url, finished } = await v.signIn.start();
      this.#setAccount(v, 'checking', 'Waiting for you to finish the sign-in in your browser');
      void finished.then(
        async ({ first }) => {
          if ((await this.#check(v)).state === 'ok') this.#emit('signedIn', { vendor: v.id, first });
        },
        async (e: unknown) => {
          // A failed attempt leaves an earlier sign-in as it was.
          if (await v.configured().catch(() => false)) await this.#check(v);
          else this.#setAccount(v, 'error', explain(e, v.label).message);
        },
      );
      return { url };
    },
    cancelSignIn: ({ vendor }) => {
      this.#vendor(vendor).signIn?.cancel();
      return null;
    },
    setSettings: (changes) => {
      if (typeof changes.theme === 'string') this.#store.setValue('theme', changes.theme.slice(0, 40));
      if (changes.defaultModel !== undefined) this.#store.setValue('defaultModel', changes.defaultModel && modelRef(changes.defaultModel));
      if (changes.layout) this.#store.setValue('layout', layout(changes.layout));
      const settings: Settings = this.#store.settings();
      this.#emit('settings', settings);
      return settings;
    },
    openTerminal: ({ folder, cols, rows }) => this.#terminals.open(folder, cols, rows),
    getTerminal: ({ id }) => this.#terminals.read(id),
    startTerminal: ({ id, continueLast }) => this.#terminals.start(id, continueLast === true),
    installClaude: async ({ id }) => { await this.#terminals.install(id); return null; },
    terminalInput: ({ id, data }) => { this.#terminals.write(id, data); return null; },
    terminalResize: ({ id, cols, rows }) => { this.#terminals.resize(id, cols, rows); return null; },
    closeTerminal: ({ id }) => { this.#terminals.remove(id); return null; },
    getLocal: () => this.#local().state(),
    // Started, not awaited: progress comes as events.
    installOllama: async () => { await this.#local().install(); return null; },
    cancelOllama: () => { this.#local().cancelInstall(); return null; },
    startOllama: async () => { await this.#local().start(); return null; },
    findLocalModel: ({ name }) => this.#local().lookUp(name),
    getLocalModel: async ({ name }) => { await this.#local().pull(name); return null; },
    cancelLocalModel: ({ name }) => { this.#local().cancelPull(name); return null; },
    removeLocalModel: async ({ name }) => { await this.#local().remove(name); return null; },
  };

  // Accounts and models

  #local(): LocalModels {
    const local = [...this.#vendors.values()].find((v) => v.local)?.local;
    if (!local) throw new UserError('This hub cannot run models on this computer.');
    return local;
  }

  #vendor(id: string): VendorModule {
    const v = this.#vendors.get(id);
    if (!v) throw new UserError('This vendor is not part of the app.');
    return v;
  }

  #setAccount(v: VendorModule, state: Account['state'], detail: string): Account {
    const account: Account = { ...blankAccount(v), state, detail: redact(detail) };
    this.#accounts.set(v.id, account);
    this.#emit('account', account);
    return account;
  }

  async #check(v: VendorModule): Promise<Account> {
    this.#models.delete(v.id);
    try {
      if (!(await v.configured())) return this.#setAccount(v, 'unset', '');
      this.#setAccount(v, 'checking', 'Checking');
      return this.#setAccount(v, 'ok', await v.check());
    } catch (e) {
      return this.#setAccount(v, 'error', explain(e, v.label).message);
    }
  }

  async #listModels(refresh: boolean): Promise<ModelList> {
    const problems: ModelList['problems'] = [];
    const lists = await Promise.all([...this.#vendors.values()].map(async (v) => {
      try {
        if (!(await v.configured())) return [];
        const known = this.#models.get(v.id);
        if (known && !refresh && Date.now() - known.at < MODELS_FRESH) return known.list;
        const list = await v.listModels();
        this.#models.set(v.id, { at: Date.now(), list });
        return list;
      } catch (e) {
        problems.push({ vendor: v.id, label: v.label, message: explain(e, v.label).message });
        return [];
      }
    }));
    return { models: lists.flat(), problems };
  }

  // Chats

  #chat(id: string): ChatSummary {
    const chat = typeof id === 'string' ? this.#store.chat(id) : null;
    if (!chat) throw new UserError('This chat no longer exists.');
    return chat;
  }

  #changed(id: string): ChatSummary {
    const chat = this.#chat(id);
    this.#emit('chat', chat);
    return chat;
  }

  #save(message: Message): void {
    this.#store.saveMessage(message);
    this.#emit('message', message);
  }

  /** Saves the message and an empty reply, and returns at once. The reply is then filled in by #reply. */
  #send(chatId: string, raw: unknown): void {
    const chat = this.#chat(chatId);
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) throw new UserError('The message is empty.');
    if (text.length > MAX_TEXT) throw new UserError('The message is too long.');
    if (this.#replies.has(chatId)) throw new UserError('This chat is still writing a reply. Wait for it, or stop it with Escape.');
    if (!chat.model) throw new UserError('Choose a model for this chat first, with F2.');
    const vendor = this.#vendor(chat.vendor);

    const base = { chatId, note: '', vendor: chat.vendor, model: chat.model, modelLabel: chat.modelLabel, usage: null, costUsd: null };
    if (chat.title === NEW_TITLE) this.#store.setTitle(chatId, titleFrom(text));
    this.#save({ ...base, id: randomUUID(), role: 'user', text, state: 'done', billing: 'free', createdAt: Date.now() });
    const turns = history(this.#store.messages(chatId));
    const reply: Message = { ...base, id: randomUUID(), role: 'assistant', text: '', state: 'writing', billing: vendor.billing, createdAt: Date.now() };
    this.#save(reply);
    this.#store.touch(chatId);
    this.#changed(chatId);

    const stop = new AbortController();
    const finished = this.#reply(vendor, reply, turns, stop.signal).finally(() => {
      this.#replies.delete(chatId);
      this.#changed(chatId);
    });
    this.#replies.set(chatId, { message: reply, stop, finished });
    finished.catch((e: unknown) => console.error('A reply could not be saved:', redact(String(e))));
  }

  /**
   * Writes one reply. Each piece of text goes to the windows at once and to the file about once a second.
   * However it ends (done, stopped, cut short or failed), the text so far is kept, and the note says what happened.
   */
  async #reply(vendor: VendorModule, reply: Message, turns: Turn[], signal: AbortSignal): Promise<void> {
    let savedAt = Date.now();
    let cut = '';
    try {
      for await (const part of untilAborted(vendor.chat({ model: reply.model, turns, signal }), signal)) {
        if (part.type === 'text') {
          this.#emit('delta', { chatId: reply.chatId, messageId: reply.id, at: reply.text.length, text: part.text });
          reply.text += part.text;
          if (Date.now() - savedAt > SAVE_EVERY) {
            this.#store.saveMessage(reply);
            savedAt = Date.now();
          }
        } else if (part.type === 'spend') {
          Object.assign(reply, part.spend);
        } else {
          cut = part.note;
        }
      }
      if (signal.aborted) {
        reply.state = 'stopped';
        reply.note = 'You stopped this reply.';
      } else if (cut) {
        reply.state = 'cut';
        reply.note = cut;
      } else if (reply.text) {
        reply.state = 'done';
      } else {
        reply.state = 'error';
        reply.note = `${vendor.label} sent an empty reply. Send again, or choose another model with F2.`;
      }
    } catch (e) {
      reply.state = signal.aborted ? 'stopped' : 'error';
      reply.note = signal.aborted ? 'You stopped this reply.' : explain(e, vendor.label).message;
    }
    this.#save(reply);
  }
}

function blankAccount(v: VendorModule): Account {
  return {
    vendor: v.id, label: v.label, via: v.via, auth: v.auth, state: 'unset', detail: '',
    ...(v.local && { local: true }), ...(v.helpUrl && { helpUrl: v.helpUrl }), ...(v.usageUrl && { usageUrl: v.usageUrl }),
  };
}

/** Ends as soon as the signal aborts, even when a vendor is slow to notice. */
async function* untilAborted(parts: AsyncIterable<ChatPart>, signal: AbortSignal): AsyncGenerator<ChatPart> {
  const it = parts[Symbol.asyncIterator]();
  const aborted = new Promise<IteratorResult<ChatPart>>((resolve) => {
    const end = (): void => resolve({ done: true, value: undefined });
    if (signal.aborted) end();
    else signal.addEventListener('abort', end, { once: true });
  });
  for (;;) {
    const next = it.next();
    next.catch(() => {});
    const result = await Promise.race([next, aborted]);
    if (result.done || signal.aborted) {
      void Promise.resolve(it.return?.()).catch(() => {});
      return;
    }
    yield result.value;
  }
}

/** What the next model sees: every earlier message with text, whichever model wrote it. */
export function history(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  for (const m of messages) {
    if (!m.text) continue;
    const last = turns.at(-1);
    // A failed reply leaves two user messages in a row, and some vendors want the roles to alternate.
    if (last?.role === m.role) last.text += `\n\n${m.text}`;
    else turns.push({ role: m.role, text: m.text });
  }
  return turns;
}

function titleFrom(text: string): string {
  const line = text.split('\n').find((l) => l.trim())?.trim().replace(/\s+/g, ' ') ?? NEW_TITLE;
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line;
}

function modelRef(m: ModelRef): ModelRef {
  if (typeof m?.vendor !== 'string' || typeof m.model !== 'string' || typeof m.label !== 'string' || !m.vendor || !m.model) throw new UserError('This model cannot be used.');
  return { vendor: m.vendor, model: m.model, label: m.label };
}

function layout(l: Layout): Layout {
  const size = (n: unknown, low: number, high: number, other: number): number => (typeof n === 'number' && n >= low && n <= high ? n : other);
  const panes = Array.isArray(l.panes) ? l.panes.slice(0, 8) : [];
  return {
    listWidth: size(l.listWidth, 5, 95, 40),
    listHidden: l.listHidden === true,
    panes: panes.map((p) => ({ chatId: typeof p?.chatId === 'string' ? p.chatId : null, size: size(p?.size, 0.01, 100, 1) })),
  };
}
