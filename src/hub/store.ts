// Chats and settings in one SQLite file. Keys and tokens never come here.
// Titles, messages, notes and settings are encrypted, with a key that only the password store of the system has.
// Times, model names, token counts and costs are not encrypted, because SQLite sorts and adds them up.
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { ChatSummary, Message, ModelRef, Settings } from '../shared/types.ts';
import { Cipher } from './cipher.ts';
import type { SecretStore } from './secrets.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, vendor TEXT NOT NULL, model TEXT NOT NULL,
  model_label TEXT NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, note TEXT NOT NULL,
  vendor TEXT NOT NULL, model TEXT NOT NULL, model_label TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, billing TEXT NOT NULL, cost_usd REAL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS messages_by_chat ON messages(chat_id, seq);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;
/** Version 1 was not encrypted. */
const VERSION = 2;
/** The only setting that is not encrypted: the name of the key in the password store. Each file has its own key. */
const KEY_ID = 'chatKey';
/** A known value, sealed with the same key. If it opens, the key is the right one for this file. */
const CHECK = 'chatKeyCheck';
const secretName = (id: string): string => `chats.${id}`;

type Row = Record<string, string | number | null>;

const DEFAULTS: Settings = { theme: 'blue', defaultModel: null, layout: null };

export class Store {
  #db: DatabaseSync;
  #cipher!: Cipher;

  private constructor(file: string) {
    this.#db = new DatabaseSync(file);
  }

  static async open(file: string, secrets: SecretStore): Promise<Store> {
    const store = new Store(file);
    try {
      await store.#prepare(file, secrets);
      return store;
    } catch (e) {
      store.close();
      throw e;
    }
  }

  async #prepare(file: string, secrets: SecretStore): Promise<void> {
    chmodSync(file, 0o600);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    const version = Number((this.#db.prepare('PRAGMA user_version').get() as Row).user_version);
    if (version > VERSION) throw new Error('This chat file was made by a newer version of Polymander.');
    if (version === VERSION) await this.#unlock(file, secrets);
    else await this.#encrypt(secrets);
    // A reply that was being written when the hub ended will not continue.
    for (const { id } of this.#db.prepare(`SELECT id FROM messages WHERE state = 'writing'`).all() as Row[]) {
      this.#db.prepare(`UPDATE messages SET state = 'stopped', note = ? WHERE id = ?`).run(this.#seal('The app closed while this reply was being written.', `note.${id}`), id!);
    }
  }

  /** A missing key is never replaced, because a new key could not open the old chats. */
  async #unlock(file: string, secrets: SecretStore): Promise<void> {
    const id = this.#raw(KEY_ID);
    const key = id && (await secrets.get(secretName(id)));
    const lost = `Your chats are encrypted, and the password store of this computer does not have the right key for them. The chat file was not changed: ${file}. If you moved it from another computer or from a backup, bring back the password store too. To start with no chats, move the file to another folder.`;
    if (!key) throw new Error(lost);
    try {
      this.#cipher = new Cipher(Buffer.from(key, 'base64'));
      this.value(CHECK);
    } catch {
      throw new Error(lost);
    }
  }

