// The page's side of the bridge that preload.ts sets up.
import type { HubEvent, Method, Methods } from '../shared/protocol.ts';

interface Bridge {
  call(method: Method, params: unknown): Promise<{ result?: unknown; error?: string }>;
  open(url: string): Promise<void>;
  /** Shows the system's own folder dialog. Null means that the user chose none. */
  pickFolder(): Promise<string | null>;
  onEvent(fn: (e: HubEvent) => void): void;
  onAction(fn: (action: string) => void): void;
  onHub(fn: () => void): void;
}
export const bridge = (window as unknown as { commander: Bridge }).commander;

export async function call<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
  const { result, error } = await bridge.call(method, params);
  if (error !== undefined) throw new Error(error);
  return result as Methods[M]['result'];
}
