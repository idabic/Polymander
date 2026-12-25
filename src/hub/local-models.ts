// Sets up Ollama and its models: get the program, start it, and download or remove models.
// Everything here runs only after the user asked for it. See docs/ollama.md.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { homedir, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createZstdDecompress } from 'node:zlib';
import { dataDir } from '../shared/paths.ts';
import type { Fit, LocalModel, LocalState } from '../shared/types.ts';
import { UserError, explain } from './errors.ts';

const execute = promisify(execFile);

/** The same file that Ollama's own install script uses on a Mac. */
const DOWNLOAD = 'https://ollama.com/download/Ollama-darwin.zip';
/** Where Ollama's own install script for Linux gets its file. The answer has the size and the checksum too. */
const RELEASE = 'https://api.github.com/repos/ollama/ollama/releases/latest';
const REGISTRY = 'https://registry.ollama.ai';
/** Signed by Ollama with a certificate from Apple. The team id is the one that AutoPkg and Installomator check too. */
const SIGNED_BY_OLLAMA = '=identifier "com.electron.ollama" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "3MU9H2V9Y9"';
const PROGRAM_ROOM = { mac: 2e9, linux: 8e9 };
/** Free space that a model download must leave, because a computer slows down on a full disk. */
const SPARE = 3e9;

/** A short choice. Any other model can be found by name. Sizes are from Ollama's registry on 22 December 2026. */
const SUGGESTED: { name: string; label: string; about: string; size: number }[] = [
  { name: 'qwen3.5:0.8b', label: 'Qwen 3.5, 0.8B', about: 'Very small and quick, for simple questions', size: 1322069277 },
  { name: 'qwen3.5:2b', label: 'Qwen 3.5, 2B', about: 'Small, for short texts and summaries', size: 2683396812 },
  { name: 'qwen3.5:4b', label: 'Qwen 3.5, 4B', about: 'All-round, for a computer with little memory', size: 3324173934 },
  { name: 'gemma4:e2b', label: 'Gemma 4, E2B', about: "Google's small all-round model", size: 4587156505 },
  { name: 'qwen3.5:9b', label: 'Qwen 3.5, 9B', about: 'All-round, better at longer tasks', size: 6550825550 },
  { name: 'gemma4:e4b', label: 'Gemma 4, E4B', about: "Google's all-round model, one size up", size: 6583656505 },
  { name: 'gemma4:12b', label: 'Gemma 4, 12B', about: "Google's medium model", size: 8021618941 },
  { name: 'gpt-oss:20b', label: 'gpt-oss, 20B', about: "OpenAI's open model, for reasoning", size: 13793441566 },
  { name: 'qwen3.8:27b', label: 'Qwen 3.8, 27B', about: 'For coding and longer work', size: 17741872154 },
  { name: 'gemma4:26b', label: 'Gemma 4, 26B', about: "Google's large model", size: 18731025629 },
];

/** Ollama passes these models on to its own cloud instead of running them here. */
export const isRemoteName = (name: string): boolean => /[:-]cloud$/.test(name);

/** A rough guide: the model and its working memory should leave room for the system and other apps. */
export function fitFor(size: number, memory: number): Fit {
  const need = size * 1.1 + 5e8;
  return need <= memory / 2 ? 'good' : need <= (memory * 2) / 3 ? 'tight' : 'big';
}

export interface LocalOptions {
  system?: 'mac' | 'linux';
  host?: string;
  download?: string;
  release?: string;
  registry?: string;
  /** Where the program may be. The first folder that can be written to gets a new one. */
  folders?: string[];
  /** Other places of the `ollama` command, for people who installed it without the app. */
  commands?: string[];
  verify?: (app: string) => Promise<void>;
  launch?: (program: string) => Promise<void>;
  memory?: number;
  free?: () => Promise<number>;
}

interface Install { stop: AbortController; done: number; total: number; step: 'downloading' | 'checking' }
interface Download { name: string; stop: AbortController; done: number; total: number; step: 'waiting' | 'downloading' | 'checking'; at: number }

