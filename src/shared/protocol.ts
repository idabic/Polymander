// The messages on the hub's socket: one JSON object per line, in both directions.
//   window to hub:  {"id": 1, "method": "getState", "params": {}}
//   hub to window:  {"id": 1, "result": ...} or {"id": 1, "error": "..."}, with the id of the request
//                   {"event": "chat", "data": ...}, which goes to every window without a request
import type { Account, ChatSummary, LocalModel, LocalState, Message, ModelList, ModelRef, Settings, TerminalInfo } from './types.ts';

/** Raise this when an older window or hub would misunderstand a message. */
export const PROTOCOL = 4;

export interface Methods {
  hello: { params: { protocol: number }; result: { protocol: number; pid: number } };
  getState: {
    params: Record<string, never>;
    /** `projects` is the folder that Claude Code starts in when the user chooses no other. */
    result: { accounts: Account[]; chats: ChatSummary[]; terminals: TerminalInfo[]; settings: Settings; projects: string };
  };
  getChat: { params: { chatId: string }; result: { chat: ChatSummary; messages: Message[] } };
  createChat: { params: { model?: ModelRef }; result: ChatSummary };
  deleteChat: { params: { chatId: string }; result: null };
  setChatModel: { params: { chatId: string; model: ModelRef }; result: ChatSummary };
  send: { params: { chatId: string; text: string }; result: null };
  stop: { params: { chatId: string }; result: null };
  listModels: { params: { refresh?: boolean }; result: ModelList };
  saveKey: { params: { vendor: string; key: string }; result: Account };
  removeAccount: { params: { vendor: string }; result: { account: Account; warning: string } };
  checkAccount: { params: { vendor: string }; result: Account };
  /** The client opens the returned address in the user's browser. */
  startSignIn: { params: { vendor: string }; result: { url: string } };
  cancelSignIn: { params: { vendor: string }; result: null };
  setSettings: { params: Partial<Settings>; result: Settings };
  openTerminal: { params: { folder: string; cols?: number; rows?: number }; result: TerminalInfo };
  /** `output` is the recent output, and `end` counts all output so far. */
  getTerminal: { params: { id: string }; result: { terminal: TerminalInfo; output: string; end: number } };
  startTerminal: { params: { id: string; continueLast?: boolean }; result: TerminalInfo };
  /** Runs Anthropic's own installer in this panel, and then Claude Code. */
  installClaude: { params: { id: string }; result: null };
  terminalInput: { params: { id: string; data: string }; result: null };
  terminalResize: { params: { id: string; cols: number; rows: number }; result: null };
  closeTerminal: { params: { id: string }; result: null };
  getLocal: { params: Record<string, never>; result: LocalState };
  installOllama: { params: Record<string, never>; result: null };
  cancelOllama: { params: Record<string, never>; result: null };
  startOllama: { params: Record<string, never>; result: null };
  findLocalModel: { params: { name: string }; result: LocalModel };
  getLocalModel: { params: { name: string }; result: null };
  cancelLocalModel: { params: { name: string }; result: null };
  removeLocalModel: { params: { name: string }; result: null };
}
export type Method = keyof Methods;

export const METHODS: readonly Method[] = [
  'hello', 'getState', 'getChat', 'createChat', 'deleteChat', 'setChatModel', 'send', 'stop',
  'listModels', 'saveKey', 'removeAccount', 'checkAccount', 'startSignIn', 'cancelSignIn', 'setSettings',
  'openTerminal', 'getTerminal', 'startTerminal', 'installClaude', 'terminalInput', 'terminalResize', 'closeTerminal',
  'getLocal', 'installOllama', 'cancelOllama', 'startOllama', 'findLocalModel', 'getLocalModel', 'cancelLocalModel', 'removeLocalModel',
];

export interface Events {
  chat: ChatSummary;
  chatDeleted: { chatId: string };
  message: Message;
  /** New text for a reply. `at` is where it belongs, so a client can apply it twice safely. */
  delta: { chatId: string; messageId: string; at: number; text: string };
  account: Account;
  signedIn: { vendor: string; first: boolean };
  settings: Settings;
  terminal: TerminalInfo;
  terminalOutput: { id: string; at: number; data: string };
  terminalClosed: { id: string };
  local: LocalState;
}
export type EventName = keyof Events;
export type HubEvent = { [K in EventName]: { event: K; data: Events[K] } }[EventName];

export interface Request { id: number; method: Method; params: unknown }
export type Response = { id: number; result: unknown } | { id: number; error: string };
