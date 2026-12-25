// Stands in for Ollama, its website and its library. Nothing is installed and no model is downloaded in the tests.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalOptions } from '../src/hub/local-models.ts';

const GB = 1e9;

export class FakeOllama {
  running = false;
  signed = true;
  freeSpace = 50 * GB;
  /** Downloads wait at half until this is set. */
  finish = true;
  launched: string[] = [];
  pulls: string[] = [];
  cancelled: string[] = [];
  models = new Map<string, number>();
  sizes: Record<string, number> = { 'qwen3.5/4b': 3.3 * GB, 'qwen3.5/9b': 6.5 * GB, 'tiny/latest': 0.4 * GB };
  dir = mkdtempSync(join(tmpdir(), 'aic-ollama-'));
  apps = join(this.dir, 'Applications');
  options!: LocalOptions;
  host = '';
  #server!: Server;

  async open(): Promise<this> {
    mkdirSync(join(this.dir, 'zip/Ollama.app/Contents'), { recursive: true });
    mkdirSync(this.apps);
    writeFileSync(join(this.dir, 'zip/Ollama.app/Contents/fake'), 'x'.repeat(300_000));
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(this.dir, 'zip/Ollama.app'), join(this.dir, 'Ollama.zip')]);
    const zip = readFileSync(join(this.dir, 'Ollama.zip'));

    this.#server = createServer((req, res) => {
      const url = req.url ?? '';
      if (url === '/Ollama.zip') {
        res.writeHead(200, { 'content-length': zip.length });
        const half = zip.length >> 1;
        res.write(zip.subarray(0, half));
        return void this.#whenAllowed(res, () => res.end(zip.subarray(half)));
      }
      const wanted = /^\/v2\/(?:library\/)?(.+)\/manifests\/(.+)$/.exec(url);
      if (wanted) {
        const size = this.sizes[`${wanted[1]}/${wanted[2]}`];
        if (!size) return void res.writeHead(404).end();
        return void res.end(JSON.stringify({ config: { size: 0 }, layers: [{ size }] }));
      }
      if (!this.running) return void req.socket.destroy();
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString(); }).on('end', () => this.#api(url, body, res));
    });
    await new Promise<void>((r) => { this.#server.listen(0, '127.0.0.1', r); });
    this.host = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    this.options = {
      download: `${this.host}/Ollama.zip`, registry: this.host, folders: [this.apps], commands: [], memory: 8 * 2 ** 30,
      free: async () => this.freeSpace,
      verify: async (app) => { if (!this.signed || !existsSync(join(app, 'Contents/fake'))) throw new Error('not signed'); },
      launch: async (program) => { this.launched.push(program); setTimeout(() => { this.running = true; }, 300); },
    };
    return this;
  }

  close(): void {
    this.#server.closeAllConnections();
    this.#server.close();
    rmSync(this.dir, { recursive: true, force: true });
  }

  #whenAllowed(res: ServerResponse, then: () => void): void {
    const timer = setInterval(() => { if (this.finish) { clearInterval(timer); then(); } }, 20);
    res.on('close', () => clearInterval(timer));
  }

  #api(url: string, body: string, res: ServerResponse): void {
    if (url === '/api/version') return void res.end('{"version":"0"}');
    if (url === '/api/tags') return void res.end(JSON.stringify({ models: [...this.models].map(([name, size]) => ({ name, size })) }));
    const { model = '' } = JSON.parse(body || '{}') as { model?: string };
    if (url === '/api/delete') return void res.writeHead(this.models.delete(model) ? 200 : 404).end();
    if (url === '/api/pull') {
      this.pulls.push(model);
      const total = this.sizes[model.replace(':', '/')] ?? 0;
      const send = (x: object): void => { res.write(`${JSON.stringify(x)}\n`); };
      send({ status: 'pulling manifest' });
      send({ status: 'pulling a', digest: 'a', total, completed: total / 2 });
      res.on('close', () => { if (!res.writableEnded) this.cancelled.push(model); });
      return this.#whenAllowed(res, () => {
        if (model === 'tiny:latest') return void res.end('{"error":"the disk is on fire"}\n');
        send({ status: 'pulling a', digest: 'a', total, completed: total });
        send({ status: 'verifying sha256 digest' });
        this.models.set(model, total);
        res.end('{"status":"success"}');
      });
    }
    res.writeHead(404).end();
  }
}
