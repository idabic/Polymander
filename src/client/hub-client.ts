// Talks to a hub over its socket. The Electron app and the tests use the same client.
import { type Socket, connect } from 'node:net';
import { readLines, writeLine } from '../shared/lines.ts';
import { type HubEvent, type Method, type Methods, PROTOCOL } from '../shared/protocol.ts';

export class HubClient {
  onEvent: (e: HubEvent) => void = () => {};
  onClose: () => void = () => {};
  #socket: Socket;
  #next = 1;
  #waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();

  private constructor(socket: Socket) {
    this.#socket = socket;
    readLines(socket, (value) => {
      const m = value as { id?: number; result?: unknown; error?: string; event?: string };
      if (m.event) return this.onEvent(value as HubEvent);
      const w = this.#waiting.get(m.id ?? 0);
      this.#waiting.delete(m.id ?? 0);
      if (m.error !== undefined) w?.reject(new Error(m.error));
      else w?.resolve(m.result as never);
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      for (const w of this.#waiting.values()) w.reject(new Error('The hub stopped.'));
      this.#waiting.clear();
      this.onClose();
    });
  }

  static async open(path: string): Promise<HubClient> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = connect(path);
      s.once('connect', () => { s.removeAllListeners('error'); resolve(s); });
      s.once('error', reject);
    });
    const client = new HubClient(socket);
    await client.call('hello', { protocol: PROTOCOL });
    return client;
  }

  call<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    return new Promise((resolve, reject) => {
      if (this.#socket.destroyed) return reject(new Error('The hub is not running.'));
      const id = this.#next++;
      this.#waiting.set(id, { resolve, reject });
      writeLine(this.#socket, { id, method, params });
    });
  }

  close(): void { this.#socket.destroy(); }
}
