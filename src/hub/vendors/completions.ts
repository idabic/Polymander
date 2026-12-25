// Chat completions, the format that OpenRouter and Ollama share.
import type OpenAI from 'openai';
import { UserError } from '../errors.ts';
import type { ChatPart, ChatRequest, Spend } from './types.ts';

interface ReportedUsage { prompt_tokens: number; completion_tokens: number; cost?: number }

export async function* streamCompletion(client: OpenAI, label: string, { model, turns, signal }: ChatRequest, price: (u: ReportedUsage) => Pick<Spend, 'billing' | 'costUsd'>): AsyncGenerator<ChatPart> {
  const stream = await client.chat.completions.create({
    model,
    messages: turns.map((t) => ({ role: t.role, content: t.text })),
    stream: true,
    stream_options: { include_usage: true },
  }, { signal });

  let reason: string | null = null;
  for await (const chunk of stream) {
    const choice = chunk.choices?.[0];
    if (choice?.delta?.content) yield { type: 'text', text: choice.delta.content };
    if (choice?.finish_reason) reason = choice.finish_reason;
    if (chunk.usage) {
      const u = chunk.usage as ReportedUsage;
      yield { type: 'spend', spend: { usage: { input: u.prompt_tokens, output: u.completion_tokens }, ...price(u) } };
    }
  }
  if (signal.aborted) return;
  if (!reason) throw new UserError(`The connection to ${label} ended before the reply was complete.`);
  if (reason === 'error') throw new UserError(`${label} reported a problem while writing the reply. Send again, or choose another model with F2.`);
  if (reason === 'length') yield { type: 'cut', note: 'The reply reached the length limit. Write "continue" to get the rest.' };
  if (reason === 'content_filter') yield { type: 'cut', note: `${label} stopped this reply because of its content rules.` };
}
