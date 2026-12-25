// OpenAI's Responses API, shared by the API key module and the ChatGPT plan module.
import type OpenAI from 'openai';
import { UserError } from '../errors.ts';
import type { Tokens } from '../pricing.ts';
import type { ChatPart, ChatRequest, Spend } from './types.ts';

export type Price = (model: string, t: Tokens) => Pick<Spend, 'billing' | 'costUsd'>;

export class FailedReply extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function* streamResponse(client: OpenAI, label: string, { model, turns, signal }: ChatRequest, price: Price): AsyncGenerator<ChatPart> {
  const stream = await client.responses.create({
    model,
    input: turns.map((t) => ({ role: t.role, content: t.text })),
    store: false,
    stream: true,
  }, { signal });

  let ended = false;
  let texts = 0;
  for await (const e of stream) {
    switch (e.type) {
      case 'response.content_part.added':
        if (texts++) yield { type: 'text', text: '\n\n' };
        break;
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        yield { type: 'text', text: e.delta };
        break;
      case 'error':
        throw new FailedReply(e.code ?? '', e.message);
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed': {
        ended = true;
        const u = e.response.usage;
        if (u) {
          const d = u.input_tokens_details as { cached_tokens?: number; cache_write_tokens?: number } | undefined;
          const read = d?.cached_tokens ?? 0;
          const write = d?.cache_write_tokens ?? 0;
          const t = { fresh: Math.max(0, u.input_tokens - read - write), read, write, out: u.output_tokens };
          yield { type: 'spend', spend: { usage: { input: u.input_tokens, output: u.output_tokens }, ...price(model, t) } };
        }
        if (e.type === 'response.failed') throw new FailedReply(e.response.error?.code ?? '', e.response.error?.message ?? 'The reply failed.');
        if (e.type === 'response.incomplete') yield { type: 'cut', note: cutNote(label, e.response.incomplete_details?.reason) };
      }
    }
  }
  if (!ended && !signal.aborted) throw new UserError(`The connection to ${label} ended before the reply was complete.`);
}

function cutNote(label: string, reason: string | undefined): string {
  if (reason === 'max_output_tokens') return 'The reply reached the length limit. Write "continue" to get the rest.';
  if (reason === 'content_filter') return `${label} stopped this reply because of its content rules.`;
  return `${label} ended the reply early${reason ? ` (${reason})` : ''}.`;
}
