// Runs a hub behind a local socket that only this user can open.
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { type Server, type Socket, connect, createServer } from 'node:net';
import { join } from 'node:path';
import { readLines, writeLine } from '../shared/lines.ts';
import { dataDir, projectsFolder, socketPath } from '../shared/paths.ts';
import type { Request } from '../shared/protocol.ts';
import { UserError, redact } from './errors.ts';
import { Hub } from './hub.ts';
import { type SecretStore, systemSecrets } from './secrets.ts';
import { Store } from './store.ts';
import { allVendors } from './vendors/index.ts';
import { type FindClaude, INSTALLER, findClaude as realClaude } from './terminals.ts';
import type { VendorModule } from './vendors/types.ts';

export interface HubOptions {
  dir?: string;
  secrets?: SecretStore;
  vendors?: (secrets: SecretStore, store: Store) => VendorModule[];
  /** Tests pass a stand-in, so they never start the real Claude Code. */
  findClaude?: FindClaude;
  /** The program and arguments that install Claude Code. */
  installClaude?: string[];
}

export class AlreadyRunning extends Error {}

export async function startHub({ dir: chosen, secrets = systemSecrets(), vendors = allVendors, findClaude = realClaude, installClaude = INSTALLER }: HubOptions = {}): Promise<{ close(): Promise<void> }> {
  const dir = chosen ?? dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = socketPath(dir);
  if (await answers(path)) throw new AlreadyRunning('A hub is already running for this folder.');
  rmSync(path, { force: true });

  const clients = new Set<Socket>();
  const store = await Store.open(join(dir, 'commander.sqlite'), secrets);
  const hub = new Hub(store, secrets, vendors(secrets, store), (event, data) => {
    for (const c of clients) writeLine(c, { event, data });
  }, { find: findClaude, installer: installClaude, projects: chosen ? join(chosen, 'projects') : projectsFolder() });

  const server = createServer((socket) => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    readLines(socket, (value) => void answer(hub, socket, value));
  });
  await listen(server, path);
  void hub.start();

  return {
    async close() {
      await hub.close();
      server.close();
      for (const c of clients) c.destroy();
      store.close();
      rmSync(path, { force: true });
    },
  };
}

async function answer(hub: Hub, socket: Socket, value: unknown): Promise<void> {
  const { id, method, params } = (value ?? {}) as Partial<Request>;
  if (typeof id !== 'number' || typeof method !== 'string') return void socket.destroy();
  try {
    writeLine(socket, { id, result: await hub.call(method, params) });
  } catch (e) {
    if (!(e instanceof UserError)) console.error(`${method} failed:`, redact(String((e as Error)?.stack ?? e)));
    writeLine(socket, { id, error: e instanceof UserError ? e.message : `Something went wrong in the hub. ${redact(String((e as Error)?.message ?? ''))}`.trim() });
  }
}

export function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(path);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // The folder is already private; the mask keeps the socket itself private from its first moment.
    const before = process.umask(0o177);
    server.once('error', (e) => { process.umask(before); reject(e); });
    server.listen(path, () => { process.umask(before); resolve(); });
  });
}
