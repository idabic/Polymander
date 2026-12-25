// What a vendor module must offer. Adding a vendor means writing one of these and listing it in index.ts.
import type { LocalModels } from '../local-models.ts';
import type { AuthKind, Billing, ModelInfo, Usage, VendorId } from '../../shared/types.ts';

export interface Turn { role: 'user' | 'assistant'; text: string }

export interface ChatRequest {
  model: string;
  /** The whole visible conversation. It starts with the user and the roles alternate. */
  turns: Turn[];
  /** Stopping a reply aborts this signal. */
  signal: AbortSignal;
}

/** Token use and what it cost, as far as it is known at that point. The last one counts. */
export interface Spend { usage: Usage; billing: Billing; costUsd: number | null }

export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'spend'; spend: Spend }
  /** The model ended the reply early. `note` says why in plain words. */
  | { type: 'cut'; note: string };

export interface VendorModule {
  readonly id: VendorId;
  readonly label: string;
  /** How this vendor is reached, shown beside its models. */
  readonly via: string;
  readonly auth: AuthKind;
  /** How replies are paid for when a reply ends before the vendor says so. */
  readonly billing: Billing;
  readonly helpUrl?: string;
  readonly usageUrl?: string;

  /** Has the user set this vendor up? Must not use the network. */
  configured(): Promise<boolean>;
  /** Checks the account and returns a short description of it. Throws a UserError when it does not work. */
  check(): Promise<string>;
  listModels(): Promise<ModelInfo[]>;
  /** Streams a reply. Throws a UserError when the vendor fails. */
  chat(request: ChatRequest): AsyncIterable<ChatPart>;

  /** Only for auth 'signin'. */
  readonly signIn?: SignIn;
  /** Only for a vendor that runs on this computer and that the app can set up. */
  readonly local?: LocalModels;
}

export interface SignIn {
  /** Returns the address to open in the browser. `finished` settles when the user comes back. */
  start(): Promise<{ url: string; finished: Promise<{ first: boolean }> }>;
  cancel(): void;
  /** Returns a warning for the user, or an empty string. */
  signOut(): Promise<string>;
}

export type KeySource = () => Promise<string | null>;