export class LocalModels {
  /** The hub sets these. `onModels` runs when a model or the program came or went. */
  onState: (s: LocalState) => void = () => {};
  onModels: () => void = () => {};

  #o: Required<LocalOptions>;
  #program: LocalState['program'] = 'missing';
  #busy: 'installing' | 'starting' | null = null;
  #install: Install | null = null;
  #models: LocalModel[] = [];
  #downloads = new Map<string, Download>();
  #problem = '';
  #timer: NodeJS.Timeout | null = null;
  #closed = false;

  constructor(o: LocalOptions = {}) {
    const system = o.system ?? (process.platform === 'darwin' ? 'mac' : 'linux');
    this.#o = {
      system, host: 'http://127.0.0.1:11434', download: DOWNLOAD, release: RELEASE, registry: REGISTRY,
      folders: system === 'mac' ? ['/Applications', join(homedir(), 'Applications')] : [join(dataDir(), 'ollama')],
      commands: system === 'mac' ? ['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama'] : ['/usr/local/bin/ollama', '/usr/bin/ollama', join(homedir(), '.local/bin/ollama')],
      verify, launch, memory: totalmem(), free: freeSpace, ...o,
    };
  }

  /** The installed program: the app, or else the command. */
  find(): string | null {
    return [...this.#o.folders.map((f) => join(f, this.#o.system === 'mac' ? 'Ollama.app' : 'bin/ollama')), ...this.#o.commands].find((p) => existsSync(p)) ?? null;
  }

  async state(): Promise<LocalState> {
    await this.#look();
    return this.#state();
  }

  async install(): Promise<void> {
    if (this.#busy) return;
    if (this.find()) return this.start();
    this.#problem = '';
    this.#busy = 'installing';
    const job: Install = { stop: new AbortController(), done: 0, total: 0, step: 'downloading' };
    this.#install = job;
    this.#changed();
    void this.#get(job).then(
      () => { this.#busy = this.#install = null; return this.start(); },
      (e: unknown) => {
        this.#busy = this.#install = null;
        if (!job.stop.signal.aborted) this.#problem = explain(e, 'Ollama', 'The download of Ollama stopped. Check your internet connection and try again.').message;
        this.#changed();
      },
    );
  }

  cancelInstall(): void { if (this.#install?.step === 'downloading') this.#install.stop.abort(); }

  async start(): Promise<void> {
    if (this.#busy) return;
    const program = this.find();
    if (!program) throw new UserError('Ollama is not installed on this computer.');
    this.#problem = '';
    this.#busy = 'starting';
    this.#changed();
    try {
      await this.#o.launch(program);
      for (let i = 0; i < 120 && !this.#closed && !(await this.#answers()); i++) await new Promise((r) => setTimeout(r, 500));
      if (!this.#closed && !(await this.#answers())) this.#problem = `Ollama was opened but does not answer yet.${this.#o.system === 'mac' ? ' Look for a question from Ollama or macOS on your screen.' : ''}`;
    } catch {
      this.#problem = this.#o.system === 'mac' ? 'macOS could not open Ollama. Open it from the Applications folder.' : `Ollama could not be started from ${program}.`;
    }
    this.#busy = null;
    await this.#look();
    this.#changed();
    this.onModels();
  }

  /** Looks up a model by the name that Ollama's library shows. */
  async lookUp(raw: unknown): Promise<LocalModel> {
    const name = modelName(raw);
    const known = SUGGESTED.find((s) => s.name === name);
    return this.#describe(name, await this.#size(name), known);
  }

  async pull(raw: unknown): Promise<void> {
    const name = modelName(raw);
    if (this.#downloads.has(name)) return;
    const job: Download = { name, stop: new AbortController(), done: 0, total: SUGGESTED.find((s) => s.name === name)?.size ?? 0, step: 'waiting', at: Date.now() };
    this.#problem = '';
    this.#downloads.set(name, job);
    this.#changed();
    try {
      // The registry knows the exact size. Without it, the size from the list has to do.
      job.total = await this.#size(name).catch((e: unknown) => { if (job.total) return job.total; throw e; });
      const others = [...this.#downloads.values()].filter((d) => d !== job).reduce((n, d) => n + d.total - d.done, 0);
      const free = (await this.#o.free()) - others;
      if (free < job.total + SPARE) throw new UserError(`There is not enough free disk space. ${name} needs ${gb(job.total)} and about ${gb(SPARE)} should stay free, but ${others ? 'after the other downloads ' : ''}only ${gb(Math.max(0, free))} is left.`);
    } catch (e) {
      this.#downloads.delete(name);
      this.#changed();
      throw e;
    }
    void this.#pull(job).catch((e: unknown) => {
      if (!job.stop.signal.aborted) this.#problem = explain(e, 'Ollama', `The download of ${name} stopped. Press Download to go on from there.`).message;
    }).finally(async () => {
      this.#downloads.delete(name);
      await this.#look();
      this.#changed();
      this.onModels();
    });
  }

  cancelPull(name: unknown): void { this.#downloads.get(String(name))?.stop.abort(); }

  async remove(name: unknown): Promise<void> {
    if (typeof name !== 'string') throw new UserError('This model is not installed.');
    try {
      const r = await fetch(`${this.#o.host}/api/delete`, { method: 'DELETE', body: JSON.stringify({ model: name }), signal: AbortSignal.timeout(60_000) });
      if (!r.ok && r.status !== 404) throw new UserError(`Ollama could not remove ${name} (${r.status}).`);
    } catch (e) {
      throw explain(e, 'Ollama', 'Ollama is not running, so the model was not removed.');
    }
    await this.#look();
    this.#changed();
    this.onModels();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#install?.stop.abort();
    for (const d of this.#downloads.values()) d.stop.abort();
  }

  #describe(name: string, size: number, known?: { label: string; about: string }): LocalModel {
    return { name, label: known?.label ?? name, about: known?.about ?? '', size, fit: fitFor(size, this.#o.memory) };
  }

  async #state(): Promise<LocalState> {
    const here = new Set(this.#models.map((m) => m.name));
    const order: Fit[] = ['good', 'tight', 'big'];
    const suggested = SUGGESTED.filter((s) => !here.has(s.name)).map((s) => this.#describe(s.name, s.size, s))
      // The largest model that fits well is usually the best one for this computer.
      .sort((a, b) => order.indexOf(a.fit) - order.indexOf(b.fit) || (a.fit === 'big' ? a.size - b.size : b.size - a.size));
    return {
      program: this.#busy ?? this.#program, problem: this.#problem,
      install: this.#install && { done: this.#install.done, total: this.#install.total, step: this.#install.step },
      memory: this.#o.memory, free: await this.#o.free().catch(() => 0),
      models: this.#models, suggested,
      downloads: [...this.#downloads.values()].map(({ name, done, total, step }) => ({ name, done, total, step })),
    };
  }

  /** Tells the window, at most five times a second. */
  #changed(): void {
    if (this.#closed) return;
    this.#timer ??= setTimeout(() => {
      this.#timer = null;
      void this.#state().then((s) => { if (!this.#closed) this.onState(s); });
    }, 200);
  }

  async #answers(): Promise<boolean> {
    return fetch(`${this.#o.host}/api/version`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  }

  async #look(): Promise<void> {
    try {
      const r = await fetch(`${this.#o.host}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error();
      const { models = [] } = (await r.json()) as { models?: { name: string; size?: number; remote_host?: string }[] };
      this.#models = models.filter((m) => !m.remote_host && !isRemoteName(m.name)).map((m) => this.#describe(m.name, m.size ?? 0, SUGGESTED.find((s) => s.name === m.name)));
      this.#program = 'running';
    } catch {
      this.#models = [];
      this.#program = this.find() ? 'stopped' : 'missing';
    }
  }

  async #size(name: string): Promise<number> {
    if (isRemoteName(name)) throw new UserError("This model runs in Ollama's cloud and not on this computer.");
    const [path, tag] = name.split(':') as [string, string];
    let r: Response;
    try {
      r = await fetch(`${this.#o.registry}/v2/${path.includes('/') ? path : `library/${path}`}/manifests/${tag}`, { headers: { accept: 'application/vnd.docker.distribution.manifest.v2+json' }, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw explain(e, "Ollama's library");
    }
    if (r.status === 404) throw new UserError(`Ollama's library has no model called ${name}. Check the name on ollama.com/library.`);
    if (!r.ok) throw new UserError(`Ollama's library answered with an error (${r.status}). Try again in a moment.`);
    const { layers = [], config } = (await r.json().catch(() => ({}))) as { layers?: { size?: number }[]; config?: { size?: number } };
    const size = layers.reduce((n, l) => n + (l.size ?? 0), config?.size ?? 0);
    if (!size) throw new UserError(`Ollama's library does not say how big ${name} is.`);
    return size;
  }

  async #pull(job: Download): Promise<void> {
    const r = await fetch(`${this.#o.host}/api/pull`, { method: 'POST', body: JSON.stringify({ model: job.name }), signal: job.stop.signal });
    if (!r.ok || !r.body) throw new UserError(`Ollama could not start the download of ${job.name} (${r.status}).`);
    const parts = new Map<string, number>();
    let rest = '';
    let success = false;
    const line = (text: string): void => {
      if (!text.trim()) return;
      const x = JSON.parse(text) as { status?: string; digest?: string; completed?: number; error?: string };
      if (x.error) throw new UserError(`Ollama could not download ${job.name}. ${x.error.slice(0, 300)}`);
      if (x.digest && x.completed !== undefined) {
        parts.set(x.digest, x.completed);
        job.done = Math.min(job.total, [...parts.values()].reduce((a, b) => a + b, 0));
        job.step = 'downloading';
      } else if (/^(verifying|writing)/.test(x.status ?? '')) job.step = 'checking';
      if (x.status === 'success') success = true;
      this.#changed();
    };
    for await (const text of r.body.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      lines.forEach(line);
    }
    line(rest);
    if (!success) throw new UserError(`The download of ${job.name} stopped. Press Download to go on from there.`);
  }

  async #get(job: Install): Promise<void> {
    const room = PROGRAM_ROOM[this.#o.system];
    if ((await this.#o.free()) < room) throw new UserError(`Ollama needs about ${gb(room)} of free disk space to install.`);
    return this.#o.system === 'mac' ? this.#getForMac(job) : this.#getForLinux(job);
  }

  async #download(job: Install, url: string, file: string): Promise<void> {
    const r = await fetch(url, { signal: job.stop.signal });
    if (!r.ok || !r.body) throw new UserError(`Ollama's website answered with an error (${r.status}). Try again in a moment.`);
    job.total ||= Number(r.headers.get('content-length')) || 0;
    const count = new Transform({ transform: (chunk: Buffer, _e, next) => { job.done += chunk.length; this.#changed(); next(null, chunk); } });
    await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(file), { signal: job.stop.signal });
    job.step = 'checking';
    this.#changed();
  }

  /** Ollama for Linux is an archive with `bin` and `lib`. In the home folder it needs no administrator. */
  async #getForLinux(job: Install): Promise<void> {
    const to = this.#o.folders[0]!;
    const name = `ollama-linux-${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.zst`;
    const answer = await fetch(this.#o.release, { headers: { accept: 'application/vnd.github+json' }, signal: job.stop.signal });
    const { assets = [] } = (await answer.json().catch(() => ({}))) as { assets?: { name: string; size: number; digest?: string; browser_download_url: string }[] };
    const asset = assets.find((a) => a.name === name);
    const sum = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1];
    if (!asset || !sum) throw new UserError("Ollama's release page did not answer as expected. Try again later, or install Ollama from its website.");
    job.total = asset.size;
    // Beside its final place, because /tmp is often in memory and this is a big file.
    mkdirSync(join(to, '..'), { recursive: true });
    const work = mkdtempSync(`${to}-new-`);
    try {
      const file = join(work, name);
      await this.#download(job, asset.browser_download_url, file);
      const hash = createHash('sha256');
      await pipeline(createReadStream(file), hash);
      if (hash.digest('hex') !== sum) throw new UserError('The downloaded file is damaged or was changed, so it was deleted and not installed.');
      const unpacked = join(work, 'ollama');
      mkdirSync(unpacked);
      const tar = spawn('tar', ['-x', '-f', '-', '-C', unpacked], { stdio: ['pipe', 'ignore', 'ignore'] });
      const ended = new Promise<number | null>((resolve, reject) => { tar.once('close', resolve); tar.once('error', reject); });
      ended.catch(() => {});
      await pipeline(createReadStream(file), createZstdDecompress(), tar.stdin);
      if ((await ended) !== 0 || !existsSync(join(unpacked, 'bin/ollama'))) throw new UserError('The downloaded file could not be unpacked, so Ollama was not installed.');
      if (this.#closed || this.find()) return;
      // What is left here has no program in it, or find() would have found it.
      rmSync(to, { recursive: true, force: true });
      renameSync(unpacked, to);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  async #getForMac(job: Install): Promise<void> {
    const work = mkdtempSync(join(tmpdir(), 'polymander-'));
    try {
      const zip = join(work, 'Ollama.zip');
      await this.#download(job, this.#o.download, zip);
      await execute('/usr/bin/ditto', ['-x', '-k', zip, work]);
      const app = join(work, 'Ollama.app');
      try { await this.#o.verify(app); } catch {
        throw new UserError('The downloaded file is not signed by Ollama and approved by Apple, so it was deleted and not installed.');
      }
      if (this.#closed) return;
      await this.#place(app);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** Puts the app in the first folder that this user may write to. It never replaces an Ollama that is there. */
  async #place(app: string): Promise<void> {
    if (this.find()) return;
    for (const folder of this.#o.folders) {
      const to = join(folder, 'Ollama.app');
      try {
        if (folder.startsWith(homedir())) mkdirSync(folder, { recursive: true });
        accessSync(folder, constants.W_OK);
        try { renameSync(app, to); } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
          await execute('/usr/bin/ditto', [app, to]);
        }
        return;
      } catch { /* The next folder. */ }
    }
    throw new UserError("Ollama could not be put in the Applications folder. Install it from Ollama's website instead.");
  }
}

function modelName(raw: unknown): string {
  // People paste the whole command from Ollama's website.
  const name = (typeof raw === 'string' ? raw : '').trim().replace(/^ollama\s+(run|pull)\s+/, '').replace(/^https:\/\/ollama\.com\/(library\/)?/, '').toLowerCase();
  if (!/^[a-z0-9][\w.-]*(\/[a-z0-9][\w.-]*)?(:[a-z0-9][\w.-]*)?$/.test(name) || name.length > 200) throw new UserError('Write the name as in Ollama\'s library, for example "qwen3.5:4b".');
  return name.includes(':') ? name : `${name}:latest`;
}

const gb = (n: number): string => `${(n / 1e9).toFixed(1)} GB`;

/** Models are in the home folder. The nearest folder that exists is on the same disk. */
async function freeSpace(): Promise<number> {
  const s = await statfs(process.env.OLLAMA_MODELS && existsSync(process.env.OLLAMA_MODELS) ? process.env.OLLAMA_MODELS : homedir());
  return s.bavail * s.bsize;
}

/** Throws unless the app is signed by Ollama, is unchanged, and passes Gatekeeper, the check of macOS itself. */
export async function verify(app: string, requirement = SIGNED_BY_OLLAMA): Promise<void> {
  await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R${requirement}`, app]);
  await execute('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
}

async function launch(program: string): Promise<void> {
  // "hidden" is what Ollama's own installer uses: it starts in the menu bar without a window.
  if (program.endsWith('.app')) return void (await execute('/usr/bin/open', ['-a', program, '--args', 'hidden']));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(program, ['serve'], { detached: true, stdio: 'ignore', env });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
}
