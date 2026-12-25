// OpenAI, through the Responses API with an API key. OpenRouter and Ollama use openAiClient() too, because they speak the same language.
import OpenAI from 'openai';
import type { ModelInfo } from '../../shared/types.ts';
import { UserError, explain } from '../errors.ts';
import { cost } from '../pricing.ts';
import { streamResponse } from './responses.ts';
import type { ChatPart, ChatRequest, KeySource, VendorModule } from './types.ts';

export function openAiClient(apiKey: string, baseURL: string, maxRetries = 1): OpenAI {
  // Everything is passed in, so environment variables on this computer cannot redirect the key.
  return new OpenAI({ apiKey, baseURL, organization: null, project: null, maxRetries });
}

export class OpenAiVendor implements VendorModule {
  readonly id = 'openai';
  readonly label = 'OpenAI';
  readonly via = 'OpenAI API';
  readonly auth = 'key';
  readonly billing = 'usd';
  readonly helpUrl = 'https://platform.openai.com/api-keys';
  #key: KeySource;
  #baseURL: string;

  constructor(key: KeySource, baseURL = 'https://api.openai.com/v1') {
    this.#key = key;
    this.#baseURL = baseURL;
  }

  async #client(): Promise<OpenAI> {
    const key = await this.#key();
    if (!key) throw new UserError('OpenAI has no API key yet. Add one in Settings (F9).');
    return openAiClient(key, this.#baseURL);
  }

  async configured(): Promise<boolean> { return (await this.#key()) !== null; }

  async check(): Promise<string> {
    return `Connected, ${(await this.listModels()).length} chat models`;
  }

  async listModels(): Promise<ModelInfo[]> {
    const client = await this.#client();
    try {
      const all: { id: string; created: number }[] = [];
      for await (const m of client.models.list()) all.push(m);
      return chatModels(all).map((id) => ({ vendor: this.id, id, label: id }));
    } catch (e) {
      throw explain(e, this.label);
    }
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatPart> {
    const client = await this.#client();
    try {
      yield* streamResponse(client, this.label, request, (model, t) => ({ billing: 'usd', costUsd: cost('openai', model, t) }));
    } catch (e) {
      throw explain(e, this.label);
    }
  }
}

/** The API lists every model without saying what it is for, so names decide. Newest first, dated copies left out. */
export function chatModels(all: { id: string; created: number }[]): string[] {
  const ids = new Set(all.map((m) => m.id));
  return all
    .filter((m) => /^(gpt-|chatgpt-|o\d)/.test(m.id))
    .filter((m) => !/(audio|realtime|transcribe|tts|image|search|instruct|embedding|moderation|live|translate)/.test(m.id))
    .filter((m) => {
      const base = m.id.replace(/-\d{4}-\d{2}-\d{2}$/, '');
      return base === m.id || !ids.has(base);
    })
    .sort((a, b) => b.created - a.created)
    .map((m) => m.id);
}
