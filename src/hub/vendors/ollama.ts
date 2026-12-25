// Chats with the models that Ollama runs on this computer. Getting Ollama and its models is in ../local-models.ts.
import type { ModelInfo } from '../../shared/types.ts';
import { UserError, explain } from '../errors.ts';
import { LocalModels, type LocalOptions, isRemoteName } from '../local-models.ts';
import { streamCompletion } from './completions.ts';
import { openAiClient } from './openai.ts';
import type { ChatPart, ChatRequest, VendorModule } from './types.ts';

interface Tag { name: string; remote_host?: string; details?: { parameter_size?: string } }

const STOPPED = 'Ollama is installed but not running. Open Settings (F9) and press Models on this computer.';
const MISSING = 'Ollama is not installed on this computer. Open Settings (F9) and press Models on this computer.';

export class Ollama implements VendorModule {
  readonly id = 'ollama';
  readonly label = 'Ollama';
  readonly via = 'Ollama on this computer';
  readonly auth = 'none';
  readonly billing = 'free';
  readonly helpUrl = 'https://ollama.com/download';
  #host: string;
  #remote = new Set<string>();

  readonly local: LocalModels;

  constructor(host = 'http://127.0.0.1:11434', options: LocalOptions = {}) {
    this.#host = host;
    this.local = new LocalModels({ ...options, host });
  }

  #offline(): string { return this.local.find() ? STOPPED : MISSING; }

  async configured(): Promise<boolean> { return true; }

  async check(): Promise<string> {
    const models = await this.listModels();
    return models.length ? `Running, ${models.length === 1 ? '1 model' : `${models.length} models`}` : 'Running, but it has no model yet';
  }

  async listModels(): Promise<ModelInfo[]> {
    let tags: Tag[];
    try {
      const r = await fetch(`${this.#host}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new UserError(`Ollama answered with an error (${r.status}).`);
      tags = ((await r.json()) as { models?: Tag[] }).models ?? [];
    } catch (e) {
      throw explain(e, this.label, this.#offline());
    }
    this.#remote = new Set(tags.filter((t) => t.remote_host || isRemoteName(t.name)).map((t) => t.name));
    return tags.map((t) => ({
      vendor: this.id, id: t.name, label: t.name,
      note: this.#remote.has(t.name) ? "runs in Ollama's cloud, not on this computer" : [t.details?.parameter_size, 'on this computer'].filter(Boolean).join(', '),
    }));
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatPart> {
    const remote = this.#remote.has(request.model) || isRemoteName(request.model);
    try {
      yield* streamCompletion(openAiClient('ollama', `${this.#host}/v1`, 0), this.label, request,
        () => (remote ? { billing: 'plan', costUsd: null } : { billing: 'free', costUsd: 0 }));
    } catch (e) {
      throw explain(e, this.label, this.#offline());
    }
  }
}
