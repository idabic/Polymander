// Keys, sign-in tokens and the key that encrypts the chats. They live in the macOS Keychain, or in the password keyring of a Linux desktop, and nowhere else.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

export class MemorySecrets implements SecretStore {
  #items = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.#items.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.#items.set(name, value); }
  async delete(name: string): Promise<void> { this.#items.delete(name); }
}

const NOT_FOUND = 44;
// `security -i` reads one command per line and cuts long lines, so long values are stored in parts.
const PART = 1000;

function runProgram(program: string, args: string[], stdin = ''): Promise<{ code: number; out: string; problem: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let problem = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    p.stderr.setEncoding('utf8').on('data', (d: string) => { problem += d; });
    p.on('error', reject);
    p.on('close', (code) => resolve({ code: code ?? 1, out, problem }));
    p.stdin.on('error', () => {});
    p.stdin.end(stdin);
  });
}
const security = (args: string[], stdin = ''): ReturnType<typeof runProgram> => runProgram('/usr/bin/security', args, stdin);

/**
 * Uses Apple's `security` program. Values go in through standard input, never as an argument,
 * because arguments are visible to other programs in the process list.
 */
export class KeychainSecrets implements SecretStore {
  #service: string;
  #queue: Promise<unknown> = Promise.resolve();
  constructor(service = 'Polymander') {
    if (!/^[\w .-]+$/.test(service)) throw new Error('Invalid keychain service name');
    this.#service = service;
  }

  #serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job, job);
    this.#queue = run.catch(() => {});
    return run;
  }

  async #read(account: string): Promise<string | null> {
    const r = await security(['find-generic-password', '-s', this.#service, '-a', account, '-w']);
    if (r.code === NOT_FOUND) return null;
    if (r.code !== 0) throw new Error('The macOS Keychain is locked or refused access.');
    return Buffer.from(r.out.trim(), 'base64').toString('utf8');
  }

  async #write(account: string, value: string): Promise<void> {
    const data = Buffer.from(value, 'utf8').toString('base64');
    const line = `add-generic-password -U -s "${this.#service}" -a "${account}" -w "${data}"\n`;
    await security(['-i'], line);
    // `security -i` does not report failures in its exit code, so read the value back.
    if ((await this.#read(account)) !== value) throw new Error('The macOS Keychain did not save the value.');
  }

  async #remove(account: string): Promise<void> {
    const r = await security(['delete-generic-password', '-s', this.#service, '-a', account]);
    if (r.code !== 0 && r.code !== NOT_FOUND) throw new Error('The macOS Keychain did not delete the value.');
  }

  async #index(name: string): Promise<{ set: string; parts: number } | null> {
    const raw = await this.#read(name);
    return raw ? (JSON.parse(raw) as { set: string; parts: number }) : null;
  }

  get(name: string): Promise<string | null> {
    return this.#serial(async () => {
      const index = await this.#index(name);
      if (!index) return null;
      let bytes = '';
      for (let i = 0; i < index.parts; i++) bytes += (await this.#read(`${name}.${index.set}.${i}`)) ?? '';
      return Buffer.from(bytes, 'base64').toString('utf8');
    });
  }

  set(name: string, value: string): Promise<void> {
    return this.#serial(async () => {
      const old = await this.#index(name);
      const set = randomBytes(4).toString('hex');
      const bytes = Buffer.from(value, 'utf8').toString('base64');
      const parts = Math.ceil(bytes.length / PART);
      for (let i = 0; i < parts; i++) await this.#write(`${name}.${set}.${i}`, bytes.slice(i * PART, (i + 1) * PART));
      // The index changes last, so a crash halfway leaves the old value in place.
      await this.#write(name, JSON.stringify({ set, parts }));
      if (old) for (let i = 0; i < old.parts; i++) await this.#remove(`${name}.${old.set}.${i}`);
    });
  }

  delete(name: string): Promise<void> {
    return this.#serial(async () => {
      const old = await this.#index(name);
      if (!old) return;
      for (let i = 0; i < old.parts; i++) await this.#remove(`${name}.${old.set}.${i}`);
      await this.#remove(name);
    });
  }
}

const NO_KEYRING = 'The password keyring of this desktop is locked or not running, so Polymander cannot keep your keys and chats safe there. Unlock it, or install one such as gnome-keyring, and then sign out and in again.';

/**
 * Uses `secret-tool`, which talks to the keyring of the Linux desktop (GNOME Keyring, KWallet or another one).
 * Values go in through standard input here too. There is no fallback to a file, because a file would not be protected.
 */
export class KeyringSecrets implements SecretStore {
  #service: string;
  #program: string;
  constructor(service = 'Polymander', program = '/usr/bin/secret-tool') {
    this.#service = service;
    this.#program = program;
  }

  async #run(args: string[], stdin?: string): Promise<{ found: boolean; out: string }> {
    const r = await runProgram(this.#program, args, stdin).catch(() => { throw new Error(NO_KEYRING); });
    // It ends with 1 both when nothing was found and when something went wrong. Only the second has a message.
    if (r.code !== 0 && r.problem.trim()) throw new Error(NO_KEYRING);
    return { found: r.code === 0, out: r.out };
  }

  async get(name: string): Promise<string | null> {
    const { found, out } = await this.#run(['lookup', 'service', this.#service, 'account', name]);
    return found && out ? Buffer.from(out.trim(), 'base64').toString('utf8') : null;
  }

  async set(name: string, value: string): Promise<void> {
    await this.#run(['store', `--label=${this.#service}`, 'service', this.#service, 'account', name], Buffer.from(value, 'utf8').toString('base64'));
    if ((await this.get(name)) !== value) throw new Error(NO_KEYRING);
  }

  async delete(name: string): Promise<void> {
    await this.#run(['clear', 'service', this.#service, 'account', name]);
  }
}

/** A copy of the app with its own data folder (POLYMANDER_HOME) gets its own keys too, so tests never see the real ones. */
export function systemSecrets(home = process.env.POLYMANDER_HOME): SecretStore {
  const service = home ? `Polymander ${createHash('sha256').update(home).digest('hex').slice(0, 12)}` : 'Polymander';
  return process.platform === 'darwin' ? new KeychainSecrets(service) : new KeyringSecrets(service);
}
