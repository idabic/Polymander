// Prices in US dollars per million tokens, for the vendors whose API does not report a price.
// A model that is missing here is shown in tokens instead of dollars.
//
// Read on 22 December 2026 from:
//   https://platform.claude.com/docs/en/about-claude/pricing
//   https://developers.openai.com/api/docs/pricing (Standard, short and long context)

interface Price { in: number; out: number; read?: number; write?: number }
interface Tiered extends Price { over?: { tokens: number; price: Price } }

const claude = (input: number, output: number, read: number): Price => ({ in: input, out: output, read, write: input * 1.25 });

const CLAUDE: Record<string, Tiered> = {
  'claude-fable-5-2': claude(8, 40, 0.2),
  'claude-fable-5-1': claude(10, 50, 0.25),
  'claude-fable-5': claude(10, 50, 1),
  'claude-mythos-5-2': claude(8, 40, 0.2),
  'claude-mythos-5-1': claude(10, 50, 0.25),
  'claude-mythos-5': claude(10, 50, 1),
  'claude-opus-5-6': claude(4, 20, 0.2),
  'claude-opus-5-5': claude(4, 20, 0.2),
  'claude-opus-5': claude(5, 25, 0.5),
  'claude-opus-4-8': claude(5, 25, 0.5),
  'claude-opus-4-7': claude(5, 25, 0.5),
  'claude-opus-4-6': claude(5, 25, 0.5),
  'claude-opus-4-5': claude(5, 25, 0.5),
  'claude-sonnet-5-6': claude(2, 10, 0.1),
  'claude-sonnet-5-5': claude(2, 10, 0.1),
  'claude-sonnet-5': claude(2, 10, 0.2),
  'claude-sonnet-4-6': claude(3, 15, 0.3),
  'claude-haiku-5-5': { ...claude(0.1, 0.5, 0.01), over: { tokens: 100_000, price: claude(0.5, 2.5, 0.05) } },
  'claude-haiku-4-5': claude(1, 5, 0.1),
};

/** Above 272,000 input tokens the long rates apply to the whole request. */
const gpt = (input: number, output: number, read: number, longOut: number, write = input * 1.25): Tiered => ({
  in: input, out: output, read, write,
  over: { tokens: 272_000, price: { in: input * 2, out: longOut, read: read * 2, write: write * 2 } },
});

const OPENAI: Record<string, Tiered> = {
  'gpt-6.3-astra': gpt(8, 40, 0.4, 60),
  'gpt-6.2-astra': gpt(8, 40, 0.4, 60),
  'gpt-6-astra': gpt(10, 50, 1, 75),
  'gpt-6.2-sol': gpt(2, 10, 0.1, 15),
  'gpt-6.1-sol': gpt(2, 10, 0.1, 15),
  'gpt-6-sol': gpt(2, 10, 0.2, 15),
  'gpt-6.1-terra': gpt(1, 5, 0.05, 7.5),
  'gpt-6-luna': gpt(0.1, 0.5, 0.01, 0.75),
  'gpt-5.6-sol': gpt(5, 30, 0.5, 45),
  'gpt-5.6-terra': gpt(2, 12, 0.2, 18),
  'gpt-5.6-luna': gpt(0.2, 1.2, 0.02, 1.8),
  'gpt-5.5': gpt(5, 30, 0.5, 45, 5),
  'gpt-5.4': gpt(2.5, 15, 0.25, 22.5, 2.5),
  'gpt-5.4-mini': { in: 0.75, out: 4.5, read: 0.075 },
  'gpt-5.4-nano': { in: 0.2, out: 1.25, read: 0.02 },
  'gpt-5.2': { in: 1.75, out: 14, read: 0.175 },
  'gpt-5.1': { in: 1.25, out: 10, read: 0.125 },
  'gpt-4.1': { in: 2, out: 8, read: 0.5 },
  'gpt-4.1-mini': { in: 0.4, out: 1.6, read: 0.1 },
  'gpt-4o': { in: 2.5, out: 10, read: 1.25 },
  'gpt-4o-mini': { in: 0.15, out: 0.6, read: 0.075 },
};

export interface Tokens { fresh: number; read: number; write: number; out: number }

export function cost(vendor: 'claude' | 'openai', model: string, t: Tokens): number | null {
  const table = vendor === 'claude' ? CLAUDE : OPENAI;
  const base = model.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '');
  const found = Object.hasOwn(table, base) ? table[base] : undefined;
  if (!found) return null;
  const p: Price = found.over && t.fresh + t.read + t.write > found.over.tokens ? found.over.price : found;
  return (t.fresh * p.in + t.read * (p.read ?? p.in) + t.write * (p.write ?? p.in) + t.out * p.out) / 1e6;
}
