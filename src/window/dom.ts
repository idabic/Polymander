// Small helpers for building the page. Text always goes in as text, never as HTML.
import type { ChatSummary, Message } from '../shared/types.ts';

type Child = Node | string | false | null | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name.includes('-') || name === 'role') el.setAttribute(name, String(value));
    else Object.assign(el, { [name === 'class' ? 'className' : name]: value });
  }
  el.append(...children.filter((c): c is Node | string => Boolean(c)));
  return el;
}

export const byId = (id: string): HTMLElement => document.getElementById(id)!;

export const button = (label: string, onclick: () => void, props: Record<string, unknown> = {}): HTMLButtonElement =>
  h('button', { type: 'button', class: 'btn', onclick, ...props }, label);

/** Shows a reply: code blocks, headings, bold and inline code. Everything else stays as it was written. */
export function markdown(text: string): Node[] {
  const out: Node[] = [];
  let lines: string[] = [];
  const flush = (): void => {
    const body = lines.join('\n').replace(/^\n+|\n+$/g, '');
    if (body) for (const part of body.split(/\n{2,}/)) out.push(h('div', { class: 'p' }, ...inline(part)));
    lines = [];
  };
  let fence = '';
  let code: string[] = [];
  const endCode = (): void => { out.push(h('pre', {}, h('code', {}, code.join('\n')))); code = []; fence = ''; };
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) endCode();
      else code.push(line);
    } else if (mark) {
      flush();
      fence = mark;
    } else {
      const title = /^#{1,6}\s+(.+)/.exec(line)?.[1];
      if (title) { flush(); out.push(h('h4', {}, ...inline(title))); }
      else lines.push(line);
    }
  }
  // A reply that is still being written can end inside a code block.
  if (fence) endCode();
  flush();
  return out;
}

function inline(text: string): Node[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).filter(Boolean).map((t) => {
    if (t.length > 2 && t.startsWith('`') && t.endsWith('`')) return h('code', {}, t.slice(1, -1));
    if (t.length > 4 && t.startsWith('**') && t.endsWith('**')) return h('b', {}, t.slice(2, -2));
    return document.createTextNode(t);
  });
}

const dollars = (n: number): string => (n > 0 && n < 0.0001 ? '<$0.0001' : `$${n.toFixed(n === 0 ? 0 : n < 0.01 ? 4 : n < 1 ? 3 : 2)}`);
const tokens = (n: number): string => (n < 10_000 ? `${n} tok` : `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k tok`);

/** An amount where the price is known, and tokens where it is not. */
export function chatCost(c: ChatSummary): string {
  const known = !c.unpricedTokens ? dollars(c.costUsd) : c.costUsd ? `${dollars(c.costUsd)} + ${tokens(c.unpricedTokens)}` : tokens(c.unpricedTokens);
  return c.costIncomplete ? `${known}+` : known;
}

export function messageCost(m: Message): string {
  if (!m.usage) return m.text && m.state !== 'writing' && m.billing !== 'free' ? 'cost not known' : '';
  const used = tokens(m.usage.input + m.usage.output);
  if (m.billing === 'free') return `${used}, free`;
  if (m.billing === 'plan') return `${used}, from your plan`;
  return m.costUsd === null ? `${used}, price not known` : `${used}, ${dollars(m.costUsd)}`;
}
