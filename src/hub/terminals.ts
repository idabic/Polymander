// Runs the user's own, unmodified Claude Code in a terminal.
//
// The rule for this file: the hub only carries keys and screen output between Claude Code and the window.
// Claude Code does its own sign-in. The hub never looks for, reads, stores or logs that sign-in, and it does
// not look into the output. See docs/claude-code.md.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import type { IPty } from 'node-pty';
import type { TerminalInfo } from '../shared/types.ts';
import { UserError } from './errors.ts';
import type { Emit } from './hub.ts';
import type { Store } from './store.ts';

/** Returns the path of the installed program, or null. */
export type FindClaude = () => Promise<string | null>;
/** Anthropic's own command, as on https://code.claude.com/docs/en/setup. Its script compares the checksum of what it downloads. */
export const INSTALLER = ['/bin/bash', '-c', 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash'];
export interface ClaudeSetup { find: FindClaude; installer: string[]; projects: string }

interface Saved { id: string; folder: string; updatedAt: number }
interface Terminal {
  info: TerminalInfo;
  pty: IPty | null;
  cols: number;
  rows: number;
  /** Recent output, in memory only, for a window that opens the panel later. */
  recent: string;
  waiting: string;
  timer: NodeJS.Timeout | null;
  /** How much output there has been in all. */
  end: number;
}

const KEEP = 1_000_000;
const MOST = 12;
/** Leaves the full screen and mouse modes that a program may not have cleaned up. */
const TIDY = '\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m\r\n';
const ENDED = 'Claude Code is not running here.\r\nPress Enter to start it, or C to continue the last conversation in this folder.\r\n';
const CHOICES = "Press Enter to install it here, R to look again, or P to open Anthropic's install page.\r\n";
const MISSING = `Claude Code is not installed on this computer yet.\r\nPolymander can run Anthropic's own installer for you. It downloads about 340 MB and needs no password.\r\n\r\n${CHOICES}`;
const INSTALLING = "Installing Claude Code with Anthropic's own installer. It can take a few minutes and shows no progress while it downloads.\r\nClaude Code starts here when it is ready. Control C stops the installation.\r\n\r\n";
const NOT_INSTALLED = `\r\nThe installation did not finish. If there is a message above, it says why.\r\n${CHOICES}`;

export class Terminals {
  #all = new Map<string, Terminal>();
  #store: Store;
  #emit: Emit;
  #claude: ClaudeSetup;

  constructor(store: Store, emit: Emit, claude: ClaudeSetup) {
    this.#store = store;
    this.#emit = emit;
    this.#claude = claude;
    // Made once. Someone who deletes it gets it back only when they open it.
    if (!store.value('projectsMade')) {
      this.#isThere(this.projects);
      store.setValue('projectsMade', true);
    }
    for (const s of store.value<Saved[]>('terminals') ?? []) this.#add(s, 'ended', ENDED);
  }

  get projects(): string { return this.#claude.projects; }

  /** Whether a folder exists. The projects folder is made when it does not. */
  #isThere(folder: string): boolean {
    if (folder === this.projects) try { mkdirSync(folder, { recursive: true }); } catch { /* Then it is not there. */ }
    return isFolder(folder);
  }

  list(): TerminalInfo[] { return [...this.#all.values()].map((t) => t.info); }

  async open(folder: unknown, cols: unknown, rows: unknown): Promise<TerminalInfo> {
    if (typeof folder !== 'string' || !isAbsolute(folder) || !this.#isThere(folder)) throw new UserError('This folder does not exist any more.');
    if (this.#all.size >= MOST) throw new UserError('Too many Claude Code panels are open. Close one first.');
    const t = this.#add({ id: `term-${randomUUID()}`, folder, updatedAt: Date.now() }, 'ended', '');
    this.#resizeTo(t, cols, rows);
    this.#save();
    await this.#start(t, false);
    return t.info;
  }

  async start(id: string, continueLast: boolean): Promise<TerminalInfo> {
    const t = this.#get(id);
    if (t.info.state !== 'running' && t.info.state !== 'installing') await this.#start(t, continueLast);
    return t.info;
  }

  async install(id: string): Promise<void> {
    const t = this.#get(id);
    if (t.info.state !== 'missing') return;
    if (this.list().some((x) => x.state === 'installing')) throw new UserError('Claude Code is being installed in another panel already.');
    this.#state(t, 'installing');
    this.#clear(t);
    this.#output(t, INSTALLING);
    await this.#run(t, this.#claude.installer, homedir(), async () => {
      if (await this.#claude.find()) {
        if (this.#all.get(id) === t) await this.#start(t, false);
        return;
      }
      this.#output(t, TIDY + NOT_INSTALLED);
      this.#state(t, 'missing');
    });
  }

  read(id: string): { terminal: TerminalInfo; output: string; end: number } {
    const t = this.#get(id);
    this.#flush(t);
    return { terminal: t.info, output: t.recent, end: t.end };
  }

  write(id: string, data: unknown): void {
    if (typeof data === 'string') this.#get(id).pty?.write(data);
  }

  resize(id: string, cols: unknown, rows: unknown): void {
    const t = this.#get(id);
    if (this.#resizeTo(t, cols, rows)) t.pty?.resize(t.cols, t.rows);
  }

  remove(id: string): void {
    const t = this.#get(id);
    this.#all.delete(id);
    if (t.timer) clearTimeout(t.timer);
    end(t.pty);
    this.#save();
    this.#emit('terminalClosed', { id });
  }

  close(): void {
    for (const t of this.#all.values()) {
      if (t.timer) clearTimeout(t.timer);
      end(t.pty);
    }
    this.#all.clear();
  }

  #get(id: string): Terminal {
    const t = this.#all.get(id);
    if (!t) throw new UserError('This Claude Code panel is closed.');
    return t;
  }

  #add({ id, folder, updatedAt }: Saved, state: TerminalInfo['state'], recent: string): Terminal {
    const t: Terminal = {
      info: { id, folder, name: basename(folder) || folder, state, updatedAt },
      pty: null, cols: 80, rows: 24, recent, waiting: '', timer: null, end: recent.length,
    };
    this.#all.set(id, t);
    return t;
  }

  #save(): void {
    this.#store.setValue('terminals', this.list().map(({ id, folder, updatedAt }): Saved => ({ id, folder, updatedAt })));
  }

  #resizeTo(t: Terminal, cols: unknown, rows: unknown): boolean {
    const fits = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 2 && (n as number) <= 1000;
    if (!fits(cols) || !fits(rows)) return false;
    t.cols = cols;
    t.rows = rows;
    return true;
  }

  #state(t: Terminal, state: TerminalInfo['state']): void {
    t.info = { ...t.info, state };
    this.#emit('terminal', t.info);
  }

  async #start(t: Terminal, continueLast: boolean): Promise<void> {
    // Set first, so two quick requests cannot start two programs.
    t.info = { ...t.info, updatedAt: Date.now() };
    this.#state(t, 'running');
    this.#clear(t);
    const fail = (state: 'ended' | 'missing', words: string): void => {
      this.#output(t, words);
      this.#state(t, state);
    };
    const program = await this.#claude.find();
    if (this.#all.get(t.info.id) !== t) return;
    if (!program) return fail('missing', MISSING);
    if (!this.#isThere(t.info.folder)) return fail('ended', 'This folder does not exist any more.\r\n');
    await this.#run(t, [program, ...(continueLast ? ['--continue'] : [])], t.info.folder, () => fail('ended', TIDY + ENDED));
    this.#save();
  }

  async #run(t: Terminal, command: string[], cwd: string, ended: () => unknown): Promise<void> {
    try {
      const { spawn } = await import('node-pty');
      if (this.#all.get(t.info.id) !== t) return;
      // The user's own shell sets up PATH and the rest, as in Terminal. Then the program takes its place.
      const pty = spawn(userShell(), ['-l', '-i', '-c', 'exec "$0" "$@"', ...command], { name: 'xterm-256color', cols: t.cols, rows: t.rows, cwd, env: environment() });
      t.pty = pty;
      pty.onData((data) => { if (t.pty === pty) this.#output(t, data); });
      pty.onExit(() => {
        if (t.pty !== pty || this.#all.get(t.info.id) !== t) return;
        t.pty = null;
        void ended();
      });
    } catch {
      this.#output(t, 'The terminal could not be started.\r\n');
      this.#state(t, 'ended');
    }
  }

  #clear(t: Terminal): void {
    t.recent = '';
    this.#output(t, '\x1bc');
  }

  /** Collects output for a moment, because a program can send thousands of small pieces a second. */
  #output(t: Terminal, data: string): void {
    t.waiting += data;
    t.timer ??= setTimeout(() => this.#flush(t), 8);
  }

  #flush(t: Terminal): void {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    if (!t.waiting) return;
    const data = t.waiting;
    t.waiting = '';
    this.#emit('terminalOutput', { id: t.info.id, at: t.end, data });
    t.end += data.length;
    t.recent = (t.recent + data).slice(-KEEP);
  }
}

/** Closing the terminal is the signal that Terminal sends too when its window closes. */
function end(pty: IPty | null): void {
  try { pty?.kill('SIGHUP'); } catch { /* It has ended already. */ }
}

function isFolder(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function userShell(): string {
  const shell = process.env.SHELL || userInfo().shell || '';
  // Other shells pass arguments in their own ways.
  return /\/(zsh|bash)$/.test(shell) ? shell : process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

/** The user's environment as it is, without what belongs to this app or to a Claude Code that started it. */
function environment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const k of ['ELECTRON_RUN_AS_NODE', 'POLYMANDER_HOME', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION']) delete env[k];
  env.COLORTERM = 'truecolor';
  // An app that was opened from the Dock has no language set, and then accents and symbols break.
  if (!env.LANG && !env.LC_ALL) env.LANG = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8';
  return env;
}

const isProgram = (path: string): boolean => {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
};

/** Looks in the usual places first, and then asks the user's shell. */
export const findClaude: FindClaude = async () => {
  const folders = [join(homedir(), '.local/bin'), join(homedir(), '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(':')];
  const known = folders.filter(isAbsolute).map((f) => join(f, 'claude')).find(isProgram);
  if (known) return known;
  const answer = await new Promise<string>((resolve) => {
    // The marks keep the answer apart from anything that the user's shell prints when it starts.
    const child = execFile(userShell(), ['-l', '-i', '-c', 'echo "<<$(command -v claude)>>"'], { timeout: 5000, env: environment() }, (_e, out) => resolve(out));
    child.stdin?.end();
  });
  const path = /<<(\/[^\n]+)>>/.exec(answer)?.[1];
  return path && isProgram(path) ? path : null;
};