  /** Makes a key, and encrypts what an older version saved. Either everything changes or nothing does. */
  async #encrypt(secrets: SecretStore): Promise<void> {
    const id = randomUUID();
    const key = Cipher.newKey();
    const saved = key.toString('base64');
    await secrets.set(secretName(id), saved);
    // The chats depend on this key from now on, so make sure that it is really there.
    if ((await secrets.get(secretName(id))) !== saved) throw new Error('The password store of this computer did not save the key for the chats.');
    this.#cipher = new Cipher(key);

    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.exec(SCHEMA);
      const all = (sql: string): Row[] => this.#db.prepare(sql).all() as Row[];
      const seal = (text: unknown, place: string): string => {
        const sealed = this.#seal(String(text), place);
        if (this.#open(sealed, place) !== text) throw new Error('The chats could not be encrypted, so nothing was changed.');
        return sealed;
      };
      for (const r of all('SELECT id, title FROM chats')) this.#db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(seal(r.title, `title.${r.id}`), r.id!);
      for (const { id: m } of all('SELECT id FROM messages')) {
        const r = this.#db.prepare('SELECT text, note FROM messages WHERE id = ?').get(m!) as Row;
        this.#db.prepare('UPDATE messages SET text = ?, note = ? WHERE id = ?').run(seal(r.text, `text.${m}`), seal(r.note, `note.${m}`), m!);
      }
      for (const r of all('SELECT key, value FROM settings')) this.#db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(seal(r.value, `setting.${r.key}`), r.key!);
      this.#db.prepare('INSERT INTO settings VALUES (?, ?)').run(KEY_ID, id);
      this.setValue(CHECK, true);
      this.#db.exec(`PRAGMA user_version = ${VERSION}`);
      this.#db.exec('COMMIT');
    } catch (e) {
      this.#db.exec('ROLLBACK');
      await secrets.delete(secretName(id)).catch(() => {});
      throw e;
    }
    // Leaves no readable text behind in free pages or in the write-ahead log.
    this.#db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
  }

  // An empty text stays empty, so SQL can still see which replies have none.
  #seal(text: string, place: string): string { return text && this.#cipher.seal(text, place); }
  #open(sealed: string, place: string): string { return sealed && this.#cipher.open(sealed, place); }
  #raw(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.value) : null;
  }

  close(): void { this.#db.close(); }

  chats(): ChatSummary[] {
    return (this.#db.prepare('SELECT * FROM chats ORDER BY updated_at DESC, rowid DESC').all() as Row[]).map((r) => this.#summary(r));
  }

  chat(id: string): ChatSummary | null {
    const row = this.#db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as Row | undefined;
    return row ? this.#summary(row) : null;
  }

  #summary(r: Row): ChatSummary {
    const sums = this.#db.prepare(`SELECT
      COALESCE(SUM(cost_usd), 0) AS cost,
      COALESCE(SUM(CASE WHEN cost_usd IS NULL AND billing != 'free' THEN COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) END), 0) AS unpriced,
      COALESCE(SUM(role = 'assistant' AND billing != 'free' AND input_tokens IS NULL AND state != 'writing' AND text != ''), 0) AS unknown
      FROM messages WHERE chat_id = ?`).get(r.id as string) as Row;
    const last = this.#db.prepare('SELECT state FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT 1').get(r.id as string) as Row | undefined;
    return {
      id: String(r.id), title: this.#open(String(r.title), `title.${r.id}`), vendor: String(r.vendor), model: String(r.model), modelLabel: String(r.model_label),
      state: last?.state === 'writing' ? 'writing' : last?.state === 'error' ? 'error' : 'idle',
      costUsd: Number(sums.cost), unpricedTokens: Number(sums.unpriced), costIncomplete: Number(sums.unknown) > 0, updatedAt: Number(r.updated_at),
    };
  }

  addChat(id: string, title: string, m: ModelRef): void {
    this.#db.prepare('INSERT INTO chats VALUES (?, ?, ?, ?, ?, ?)').run(id, this.#seal(title, `title.${id}`), m.vendor, m.model, m.label, Date.now());
  }
  setTitle(id: string, title: string): void { this.#db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(this.#seal(title, `title.${id}`), id); }
  setModel(id: string, m: ModelRef): void {
    this.#db.prepare('UPDATE chats SET vendor = ?, model = ?, model_label = ? WHERE id = ?').run(m.vendor, m.model, m.label, id);
  }
  touch(id: string): void { this.#db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(Date.now(), id); }
  deleteChat(id: string): void { this.#db.prepare('DELETE FROM chats WHERE id = ?').run(id); }

  messages(chatId: string): Message[] {
    return (this.#db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY seq').all(chatId) as Row[]).map((r) => ({
      id: String(r.id), chatId: String(r.chat_id), role: r.role as Message['role'], text: this.#open(String(r.text), `text.${r.id}`), state: r.state as Message['state'],
      note: this.#open(String(r.note), `note.${r.id}`), vendor: String(r.vendor), model: String(r.model), modelLabel: String(r.model_label),
      usage: r.input_tokens === null ? null : { input: Number(r.input_tokens), output: Number(r.output_tokens) },
      billing: r.billing as Message['billing'], costUsd: r.cost_usd === null ? null : Number(r.cost_usd), createdAt: Number(r.created_at),
    }));
  }

  saveMessage(m: Message): void {
    this.#db.prepare(`INSERT INTO messages (id, chat_id, role, text, state, note, vendor, model, model_label, input_tokens, output_tokens, billing, cost_usd, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET text = excluded.text, state = excluded.state, note = excluded.note,
        input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, billing = excluded.billing, cost_usd = excluded.cost_usd`)
      .run(m.id, m.chatId, m.role, this.#seal(m.text, `text.${m.id}`), m.state, this.#seal(m.note, `note.${m.id}`), m.vendor, m.model, m.modelLabel,
        m.usage?.input ?? null, m.usage?.output ?? null, m.billing, m.costUsd, m.createdAt);
  }

  value<T>(key: string): T | null {
    const sealed = this.#raw(key);
    return sealed === null ? null : (JSON.parse(this.#open(sealed, `setting.${key}`)) as T);
  }
  setValue(key: string, value: unknown): void {
    this.#db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, this.#seal(JSON.stringify(value), `setting.${key}`));
  }

  settings(): Settings {
    return {
      theme: this.value<string>('theme') ?? DEFAULTS.theme,
      defaultModel: this.value<ModelRef>('defaultModel'),
      layout: this.value<Settings['layout']>('layout'),
    };
  }
}
