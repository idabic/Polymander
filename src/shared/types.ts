// Types that the hub and every client (the window today, a phone view later) agree on.

export type VendorId = string;
export type AuthKind = 'key' | 'signin' | 'none';

export interface ModelInfo {
  vendor: VendorId;
  id: string;
  label: string;
  /** A short remark shown beside the model, such as a price or where it runs. */
  note?: string;
}

export type AccountState = 'unset' | 'checking' | 'ok' | 'error';

export interface Account {
  vendor: VendorId;
  label: string;
  via: string;
  auth: AuthKind;
  /** The app can set this vendor up on this computer. */
  local?: boolean;
  state: AccountState;
  /** Who is signed in, or what went wrong. Never a key or a token. */
  detail: string;
  /** Page where the user creates a key or installs the program. */
  helpUrl?: string;
  /** Page where the user manages usage of a plan. */
  usageUrl?: string;
}

export type MessageState = 'writing' | 'done' | 'stopped' | 'cut' | 'error';

export interface Usage {
  input: number;
  output: number;
}

/** How a reply was paid for. 'usd' with a null cost means the price is not known. */
export type Billing = 'usd' | 'plan' | 'free';

export interface Message {
  id: string;
  chatId: string;
  role: 'user' | 'assistant';
  text: string;
  state: MessageState;
  /** Why the reply ended early, in plain words. */
  note: string;
  vendor: VendorId;
  model: string;
  modelLabel: string;
  usage: Usage | null;
  billing: Billing;
  costUsd: number | null;
  createdAt: number;
}

export interface ChatSummary {
  id: string;
  title: string;
  vendor: VendorId;
  model: string;
  modelLabel: string;
  state: 'idle' | 'writing' | 'error';
  costUsd: number;
  /** Tokens of replies that have no known price, such as ChatGPT plan usage. */
  unpricedTokens: number;
  /** A reply ended before the vendor reported its use, so the real cost is higher. */
  costIncomplete: boolean;
  updatedAt: number;
}

/** A panel that runs the user's own Claude Code. Its id starts with "term-", so it never equals a chat's id. */
export interface TerminalInfo {
  id: string;
  folder: string;
  name: string;
  /** `missing` means that Claude Code is not installed, and `installing` that Anthropic's installer runs in the panel. */
  state: 'running' | 'ended' | 'missing' | 'installing';
  updatedAt: number;
}

/** How well a model fits the memory of this computer. A rough guide. */
export type Fit = 'good' | 'tight' | 'big';

export interface LocalModel { name: string; label: string; about: string; size: number; fit: Fit }

/** Ollama and its models on this computer. Sizes are in bytes. */
export interface LocalState {
  program: 'missing' | 'installing' | 'stopped' | 'starting' | 'running';
  problem: string;
  install: { done: number; total: number; step: 'downloading' | 'checking' } | null;
  memory: number;
  free: number;
  models: LocalModel[];
  suggested: LocalModel[];
  downloads: { name: string; done: number; total: number; step: 'waiting' | 'downloading' | 'checking' }[];
}

export interface ModelRef {
  vendor: VendorId;
  model: string;
  label: string;
}

export interface Layout {
  /** Width of the list, in percent of the window. */
  listWidth: number;
  listHidden: boolean;
  /** Panels from left to right. `chatId` can also be the id of a terminal. Sizes are shares of the space beside the list. */
  panes: { chatId: string | null; size: number }[];
}

export interface Settings {
  theme: string;
  defaultModel: ModelRef | null;
  layout: Layout | null;
}

export interface ModelList {
  models: ModelInfo[];
  problems: { vendor: VendorId; label: string; message: string }[];
}
