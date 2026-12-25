// OpenRouter: one API key for models from many vendors. It reports the real cost of each reply.
import type OpenAI from 'openai';
import type { ModelInfo } from '../../shared/types.ts';
import { UserError, explain } from '../errors.ts';
import { streamCompletion } from './completions.ts';
import { openAiClient } from './openai.ts';
import type { ChatPart, ChatRequest, KeySource, VendorModule } from './types.ts';

interface Listed {
  id: string;
  name: string;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { output_modalities?: string[] };
}

export class OpenRouter implements VendorModule {
  readonly id = 'openrouter';
  readonly label = 'OpenRouter';
  readonly via = 'OpenRouter';
  readonly auth = 'key';
  readonly billing = 'usd';
  readonly helpUrl = 'https://openrouter.ai/settings/keys';
  #key: KeySource;
  #baseURL: string;

  constructor(key: KeySource, baseURL = 'https://openrouter.ai/api/v1') {
    this.#key = key;
    this.#baseURL = baseURL;
  }

  async #client(): Promise<OpenAI> {
    const key = await this.#key();
    if (!key) throw new UserError('OpenRouter has no API key yet. Add one in Settings (F9).');
    return openAiClient(key, this.#baseURL);
  }

  async configured(): Promise<boolean> { return (await this.#key()) !== null; }

  async check(): Promise<string> {
    const client = await this.#client();
    try {
      // The model list is public, so only this request shows whether the key works.
      await client.get('/key');
      return 'Connected';
    } catch (e) {
      throw explain(e, this.label);
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const client = await this.#client();
    try {
      const { data } = (await client.get('/models')) as { data: Listed[] };
      return data
        .filter((m) => m.architecture?.output_modalities?.includes('text') ?? true)
        .map((m) => {
          const note = priceNote(m.pricing);
          return { vendor: this.id, id: m.id, label: m.name, ...(note && { note }) };
        });
    } catch (e) {
      throw explain(e, this.label);
    }
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatPart> {
    const client = await this.#client();
    try {
      yield* streamCompletion(client, this.label, request, (u) => ({ billing: 'usd', costUsd: u.cost ?? null }));
    } catch (e) {
      throw explain(e, this.label);
    }
  }
}

function priceNote(p: Listed['pricing']): string {
  const input = Number(p?.prompt);
  const output = Number(p?.completion);
  if (!(input >= 0) || !(output >= 0)) return '';
  if (input === 0 && output === 0) return 'free';
  const show = (n: number): string => `$${Number((n * 1e6).toFixed(2))}`;
  return `${show(input)} in, ${show(output)} out per million tokens`;
}
