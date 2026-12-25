import type { SecretStore } from '../secrets.ts';
import type { Store } from '../store.ts';
import { ChatGpt } from './chatgpt.ts';
import { Claude } from './claude.ts';
import { Ollama } from './ollama.ts';
import { OpenAiVendor } from './openai.ts';
import { OpenRouter } from './openrouter.ts';
import type { VendorModule } from './types.ts';

export const keyName = (vendor: string): string => `${vendor}.key`;

/** Every vendor the app knows. Add a new module here. */
export function allVendors(secrets: SecretStore, store: Store): VendorModule[] {
  const key = (vendor: string) => () => secrets.get(keyName(vendor));
  const hostId = (): string => {
    const known = store.value<string>('chatgptHostId');
    if (known) return known;
    const made = ChatGpt.newHostId();
    store.setValue('chatgptHostId', made);
    return made;
  };
  return [
    new Claude(key('claude')),
    new OpenAiVendor(key('openai')),
    new ChatGpt(secrets, hostId),
    new OpenRouter(key('openrouter')),
    new Ollama(),
  ];
}
