// A vendor module that needs no network. What it does depends on the last message:
//   "slow ..."  writes one word at a time until it is stopped
//   "fail ..."  fails after a few words
//   "cut ..."   ends early
//   other       repeats what it was sent, so tests can see the history that a model gets
import { setTimeout as pause } from 'node:timers/promises';
import { UserError } from '../src/hub/errors.ts';
import type { AuthKind, Billing, ModelInfo } from '../src/shared/types.ts';
import type { ChatPart, ChatRequest, VendorModule } from '../src/hub/vendors/types.ts';

export class FakeVendor implements VendorModule {
  readonly via: string;
  readonly auth: AuthKind = 'none';
  readonly usageUrl?: string;
  readonly id: string;
  readonly label: string;
  readonly billing: Billing;
  offline = false;

  constructor(id: string, label: string, billing: Billing = 'usd') {
    this.id = id;
    this.label = label;
    this.billing = billing;
    this.via = `${label} test`;
    if (billing === 'plan') this.usageUrl = 'https://example.com/usage';
  }

  async configured(): Promise<boolean> { return true; }
  async check(): Promise<string> {
    if (this.offline) throw new UserError(`${this.label} is not running.`);
    return 'Connected';
  }
  async listModels(): Promise<ModelInfo[]> {
    await this.check();
    return ['one', 'two'].map((n) => ({ vendor: this.id, id: `${this.id}-${n}`, label: `${this.label} ${n}`, note: 'for tests' }));
  }

  async *chat({ model, turns, signal }: ChatRequest): AsyncGenerator<ChatPart> {
    await this.check();
    const last = turns.at(-1)!.text;
    if (last.startsWith('slow')) {
      for (let i = 1; !signal.aborted; i++) {
        yield { type: 'text', text: `word${i} ` };
        await pause(20);
      }
      return;
    }
    if (last.startsWith('fail')) {
      yield { type: 'text', text: 'Some words' };
      throw new UserError(`${this.label} did not accept the key. Open Settings (F9) and enter it again.`);
    }
    const seen = turns.map((t) => `${t.role}: ${t.text}`).join('\n');
    yield { type: 'text', text: `**${model}** saw ${turns.length} messages.\n\n` };
    yield { type: 'text', text: `\`\`\`\n${seen}\n\`\`\`` };
    yield { type: 'spend', spend: { usage: { input: 100, output: 20 }, billing: this.billing, costUsd: this.billing === 'usd' ? 0.0125 : this.billing === 'free' ? 0 : null } };
    if (last.startsWith('cut')) yield { type: 'cut', note: 'The reply reached the length limit.' };
  }
}
