// Claude, through the Messages API with an API key. The API reports tokens and no price, so the cost comes from pricing.ts.
import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo } from '../../shared/types.ts';
import { UserError, explain } from '../errors.ts';
import { cost } from '../pricing.ts';
import type { ChatPart, ChatRequest, KeySource, VendorModule } from './types.ts';

const MAX_REPLY = 64_000;

export class Claude implements VendorModule {
  readonly id = 'claude';
  readonly label = 'Claude';
  readonly via = 'Claude API';
  readonly auth = 'key';
  readonly billing = 'usd';
  readonly helpUrl = 'https://platform.claude.com/settings/keys';
  #key: KeySource;
  #baseURL: string;
  #replyLimit = new Map<string, number>();

  constructor(key: KeySource, baseURL = 'https://api.anthropic.com') {
    this.#key = key;
    this.#baseURL = baseURL;
  }

  async #client(): Promise<Anthropic> {
    const apiKey = await this.#key();
    if (!apiKey) throw new UserError('Claude has no API key yet. Add one in Settings (F9).');
    // Everything is passed in, so environment variables on this computer cannot redirect the key.
    return new Anthropic({ apiKey, authToken: null, baseURL: this.#baseURL, maxRetries: 1 });
  }

  async configured(): Promise<boolean> { return (await this.#key()) !== null; }

  async check(): Promise<string> {
    return `Connected, ${(await this.listModels()).length} models`;
  }

  async listModels(): Promise<ModelInfo[]> {
    const client = await this.#client();
    try {
      const list: ModelInfo[] = [];
      for await (const m of client.models.list({ limit: 100 })) {
        if (m.max_tokens) this.#replyLimit.set(m.id, m.max_tokens);
        list.push({ vendor: this.id, id: m.id, label: m.display_name });
      }
      return list;
    } catch (e) {
      throw explain(e, this.label);
    }
  }

  async *chat({ model, turns, signal }: ChatRequest): AsyncGenerator<ChatPart> {
    const client = await this.#client();
    try {
      let limit = this.#replyLimit.get(model);
      if (!limit) {
        limit = (await client.models.retrieve(model, {}, { signal })).max_tokens || 8192;
        this.#replyLimit.set(model, limit);
      }
      const stream = await client.messages.create({
        model,
        max_tokens: Math.min(limit, MAX_REPLY),
        // Long chats repeat their beginning, and a cached beginning costs a fraction.
        cache_control: { type: 'ephemeral' },
        messages: turns.map((t) => ({ role: t.role, content: t.text })),
        stream: true,
      }, { signal });

      const t = { fresh: 0, read: 0, write: 0, out: 0 };
      let ended = false;
      let blocks = 0;
      for await (const e of stream) {
        if (e.type === 'message_start') {
          const u = e.message.usage;
          Object.assign(t, { fresh: u.input_tokens, read: u.cache_read_input_tokens ?? 0, write: u.cache_creation_input_tokens ?? 0, out: u.output_tokens });
        } else if (e.type === 'content_block_start' && e.content_block.type === 'text') {
          if (blocks++) yield { type: 'text', text: '\n\n' };
        } else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
          yield { type: 'text', text: e.delta.text };
        } else if (e.type === 'message_delta') {
          t.fresh = e.usage.input_tokens ?? t.fresh;
          t.read = e.usage.cache_read_input_tokens ?? t.read;
          t.write = e.usage.cache_creation_input_tokens ?? t.write;
          t.out = e.usage.output_tokens;
          yield {
            type: 'spend',
            spend: { usage: { input: t.fresh + t.read + t.write, output: t.out }, billing: 'usd', costUsd: cost('claude', model, t) },
          };
          const note = cutNote(e.delta.stop_reason);
          if (note) yield { type: 'cut', note };
        } else if (e.type === 'message_stop') {
          ended = true;
        }
      }
      if (!ended && !signal.aborted) throw new UserError('The connection to Claude ended before the reply was complete.');
    } catch (e) {
      throw explain(e, this.label);
    }
  }
}

function cutNote(reason: string | null): string {
  switch (reason) {
    case null: case 'end_turn': case 'stop_sequence': return '';
    case 'max_tokens': return 'The reply reached the length limit. Write "continue" to get the rest.';
    case 'refusal': return 'Claude declined to answer this. Rephrase it, or choose another model with F2.';
    case 'model_context_window_exceeded': return 'The chat no longer fits in this model. Start a new chat or choose a model with more room.';
    default: return `Claude ended the reply early (${reason}).`;
  }
}
